@group(0) @binding(32) var detailColor: texture_2d_array<f32>;
@group(0) @binding(33) var detailShape: texture_2d_array<f32>;
@group(0) @binding(34) var detailWrap: sampler;
@group(0) @binding(35) var rootMap: texture_2d<f32>;
@group(0) @binding(36) var wallCells: texture_3d<f32>;

struct Detail {
    color: vec3f,
    normal: vec3f,
    rough: f32,
    high: f32,
    pores: f32,
}

const WIDE: i32 = 0;
const CLOSE: i32 = 1;
const WIDE_TILE: f32 = 256.0;
const CLOSE_TILE: f32 = 24.0;
const NOISES: i32 = 2;

fn variation(layer: i32, at: vec2f, pixel: f32) -> vec4f {
    return textureSampleLevel(detailColor, detailWrap, at, layer, log2(max(256.0 * pixel, 1.0))) - vec4f(0.5);
}

struct Recipe {
    look: vec4f,
    unit: vec4f,
    lay: vec4f,
    wear: vec4f,
}
const PLAIN = Recipe(vec4f(0), vec4f(0), vec4f(0), vec4f(0));
const RECIPES = array<Recipe, 30>(
    PLAIN,
    Recipe(vec4f(0, 2.5, 0.22, 0.91), vec4f(0), vec4f(0, 1.7, 0, -0.4), vec4f(0.80, 0.79, 0.76, 0.25)),
    Recipe(vec4f(1, 1, 0.16, 0.95), vec4f(0.29, 0.095, 0.01, 0.24), vec4f(0.32, 1.6, 0, 0.3), vec4f(0.74, 0.76, 0.80, 0.25)),
    Recipe(vec4f(1, 1, 0.3, 0.95), vec4f(0.42, 0.34, 0.008, 0.2), vec4f(-0.3, 1.3, 0, -0.5), vec4f(0.66, 0.72, 0.68, 0.3)),
    Recipe(vec4f(2, 1.2, 0.08, 0.95), vec4f(0.62, 2.4, 0.03, 0.06), vec4f(0.4, 1, 0, 0), vec4f(0.84, 0.82, 0.78, 0.25)),
    Recipe(vec4f(3, 1.5, 0.03, 0.95), vec4f(0.5, 0.5, 0.01, 0.18), vec4f(-0.42, 1, 0, -0.4), vec4f(0.80, 0.80, 0.76, 0.06)),
    Recipe(vec4f(4, 3, 0.22, 1), vec4f(0), vec4f(0, 1.3, 0, -0.5), vec4f(0.80, 0.79, 0.78, 0.4)),
    Recipe(vec4f(5, 3, 0.26, 0.96), vec4f(0), vec4f(0, 1.4, 0, 0.5), vec4f(1.24, 1.10, 0.92, 0.4)),
    PLAIN,
    Recipe(vec4f(6, 2.5, 0.2, 0.99), vec4f(0), vec4f(0, 1.6, 0, 0.3), vec4f(1.12, 1.11, 1.08, 0.3)),
    PLAIN,
    Recipe(vec4f(7, 2.4, 0.18, 0.97), vec4f(2.4, 1.2, 0.02, 0.08), vec4f(-0.2, 1, 0, -0.3), vec4f(0.82, 0.82, 0.80, 0.3)),
    Recipe(vec4f(10, 4, 0.4, 0.96), vec4f(0), vec4f(0, 1.2, 0, 0.6), vec4f(1.26, 1.12, 0.92, 0.5)),
    Recipe(vec4f(11, 2.4, 0.16, 0.96), vec4f(0), vec4f(0, 1, 0, 0.4), vec4f(1.14, 1.06, 0.88, 0.35)),
    Recipe(vec4f(12, 3, 0.18, 0.96), vec4f(0), vec4f(0, 1.1, 1, -0.5), vec4f(0.86, 0.80, 0.78, 0.45)),
    Recipe(vec4f(13, 4, 0.24, 0.96), vec4f(0), vec4f(0, 1.3, 0, -0.7), vec4f(0.62, 0.70, 0.70, 0.55)),
    Recipe(vec4f(14, 3, 0.2, 1), vec4f(0), vec4f(0, 1.2, 1, -0.6), vec4f(0.80, 0.77, 0.76, 0.45)),
    Recipe(vec4f(15, 3, 0.26, 1), vec4f(0), vec4f(0, 1.2, 0, -0.5), vec4f(0.74, 0.84, 0.66, 0.5)),
    Recipe(vec4f(9, 3.6, 0.3, 0.95), vec4f(0), vec4f(0, 2.3, 0, -0.5), vec4f(0.76, 0.74, 0.74, 0.45)),
    Recipe(vec4f(16, 1.6, 0.18, 1), vec4f(0), vec4f(0, 1.2, 0, -0.6), vec4f(0.80, 0.77, 0.72, 0.4)),
    Recipe(vec4f(17, 3, 0.28, 1), vec4f(0), vec4f(0, 1.4, 0, -0.7), vec4f(0.72, 0.70, 0.69, 0.5)),
    Recipe(vec4f(18, 4, 0.24, 0.99), vec4f(0), vec4f(0, 1.6, 0, 0.5), vec4f(1.2, 1.18, 1.13, 0.4)),
    Recipe(vec4f(19, 2, 0.2, 0.95), vec4f(0), vec4f(0, 1.5, 1, -0.7), vec4f(0.76, 0.80, 0.66, 0.45)),
    Recipe(vec4f(20, 1.2, 0.2, 0.95), vec4f(0), vec4f(0, 1.2, 1, -0.6), vec4f(0.80, 0.81, 0.74, 0.35)),
    Recipe(vec4f(21, 2.4, 0.3, 0.97), vec4f(2.4, 1.2, 0.02, 0.1), vec4f(-0.25, 1.2, 0, -0.4), vec4f(0.68, 0.70, 0.66, 0.45)),
    Recipe(vec4f(22, 3, 0.3, 0.91), vec4f(0), vec4f(0, 1.7, 0, -0.6), vec4f(0.74, 0.76, 0.78, 0.45)),
    Recipe(vec4f(23, 1, 0.3, 0.95), vec4f(0.29, 0.095, 0.012, 0.36), vec4f(0.22, 1.8, 0, 0.4), vec4f(0.62, 0.64, 0.66, 0.45)),
    Recipe(vec4f(24, 1.14, 0.16, 0.95), vec4f(0), vec4f(0, 1.5, 1, -0.4), vec4f(0.92, 0.76, 0.64, 0.4)),
    Recipe(vec4f(25, 2, 0.3, 0.97), vec4f(1, 7.5, 0.016, 0.08), vec4f(-0.24, 1.2, 0, -0.5), vec4f(0.90, 1.0, 0.74, 0.4)),
    Recipe(vec4f(26, 2.4, 0.16, 1), vec4f(0), vec4f(0, 1.3, 1, -0.4), vec4f(0.80, 0.82, 0.86, 0.35)),
);

