// Appended to lens.wgsl, which holds the view, the textures and the contact shading.
// Two layers at half the output size keep what lies in front of the focus apart from
// everything behind it, so neither colours the edges of the other.
@group(0) @binding(8) var backLayer: texture_2d<f32>;
@group(0) @binding(9) var frontLayer: texture_2d<f32>;
@group(0) @binding(10) var reach: texture_2d<f32>;
override depthSamples: i32 = 1;

const TILE = 16;
const TAPS = 48;

struct Layers {
    /// Colour and blur radius in layer pixels. A negative radius marks a hole behind the front layer.
    @location(0) back: vec4f,
    /// Colour and blur radius at first, then colour times cover and the cover.
    @location(1) front: vec4f,
}

/// Blur radius in output pixels, negative in front of the focus.
fn spreadAt(p: vec2i, z: f32) -> f32 {
    let y = f32(p.y) / f32(textureDimensions(hdr).y) - 0.5;
    let error = 1.0 - view.bokeh.x * (1.0 + view.photo.x * y) / z;
    let falloff = select(view.bokeh.w, view.bokeh.z, error < 0.0);
    return view.bokeh.y * sign(error) * smoothstep(view.photo.y, view.photo.y + falloff, abs(error));
}

/// How far a pixel has left the sharp picture for a blurred layer.
fn blurred(radius: f32) -> f32 { return smoothstep(0.5, 2.0, radius); }

fn litAt(p: vec2i) -> vec3f {
    return textureLoad(hdr, p, 0).rgb * contactAt(p, textureLoad(depth, p, 0));
}

/// Unit disc in equal areas. Tap `i` turns by the golden angle.
fn tapAt(i: i32) -> vec2f {
    let turn = 2.3999632 * f32(i);
    return sqrt((f32(i) + 0.5) / f32(TAPS)) * vec2f(cos(turn), sin(turn));
}

@fragment fn separate(@builtin(position) p: vec4f) -> Layers {
    let origin = 2 * vec2i(p.xy);
    var spread: array<f32, 16>;
    for (var i = 0; i < 16; i++) {
        let q = bound(origin + vec2i(i % 4, i / 4) - vec2i(1));
        spread[i] = spreadAt(q, distanceAt(q));
    }
    var back = vec4f(0);
    var front = vec4f(0);
    var far = -1.0;
    var near = 0.0;
    for (var i = 0; i < 4; i++) {
        let at = vec2i(i % 2, i / 2);
        let k = 4 * (at.y + 1) + at.x + 1;
        let c = spread[k];
        let color = min(litAt(bound(origin + at)), vec3f(16384));
        let share = blurred(-c);
        // Smoothed edges hold some of the nearer surface, so they count for little.
        let closest = min(min(spread[k - 1], spread[k + 1]), min(spread[k - 4], spread[k + 4]));
        let clean = select(1.0, 0.1, c - closest > 1.0);
        let weight = (1.0 - share) * clean * (0.01 + max(c, 0.0));
        back += vec4f(color * weight, weight);
        front += vec4f(color * share, share);
        if (share < 1.0) { far = max(far, max(c, 0.0)); }
        if (share > 0.0) { near = max(near, -c); }
    }
    return Layers(vec4f(back.rgb / max(back.a, 1e-6), select(-1.0, 0.5 * far, back.a > 0.0)),
                  vec4f(front.rgb / max(front.a, 1e-6), 0.5 * near));
}

/// The widest front blur in each tile.
@fragment fn widest(@builtin(position) p: vec4f) -> @location(0) f32 {
    let last = vec2i(textureDimensions(frontLayer)) - vec2i(1);
    var most = 0.0;
    for (var i = 0; i < TILE * TILE; i++) {
        let q = TILE * vec2i(p.xy) + vec2i(i % TILE, i / TILE);
        most = max(most, textureLoad(frontLayer, min(q, last), 0).a);
    }
    return most;
}

/// The front layer spreads into the tiles next to it.
@fragment fn around(@builtin(position) p: vec4f) -> @location(0) f32 {
    let last = vec2i(textureDimensions(reach)) - vec2i(1);
    var most = 0.0;
    for (var i = 0; i < 9; i++) {
        let q = clamp(vec2i(p.xy) + vec2i(i % 3 - 1, i / 3 - 1), vec2i(0), last);
        most = max(most, textureLoad(reach, q, 0).r);
    }
    return most;
}

