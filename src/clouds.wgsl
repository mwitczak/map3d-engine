// Follows volumetrics.wgsl. The deck grows out of the same pattern that casts the shadows on the ground.

const DECK_STEPS = 32;

/// Thickness of the cloud layer in metres. Storm clouds tower.
fn deckDepth() -> f32 { return mix(700.0, 2600.0, volume.storm.x); }

fn cornerNoise(cell: vec3i) -> f32 {
    let k = bitcast<vec3u>(cell);
    return jitter((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u) ^ (k.z * 0xcb1ab31fu)) - 0.5;
}

/// Smooth noise in space, from -0.5 to 0.5.
fn puffs(p: vec3f) -> f32 {
    let cell = vec3i(floor(p));
    let f = smoothstep(vec3f(0), vec3f(1), fract(p));
    var level: array<f32, 2>;
    for (var i = 0; i < 2; i++) {
        let a = mix(cornerNoise(cell + vec3i(0, 0, i)), cornerNoise(cell + vec3i(1, 0, i)), f.x);
        let b = mix(cornerNoise(cell + vec3i(0, 1, i)), cornerNoise(cell + vec3i(1, 1, i)), f.x);
        level[i] = mix(a, b, f.y);
    }
    return mix(level[0], level[1], f.z);
}

/// How far a place lies within a cloud. `up` runs from the base of the deck to its top.
/// Outside the clouds only the sign is exact.
fn deckBody(at: vec2f, up: f32, fine: bool) -> f32 {
    let storm = volume.storm.x;
    // Clouds narrow towards their tops. Those of a storm do it later and spread out at the top.
    let narrow = up * mix(0.42 + 0.16 * up, 0.3 + 0.12 * up, storm) - 0.2 * storm * smoothstep(0.7, 0.88, up);
    // Fair weather clouds are level below, and those of a storm hang down where they are thick.
    let base = mix(0.1, 0.62, storm) * (1.0 - smoothstep(0.0, mix(0.07, 0.3, storm), up)) + smoothstep(0.92, 1.0, up);
    let edge = 0.42 - 0.92 * view.extra.y;
    // The fine shapes reach no further than this out of the coarse ones.
    let enough = edge + narrow + base - select(0.0, 0.2, fine);
    let body = billowsOver(at, up, 3, enough) - edge - narrow - base;
    if (!fine || body < -0.2) { return body; }
    let p = vec3f(at + 760.0 * view.extra.x * vec2f(1, 0.3), up * deckDepth());
    return body + 0.4 * puffs(p / 190.0) + 0.22 * puffs(p.yzx / 71.0);
}

/// The share of sunlight that gets through the cloud to a place inside it. Light that
/// was scattered many times reaches further than a straight ray.
fn sunInDeck(at: vec2f, up: f32) -> f32 {
    let l = view.sun.xyz;
    let step = 0.07 * deckDepth();
    var thick = 0.0;
    var far = 1.0;
    for (var i = 0; i < 3; i++) {
        let place = at + l.xy * (far * step);
        let height = up + 0.07 * far * max(l.z, 0.12);
        if (height < 1.0) { thick += far * max(0.0, deckBody(place, height, false)); }
        far *= 2.2;
    }
    let depth = 0.12 * step * thick;
    return 0.72 * exp(-depth) + 0.28 * exp(-0.22 * depth);
}

/// Clouds at half resolution, with their colour already multiplied by the cover in alpha.
@fragment fn lightClouds(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let p = vec2i(at.xy) * 2;
    let ray = normalize(viewRay(vec2f(p) + vec2f(1)));
    let depth = deckDepth();
    let path = legacySlab(view.eye.z, ray.z, depth);
    if (path.y <= path.x) { return vec4f(0); }
    var seen = 0.0;
    for (var i = 0; i < 4; i++) {
        seen += visibleSlab(p + vec2i(i & 1, i >> 1u), path);
    }
    if (seen == 0.0) { return vec4f(0, 0, 0, -1); }
    var visible = skyVisibility(ray, view.eye.z);
    if (view.eye.z >= CLOUD_BASE) {
        visible = legacyVisibility(view.eye.xyz + ray * path.x);
    }
    let strength = select(smoothstep(0.01, 0.13, ray.z), 1.0, view.eye.z >= CLOUD_BASE) * view.display.w;
    // Thick air hides the clouds, so there is nothing to look for.
    if (strength * visible < 0.004) { return vec4f(0); }

    let storm = volume.storm.x;
    let stride = (path.y - path.x) / f32(DECK_STEPS);
    let toward = dot(ray, view.sun.xyz);
    let phase = 0.13 + 0.75 * scattering(toward, 0.72) + 0.4 * scattering(toward, -0.25);
    let above = view.weather.fog.rgb;
    let spark = vec3f(volume.storm.zw, 0.3 * depth);
    let turn = dither(vec2i(at.xy));
    var light = vec3f(0);
    var open = 1.0;
    for (var i = 0; i < DECK_STEPS; i++) {
        let d = path.x + (f32(i) + turn) * stride;
        let up = clamp((view.eye.z + ray.z * d - CLOUD_BASE) / depth, 0.0, 1.0);
        let place = view.eye.xy + ray.xy * d;
        let body = deckBody(place, up, true);
        if (body <= 0.0) { continue; }
        // The sky lights the tops, and little of it reaches the base of a storm.
        var color = above * mix(mix(0.5, 0.16, storm), 0.95, smoothstep(0.0, 0.85, up) * (1.0 - 0.7 * min(2.0 * body, 1.0)));
        if (any(view.direct.xyz > vec3f(0))) { color += view.direct.xyz * (phase * sunInDeck(place, up)); }
        if (volume.storm.y > 0.0) {
            let away = vec3f(place, up * depth) - spark;
            let near = 1.0 + dot(away, away) / 360000.0;
            color += volume.storm.y * vec3f(2.6, 3.1, 4.4) * ((1.0 / (near * near) + 0.02) * (1.0 - 0.75 * min(2.0 * body, 1.0)));
        }
        let kept = exp(-0.03 * min(body * 7.0, 1.0) * stride);
        light += open * (1.0 - kept) * color;
        open *= kept;
        if (open < 0.02) { break; }
    }
    let cover = 1.0 - open;
    return vec4f(mix(legacyAirColor(ray) * cover, light, visible), cover) * strength;
}