fn isDetailed(tag: u32) -> bool {
    return view.air.w > 0.0 && ((tag >= 1u && tag <= 11u && tag != 8u && tag != 10u) || tag > VARIANTS);
}

fn partAt(corner: vec2f) -> vec4f {
    let k = bitcast<vec2u>(vec2i(corner));
    let own = unpack4x8unorm(scrambled((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u)));
    return vec4f(cos(own.x * 6.2831853), sin(own.x * 6.2831853), own.yz);
}

struct Corners { first: vec2f, second: vec2f, share: f32 }

fn cornersAt(at: vec2f) -> Corners {
    let q = vec2f(at.x - 0.57735027 * at.y, 1.15470054 * at.y);
    let cell = floor(q);
    let f = q - cell;
    let upper = step(1.0, f.x + f.y);
    let near = vec3f(abs(1.0 - f.x - f.y), mix(f.x, 1.0 - f.y, upper), mix(f.y, 1.0 - f.x, upper));
    let most = max(near.x, max(near.y, near.z));
    let least = min(near.x, min(near.y, near.z));
    let first = select(select(vec2f(0, 1), vec2f(1, 0), near.y == most), vec2f(upper), near.x == most);
    let last = select(select(vec2f(upper), vec2f(1, 0), near.y == least), vec2f(0, 1), near.z == least);
    let share = (1.0 - most - 2.0 * least) / max(1.0 - 3.0 * least, 0.0001);
    return Corners(cell + first, cell + vec2f(1.0 + upper) - first - last, clamp(3.0 * share - 1.0, 0.0, 0.5));
}