@fragment fn gather(@builtin(position) at: vec4f) -> Layers {
    let p = vec2i(at.xy);
    let last = vec2i(textureDimensions(backLayer)) - vec2i(1);
    let widestFront = textureLoad(reach, p / TILE, 0).r;
    let own = textureLoad(backLayer, p, 0);
    let ownFront = textureLoad(frontLayer, p, 0);
    let hole = own.a < 0.0;
    var back = own;
    // Behind the front layer the nearest visible background fills the hole.
    let radius = select(own.a, widestFront, hole);
    if (hole) { back = vec4f(ownFront.rgb, -1.0); }
    if (radius > 0.5) {
        var sum = select(vec4f(own.rgb, 1), vec4f(0), hole);
        for (var i = 0; i < TAPS; i++) {
            let offset = radius * tapAt(i);
            let s = textureLoad(backLayer, clamp(p + vec2i(round(offset)), vec2i(0), last), 0);
            if (s.a < 0.0) { continue; }
            // A sharper surface keeps its colour to itself.
            let away = length(offset);
            let w = select(clamp(s.a - away + 1.0, 0.0, 1.0), 1.0 / (1.0 + away * away), hole);
            sum += vec4f(s.rgb * w, w);
        }
        if (sum.a > 0.0) { back = vec4f(sum.rgb / sum.a, own.a); }
    }
    var front = vec4f(0);
    if (widestFront > 0.5) {
        for (var i = -1; i < TAPS; i++) {
            var offset = vec2f(0);
            if (i >= 0) { offset = widestFront * tapAt(i); }
            let s = textureLoad(frontLayer, clamp(p + vec2i(round(offset)), vec2i(0), last), 0);
            if (s.a <= 0.0) { continue; }
            // Each surface point spreads evenly over its own disc, which holds this many taps.
            let ratio = min(1.0, s.a / widestFront);
            let taps = 1.0 + f32(TAPS) * ratio * ratio;
            let w = blurred(2.0 * s.a) * clamp(s.a - length(offset) + 0.5, 0.0, 1.0) / taps;
            front += vec4f(s.rgb * w, w);
        }
        front /= max(1.0, front.a);
    }
    return Layers(back, front);
}

/// Close the gaps between the taps of a wide disc.
@fragment fn soften(@builtin(position) at: vec4f) -> Layers {
    let p = vec2i(at.xy);
    let last = vec2i(textureDimensions(backLayer)) - vec2i(1);
    let widestFront = textureLoad(reach, p / TILE, 0).r;
    let own = textureLoad(backLayer, p, 0);
    let radius = select(own.a, widestFront, own.a < 0.0);
    var back = vec4f(own.rgb, 1);
    var front = textureLoad(frontLayer, p, 0);
    if (max(radius, widestFront) > 2.0) {
        var sum = vec4f(0);
        for (var i = 0; i < 25; i++) {
            let offset = 0.064 * vec2f(f32(i % 5 - 2), f32(i / 5 - 2));
            let s = textureLoad(backLayer, clamp(p + vec2i(round(offset * radius)), vec2i(0), last), 0);
            if (own.a < 0.0 || s.a > 0.6 * own.a) { back += vec4f(s.rgb, 1); }
            sum += textureLoad(frontLayer, clamp(p + vec2i(round(offset * widestFront)), vec2i(0), last), 0);
        }
        front = sum / 25.0;
    }
    return Layers(vec4f(back.rgb / back.a, own.a), front);
}

@fragment fn focused(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let p = vec2i(at.xy);
    let sharp = litAt(p);
    // With several samples an edge pixel takes part of each side.
    var share = 0.0;
    var radius = 0.0;
    for (var i = 0; i < depthSamples; i++) {
        let c = spreadAt(p, distanceFromDepth(textureLoad(depth, p, i)));
        share += blurred(abs(c)) / f32(depthSamples);
        radius = max(radius, c);
    }
    let place = 0.5 * (vec2f(p) + vec2f(0.5)) - vec2f(0.5);
    let corner = vec2i(floor(place));
    let part = place - floor(place);
    let last = vec2i(textureDimensions(backLayer)) - vec2i(1);
    var back = vec4f(0);
    var front = vec4f(0);
    for (var i = 0; i < 4; i++) {
        let side = vec2i(i % 2, i / 2);
        let q = clamp(corner + side, vec2i(0), last);
        let along = mix(vec2f(1) - part, part, vec2f(side));
        let weight = along.x * along.y;
        front += weight * textureLoad(frontLayer, q, 0);
        // A sharp pixel shows nothing of the blurred background.
        if (share <= 0.0) { continue; }
        let s = textureLoad(backLayer, q, 0);
        // A blurred background takes nothing from a sharp edge next to it.
        let similar = select(1.0, 0.001 + clamp(2.0 * s.a / max(radius, 0.5), 0.0, 1.0), radius > 0.5);
        back += vec4f(s.rgb, 1) * (weight + 1e-4) * similar;
    }
    var behind = sharp;
    if (share > 0.0) { behind = mix(sharp, back.rgb / back.a, share); }
    return vec4f(behind * (1.0 - front.a) + front.rgb, 1);
}
