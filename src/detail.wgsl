// Appended to world.wgsl. Surfaces from baked textures instead of the patterns there.

/// Brightness over 2, then height.
@group(0) @binding(32) var detailColor: texture_2d_array<f32>;
/// Slope along both axes, roughness and pores, each around 0.5.
@group(0) @binding(33) var detailShape: texture_2d_array<f32>;
@group(0) @binding(34) var detailWrap: sampler;

struct Detail {
    color: vec3f,
    normal: vec3f,
    /// What to add to the roughness of the material.
    rough: f32,
    /// How far a place stands out of a film of water, and how much it soaks up.
    high: f32,
    pores: f32,
}

/// Layer, metres per tile, strength of the large pattern and brightness from afar, by finish.
/// The last one is what `pattern` tends to, so that both looks agree in the distance.
const DETAIL = array<vec4f, 12>(vec4f(0), vec4f(0, 2.5, 0.7, 0.91), vec4f(1, 1, 0, 0.95), vec4f(1, 1, 0, 0.95),
    vec4f(2, 1.2, 0, 0.95), vec4f(3, 1.5, 0, 0.95), vec4f(4, 3, 0.8, 1), vec4f(5, 3, 0.8, 0.96), vec4f(0),
    vec4f(6, 2.5, 0.9, 0.99), vec4f(0), vec4f(7, 2.4, 0.7, 0.97));
/// Width and height of one brick, tile, sheet or slab, its joint in metres and how much single ones differ.
const UNITS = array<vec4f, 12>(vec4f(0), vec4f(0), vec4f(0.29, 0.095, 0.01, 0.24), vec4f(0.26, 0.34, 0.01, 0.2),
    vec4f(0.62, 2.4, 0.03, 0.06), vec4f(0.5, 0.5, 0.01, 0.18), vec4f(0), vec4f(0), vec4f(0), vec4f(0), vec4f(0),
    vec4f(2.4, 1.2, 0.02, 0.08));
/// How much darker or brighter the joints are, by finish.
const JOINTS = array<f32, 12>(0, 0, 0.32, -0.42, 0.4, -0.42, 0, 0, 0, 0, 0, -0.2);

fn isDetailed(tag: u32) -> bool {
    return view.air.w > 0.0 && tag >= 1u && tag <= 11u && tag != 8u && tag != 10u;
}

fn detailed(tag: u32, p: vec3f, n: vec3f, size: Footprint) -> Detail {
    let look = DETAIL[tag];
    let unit = UNITS[tag];
    // Ground keeps one plan over all facets of a terrain. Only steep sides, such as kerbs, turn with their surface.
    let ground = tag == 5u || tag == 6u || tag == 7u || tag == 9u;
    var u = vec3f(1, 0, 0);
    var v = vec3f(0, 1, 0);
    if (abs(n.z) <= select(0.995, 0.7, ground)) {
        u = normalize(vec3f(-n.y, n.x, 0));
        v = cross(n, u);
    }
    let at = vec2f(dot(p, u), dot(p, v));
    let dx = vec2f(dot(size.dx, u), dot(size.dx, v));
    let dy = vec2f(dot(size.dy, u), dot(size.dy, v));
    var place = at;
    var tone = 0.0;
    var rough = 0.0;
    var slope = vec2f(0);
    if (unit.x > 0.0) {
        let width = vec2f(length(vec2f(dx.x, dy.x)), length(vec2f(dx.y, dy.y)));
        let w = width / unit.xy;
        var q = at / unit.xy;
        if (tag == 2u || tag == 3u) { q.x += 0.5 * (floor(q.y) % 2.0); }
        // The exact share of a pixel on the joints, so they never flicker and keep their mean brightness.
        var gap = unit.z / unit.xy;
        // Metal sheets are folded together along their sides only.
        if (tag == 4u) { gap.y = 0.0; }
        let face = vec2f(paneCover(q.x - 0.5 * gap.x, 1.0 - gap.x, w.x), paneCover(q.y - 0.5 * gap.y, 1.0 - gap.y, w.y));
        let open = mix(face.x, 1.0 - gap.x, smoothstep(0.4, 1.0, w.y)) * face.y;
        let joint = (1.0 - gap.x) * (1.0 - gap.y) - open;
        let cell = floor(q);
        let own = vec2f(cellNoise(cell), cellNoise(cell + vec2f(13, 61)));
        let single = 1.0 - smoothstep(0.4, 1.2, max(w.x, w.y));
        tone = JOINTS[tag] * joint + unit.w * own.x * single;
        rough = 0.15 * joint + 0.12 * own.y * single;
        // Every unit shows another part of the texture, which hides that it repeats.
        place += own * look.y;
        let edge = (fract(q + vec2f(0.5)) - vec2f(0.5)) * unit.xy;
        let reach = max(vec2f(0.012), width);
        slope = 0.22 * sign(edge) * (vec2f(1) - smoothstep(vec2f(0), reach, abs(edge))) * (0.012 / reach);
        if (tag == 4u) { slope = vec2f(-slope.x, 0); }
        if (tag == 3u) {
            let clear = vec2f(1) - smoothstep(vec2f(0.3), vec2f(1), w);
            tone += 0.21 * (fract(q.y) - 0.5) * clear.y + 0.07 * cos(q.x * 6.2831853) * clear.x;
            slope.x += 0.12 * sin(q.x * 6.2831853) * clear.x;
        }
        if (tag == 5u) { slope += 0.05 * own.yx * single; }
    }
    let scale = 1.0 / look.y;
    let layer = i32(look.x);
    let color = textureSampleGrad(detailColor, detailWrap, place * scale, layer, dx * scale, dy * scale);
    let shape = textureSampleGrad(detailShape, detailWrap, place * scale, layer, dx * scale, dy * scale);
    if (look.z > 0.0) {
        // The same texture again, turned and seven times as large, hides the tiles and adds stains.
        let turned = mat2x2f(0.8, 0.6, -0.6, 0.8) * (0.137 * scale);
        let large = textureSampleGrad(detailColor, detailWrap, turned * at, layer, turned * dx, turned * dy).a - 0.5;
        tone += look.z * large;
        rough -= 0.25 * large;
    }
    slope += shape.xy - vec2f(0.5);
    return Detail(look.w * 2.0 * color.rgb * max(0.0, 1.0 + tone), normalize(n - view.effects.z * (slope.x * u + slope.y * v)),
        rough + shape.z - 0.5, color.a, shape.w);
}