fn detailed(finish: u32, tag: u32, turned: u32, p: vec3f, n: vec3f, size: Footprint) -> Detail {
    let recipe = RECIPES[min(select(finish, finish - 20u, finish > VARIANTS), 29u)];
    let look = recipe.look;
    let unit = recipe.unit;
    let ground = (tag >= 5u && tag <= 9u) || tag == SOIL;
    var u = vec3f(1, 0, 0);
    var v = vec3f(0, 1, 0);
    if (abs(n.z) <= select(0.995, 0.7, ground)) {
        u = normalize(vec3f(-n.y, n.x, 0));
        v = cross(n, u);
    }
    if (turned > 0u) {
        let angle = f32(turned & 7u) * 0.39269908;
        let along = cos(angle) * u + sin(angle) * v;
        v = cos(angle) * v - sin(angle) * u;
        u = along;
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
        var gap = unit.z / unit.xy;
        if (tag == 4u) { gap.y = 0.0; }
        let face = vec2f(paneCover(q.x - 0.5 * gap.x, 1.0 - gap.x, w.x), paneCover(q.y - 0.5 * gap.y, 1.0 - gap.y, w.y));
        let open = mix(face.x, 1.0 - gap.x, smoothstep(0.4, 1.0, w.y)) * face.y;
        let joint = (1.0 - gap.x) * (1.0 - gap.y) - open;
        let cell = floor(q);
        let own = vec2f(cellNoise(cell), cellNoise(cell + vec2f(13, 61)));
        let single = 1.0 - smoothstep(0.4, 1.2, max(w.x, w.y));
        tone = recipe.lay.x * joint + unit.w * own.x * single;
        rough = 0.15 * joint + 0.12 * own.y * single;
        place += own * look.y;
        let edge = (fract(q + vec2f(0.5)) - vec2f(0.5)) * unit.xy;
        let reach = max(vec2f(0.012), width);
        slope = 0.22 * sign(edge) * (vec2f(1) - smoothstep(vec2f(0), reach, abs(edge))) * (0.012 / reach);
        if (tag == 4u) { slope = vec2f(-slope.x, 0); }
        if (tag == 3u) {
            let tile = roofTile(q, w);
            tone += tile.x;
            slope = 0.4 * slope + tile.yz;
        }
        if (tag == 5u) { slope += 0.05 * own.yx * single; }
    }
    let scale = 1.0 / look.y;
    let layer = i32(look.x);
    var turn = mat2x2f(1, 0, 0, 1);
    var next = Corners(vec2f(0), vec2f(0), 0.0);
    let step = mat2x2f(dx * scale, dy * scale);
    place *= scale;
    var spot = place;
    if (unit.x == 0.0 && recipe.lay.z == 0.0) {
        next = cornersAt(place);
        let part = partAt(next.first);
        turn = mat2x2f(part.x, part.y, -part.y, part.x);
        spot = turn * place + part.zw;
    }
    var steps = turn * step;
    var color = textureSampleGrad(detailColor, detailWrap, spot, layer + NOISES, steps[0], steps[1]);
    var shape = textureSampleGrad(detailShape, detailWrap, spot, layer, steps[0], steps[1]);
    var bent = (shape.xy - vec2f(0.5)) * turn;
    if (next.share > 0.0) {
        let part = partAt(next.second);
        turn = mat2x2f(part.x, part.y, -part.y, part.x);
        spot = turn * place + part.zw;
        steps = turn * step;
        let mixed = mix(color, textureSampleGrad(detailColor, detailWrap, spot, layer + NOISES, steps[0], steps[1]), next.share);
        color = max(vec4f(0), vec4f(0.5) + inverseSqrt(1.0 - 2.0 * next.share * (1.0 - next.share)) * (mixed - vec4f(0.5)));
        let own = min(1.0, 4.0 - 8.0 * next.share);
        bent *= own;
        shape = mix(vec4f(0.5, 0.5, 0.5, 0.4), shape, own);
    }
    let broad = variation(CLOSE, (at + 2.0 * sin(at.yx * vec2f(0.031, 0.023))) / (3.0 * CLOSE_TILE), size.size.x / (3.0 * CLOSE_TILE));
    let stain = 0.8 * broad.r + 0.6 * broad.a;
    tone += look.z * stain;
    rough -= 0.12 * stain;
    let worn = smoothstep(-0.3, 0.45, 1.3 * broad.a - 0.7 * broad.r + recipe.lay.w * 2.0 * (color.a - 0.5));
    let aged = mix(vec3f(1), recipe.wear.rgb, recipe.wear.w * (worn - 0.35));
    slope += recipe.lay.y * bent;
    return Detail(look.w * 2.0 * color.rgb * aged * max(0.0, 1.0 + tone), normalize(n - view.effects.z * (slope.x * u + slope.y * v)),
        rough + shape.z - 0.5, color.a, shape.w);
}

struct BarkLook {
    color: vec3f,
    normal: vec3f,
    rough: f32,
}

fn ringNoise(p: vec2f, round: f32) -> f32 {
    let c = floor(p);
    let t = fract(p);
    let f = t * t * (vec2f(3) - 2.0 * t);
    let x = c.x - round * floor(c.x / round);
    let next = select(x + 1.0, 0.0, x + 1.5 > round);
    let a = cellNoise(vec2f(x, c.y));
    let b = cellNoise(vec2f(next, c.y));
    let e = cellNoise(vec2f(x, c.y + 1.0));
    let g = cellNoise(vec2f(next, c.y + 1.0));
    let k = a - b - e + g;
    return a + (b - a) * f.x + (e - a) * f.y + k * f.x * f.y;
}

fn plainBark(at: vec2f, pixel: f32) -> vec3f {
    let near = 1.0 - smoothstep(0.01, 0.035, pixel);
    if (near <= 0.0) { return vec3f(1, 0, 0); }
    let around = 18.0;
    let p = at * vec2f(around / BARK_TILE, 3.4);
    let c = floor(p);
    var first = vec3f(9);
    var second = vec3f(9);
    var own = 0.0;
    for (var i = 0; i < 9; i++) {
        let o = c + vec2f(f32(i % 3 - 1), f32(i / 3 - 1));
        let k = bitcast<vec2u>(vec2i(vec2f(o.x - around * floor(o.x / around), o.y)));
        let r = unpack4x8unorm(scrambled((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u)));
        let away = o + vec2f(0.1) + 0.8 * r.xy - p;
        let d = dot(away, away);
        if (d < first.z) { second = first; first = vec3f(away, d); own = r.z; }
        else if (d < second.z) { second = vec3f(away, d); }
    }
    let side = normalize(second.xy - first.xy);
    let edge = mix(clamp(dot(0.5 * (first.xy + second.xy), side) / 0.27, 0.0, 1.0), 1.0, 0.75 * side.y * side.y);
    let split = mottling(p * vec2f(5.0, 1.6)) * edge * (1.0 - smoothstep(0.004, 0.012, pixel));
    return vec3f(1.0 + near * (1.05 * edge * (0.8 + 0.4 * own) - 0.77 + 0.5 * split), near * 0.85 * (1.0 - edge) * side * vec2f(-1.0, -0.3));
}

fn barkLook(s: Surface, size: Footprint) -> BarkLook {
    let at = s.uv + vec2f(0, f32((s.effect.z >> 8u) & 1023u) * 0.37);
    let pixel = max(length(size.across), length(size.down));
    let high = s.p.z - bitcast<f32>(s.effect.y);
    let light = dot(s.color, vec3f(0.2126, 0.7152, 0.0722));
    let tree = unpack4x8unorm(s.effect.z);
    var patches = 0.0;
    var blots = 0.0;
    if (pixel < 0.28) { patches = ringNoise(at * vec2f(3.0 / BARK_TILE, 0.8), 3.0) * (1.0 - smoothstep(0.08, 0.28, pixel)); }
    if (pixel < 0.11) { blots = ringNoise(at * vec2f(8.0 / BARK_TILE, 3.1) + vec2f(0, 17), 8.0) * (1.0 - smoothstep(0.03, 0.11, pixel)); }
    let birch = smoothstep(0.3, 0.45, light);
    let old = 1.0 - smoothstep(0.5, 2.4, high + 2.2 * patches + 1.4 * blots);
    let thin = 1.0 - smoothstep(0.4, 1.6, 0.02 * f32(s.effect.z & 255u));
    let furrowed = (1.0 - 0.45 * thin) * mix(mix(1.0, 0.4, smoothstep(0.13, 0.22, light)), mix(0.14, 1.0, old), birch);

    var tone = 1.0;
    var slope = vec2f(0);
    var rough = 0.0;
    if (view.air.w > 0.0) {
        let scale = 1.0 / BARK_TILE;
        let color = textureSampleGrad(detailColor, detailWrap, at * scale, 8 + NOISES, size.across * scale, size.down * scale);
        let shape = textureSampleGrad(detailShape, detailWrap, at * scale, 8, size.across * scale, size.down * scale);
        tone = 2.0 * color.g;
        slope = 3.0 * (shape.xy - vec2f(0.5));
        rough = shape.z - 0.5;
    } else {
        let plain = plainBark(at, pixel);
        tone = plain.x;
        slope = plain.yz;
        rough = 0.3 * (1.0 - tone);
    }
    tone = mix(1.0, tone, furrowed);
    slope *= furrowed;
    rough *= furrowed;

    var color = mix(s.color, vec3f(0.075, 0.066, 0.057), birch * old);
    let orange = smoothstep(1.7, 2.2, s.color.r / max(s.color.g, 0.001));
    color = mix(color, mix(vec3f(light), s.color, 0.3) * 0.85, orange * (1.0 - smoothstep(1.5, 7.0, high + 4.0 * patches + 2.0 * blots)));
    color *= tone * mix(vec3f(0.9, 1.0, 1.12), vec3f(1.05, 1.0, 0.92), clamp(tone - 0.4, 0.0, 1.0));
    color *= 1.12 * (1.0 + 0.65 * patches + 0.35 * blots) * mix(0.85, 1.2, tree.y);
    if (birch * (1.0 - old) > 0.0) {
        let q = at * vec2f(7.0 / BARK_TILE, 12.0);
        let row = floor(q.y);
        let x = q.x + 7.0 * jitter(bitcast<u32>(i32(row)) * 0x9e3779b9u);
        let cell = floor(x) - 7.0 * floor(floor(x) / 7.0);
        let own = vec2f(cellNoise(vec2f(cell, row)), cellNoise(vec2f(cell + 31.0, row))) + vec2f(0.5);
        let wide = max(0.05, 12.0 * length(vec2f(size.across.y, size.down.y)));
        let thick = 0.03 + 0.11 * own.y * own.y;
        let across = 1.0 - smoothstep(0.15, 0.4, abs(fract(x) - 0.5) / (0.35 + 0.8 * own.y));
        let dash = clamp((thick + 0.5 * wide - abs(fract(q.y) - 0.25 - 0.5 * fract(own.x * 7.0) + 0.3 * blots)) / wide, 0.0, 1.0) * min(1.0, 2.0 * thick / wide);
        let scar = smoothstep(0.24, 0.32, ringNoise(at * vec2f(4.0 / BARK_TILE, 1.7) + vec2f(0, 71), 4.0) + 0.3 * blots);
        color *= 1.0 - birch * (1.0 - old) * max(0.8 * dash * across * step(own.x, 0.5), 0.7 * scar);
    }
    let shade = s.n.y;
    let lichen = smoothstep(0.1, 0.34, blots + 0.6 * patches + 0.1 * shade) * (1.0 - 0.7 * birch) * (1.0 - 0.5 * thin);
    color = mix(color, vec3f(0.17, 0.19, 0.13) * min(tone, 1.3), 0.3 * lichen);
    let damp = 1.0 - smoothstep(0.15, 0.95, high + 0.5 * blots);
    color *= 1.0 - 0.6 * damp;
    let moss = (1.0 - smoothstep(0.4, 2.0, high + 1.6 * blots + 0.8 * patches)) * smoothstep(-0.75, 0.6, shade + 1.2 * patches);
    color = mix(color, vec3f(0.085, 0.108, 0.026) * (0.45 + 0.55 * tone), 0.8 * moss);
    rough += 0.08 * damp + 0.1 * moss;

    let a = cross(size.dy, s.n);
    let b = cross(s.n, size.dx);
    let turned = select(-1.0, 1.0, dot(size.dx, a) >= 0.0);
    let u = turned * (a * size.across.x + b * size.down.x);
    let v = turned * (a * size.across.y + b * size.down.y);
    let lean = slope.x * u / max(length(u), 1e-12) + slope.y * v / max(length(v), 1e-12);
    return BarkLook(max(color, vec3f(0)), normalize(s.n - 1.6 * view.effects.z * lean), rough);
}
