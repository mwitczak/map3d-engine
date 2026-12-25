// Fills the detail textures once. Every pattern repeats after one tile.
// Lengths of features count per tile, so a period of 5 on 2.5 m is half a metre.

@group(0) @binding(0) var newColor: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(1) var newShape: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var finer: texture_2d_array<f32>;
@group(0) @binding(3) var coarser: texture_storage_2d_array<rgba8unorm, write>;

/// Metres per tile, as in `DETAIL` of detail.wgsl.
const TILE = array<f32, 10>(2.5, 1.0, 1.2, 1.5, 3.0, 3.0, 2.5, 2.4, 1.2, 3.6);
/// Mean brightness of each recipe below, which is taken off, and how much is made of the rest.
const MEAN = array<f32, 10>(0.0045, 0.0029, -0.0033, -0.0051, -0.0101, 0.0691, 0.0172, 0.0034, 0.1578, -0.1323);
const GAIN = array<f32, 10>(1.7, 1.5, 1.3, 1.4, 1.3, 1.5, 1.5, 1.5, 1.3, 1.2);
/// How much warmer bright places are than dark ones. Dry blades of grass are straw, the shade between them is green.
const WARM = array<f32, 10>(1, 1, 1, 1, 1, 3.4, 0.6, 1, 1, 0.8);
/// Steepest slope that the texture holds.
const STEEP = 0.5;

fn jitter(value: u32) -> f32 {
    var h = (value ^ (value >> 16u)) * 0x7feb352du;
    h = (h ^ (h >> 15u)) * 0x846ca68bu;
    return f32((h ^ (h >> 16u)) >> 8u) / 16777216.0;
}

fn at(cell: vec2i, period: vec2i, seed: u32) -> f32 {
    let c = vec2u(((cell % period) + period) % period);
    return jitter((c.x * 0x8da6b343u) ^ (c.y * 0xd8163841u) ^ (seed * 0x9e3779b9u)) - 0.5;
}

/// Smooth noise from -0.5 to 0.5 with whole cells per tile.
fn noise(uv: vec2f, cells: vec2i, seed: u32) -> f32 {
    let p = uv * vec2f(cells);
    let c = vec2i(floor(p));
    let f = smoothstep(vec2f(0), vec2f(1), fract(p));
    return mix(mix(at(c, cells, seed), at(c + vec2i(1, 0), cells, seed), f.x),
        mix(at(c + vec2i(0, 1), cells, seed), at(c + vec2i(1, 1), cells, seed), f.x), f.y);
}

/// Distance to the nearest of scattered stones in cells, and the shade of that stone.
fn stones(uv: vec2f, cells: i32, seed: u32) -> vec2f {
    let p = uv * f32(cells);
    let c = vec2i(floor(p));
    var best = vec2f(9, 0);
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
        let o = c + vec2i(x, y);
        let away = vec2f(o) + 0.5 + 0.8 * vec2f(at(o, vec2i(cells), seed), at(o, vec2i(cells), seed + 1u)) - p;
        let d = length(away);
        if (d < best.x) { best = vec2f(d, at(o, vec2i(cells), seed + 2u)); }
    } }
    return best;
}

/// Distance to the edge between scattered plates in cells, the shade of the nearest plate
/// and whether the edge lies across (1) or runs upwards (0).
fn plates(uv: vec2f, cells: vec2i, seed: u32) -> vec3f {
    let p = uv * vec2f(cells);
    let c = vec2i(floor(p));
    var near = vec3f(9);
    var next = vec3f(9);
    var shade = 0.0;
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
        let o = c + vec2i(x, y);
        let away = vec2f(o) + 0.5 + 0.8 * vec2f(at(o, cells, seed), at(o, cells, seed + 1u)) - p;
        let d = dot(away, away);
        if (d < near.z) { next = near; near = vec3f(away, d); shade = at(o, cells, seed + 2u); }
        else if (d < next.z) { next = vec3f(away, d); }
    } }
    let side = normalize(next.xy - near.xy);
    return vec3f(dot(0.5 * (near.xy + next.xy), side), shade, side.y * side.y);
}

/// Height in metres, brightness, roughness and pores, the last three around zero.
fn substance(layer: u32, uv: vec2f) -> vec4f {
    let slow = noise(uv, vec2i(4), layer * 16u) + 0.6 * noise(uv, vec2i(9), layer * 16u + 1u);
    let mid = noise(uv, vec2i(19), layer * 16u + 2u) + 0.7 * noise(uv, vec2i(41), layer * 16u + 3u);
    let fine = noise(uv, vec2i(97), layer * 16u + 4u);
    switch layer {
        case 0u: { // plaster: trowelled, with damp patches
            return vec4f(0.0015 * mid + 0.001 * fine, 0.09 * slow + 0.08 * mid + 0.05 * fine, 0.08 * slow, 0.4 * slow);
        }
        case 1u: { // fired clay
            return vec4f(0.001 * mid + 0.0008 * fine, 0.10 * slow + 0.10 * mid + 0.08 * fine, 0.12 * mid, 0.3 * mid);
        }
        case 2u: { // sheet metal: slight dents and run-off marks
            let run = noise(uv, vec2i(23, 3), 40u);
            return vec4f(0.001 * slow, 0.05 * slow + 0.08 * run, 0.16 * run + 0.10 * slow, -0.5);
        }
        case 3u: { // cut stone
            return vec4f(0.0012 * mid + 0.0008 * fine, 0.08 * slow + 0.09 * mid + 0.08 * fine, 0.12 * slow, 0.3 * slow);
        }
        case 4u: { // soil and gravel
            let s = stones(uv, 60, 70u);
            return vec4f(0.006 * mid - 0.008 * min(s.x, 0.8), 0.12 * slow + 0.12 * mid + 0.16 * s.y, 0.06 * slow, 0.3 + 0.2 * slow);
        }
        case 5u: { // turf
            // Tussocks of a hand to a foot, with blades that hang over dark gaps.
            let p = uv + 0.02 * vec2f(noise(uv, vec2i(9), 92u), noise(uv, vec2i(9), 93u));
            let large = stones(p, 13, 94u);
            let small = stones(p, 31, 97u);
            // Whole numbers keep the turned plans periodic, and no blade runs along the tile.
            let blades = noise(vec2f(2.0 * p.x + p.y, p.y - 2.0 * p.x), vec2i(53, 17), 90u)
                + noise(vec2f(p.x - 2.0 * p.y, p.x + 2.0 * p.y), vec2i(47, 19), 91u);
            let tussock = 0.55 * (0.5 - large.x) + 0.45 * (0.5 - small.x);
            return vec4f(0.05 * tussock + 0.008 * blades, 0.16 * slow + 0.75 * tussock + 0.26 * large.y + 0.22 * small.y + 0.26 * blades,
                0.10 * slow - 0.25 * tussock, 0.4);
        }
        case 6u: { // asphalt: stones in tar, worn in patches
            let s = stones(uv, 90, 110u);
            let grit = stones(uv, 125, 114u);
            let worn = smoothstep(-0.1, 0.4, slow);
            // Pale chips stand out where the tar has worn off.
            let chip = smoothstep(0.12, 0.3, s.y) * (1.0 - smoothstep(0.3, 0.55, s.x));
            return vec4f(-0.004 * min(s.x, 0.7) - 0.002 * min(grit.x, 0.7), 0.14 * slow + 0.10 * mid + 0.16 * s.y + 0.20 * grit.y + (0.12 + 0.3 * worn) * chip,
                -0.14 * (worn - 0.15) + 0.08 * mid, 0.35 * mid - 0.2 * worn);
        }
        case 9u: { // ploughed earth: clods of all sizes between crumbs
            let p = uv + 0.03 * vec2f(noise(uv, vec2i(7), 160u), noise(uv, vec2i(7), 161u)) + 0.008 * vec2f(noise(uv, vec2i(31), 162u), noise(uv, vec2i(31), 163u));
            let large = stones(p, 13, 164u);
            let small = stones(p, 29, 167u);
            let crumbs = stones(p, 71, 170u);
            // Only some places have a clod. The rest has fallen to pieces.
            let lump = smoothstep(-0.1, 0.25, large.y) * (1.0 - smoothstep(0.15, 0.62, large.x));
            let piece = smoothstep(-0.2, 0.2, small.y) * (1.0 - smoothstep(0.15, 0.6, small.x));
            let crumb = 1.0 - smoothstep(0.1, 0.7, crumbs.x);
            let rough = 0.035 * lump + 0.016 * piece + 0.005 * crumb + 0.012 * mid;
            return vec4f(rough, 0.34 * lump + 0.30 * piece + 0.16 * crumb + 0.2 * small.y + 0.16 * slow + 0.16 * mid + 0.1 * fine - 0.35,
                0.05 * slow - 0.08 * lump, 0.4 - 0.2 * lump);
        }
        case 8u: { // bark: tall ragged plates with furrows between them and fine splits along them. X goes around the trunk.
            let p = uv + vec2f(0.03 * noise(uv, vec2i(5, 4), 140u) + 0.014 * noise(uv, vec2i(17, 11), 141u), 0.06 * noise(uv, vec2i(23, 3), 142u));
            let ragged = noise(uv, vec2i(41, 29), 143u);
            let large = plates(p, vec2i(18, 4), 144u);
            let small = plates(p, vec2i(43, 11), 148u);
            // Here and there a furrow closes and two plates join.
            let joined = max(0.0, noise(p, vec2i(13, 5), 146u));
            // Joints across the trunk are shallow.
            let plate = mix(smoothstep(0.03, 0.3, large.x + 0.13 * ragged + 0.5 * joined), 1.0, 0.8 * large.z);
            let split = plate * (1.0 - smoothstep(0.0, 0.16, small.x + 0.08 * ragged)) * (1.0 - 0.7 * small.z);
            let grain = noise(p, vec2i(89, 16), 152u) + 0.6 * noise(uv, vec2i(120, 60), 153u);
            // Less than the true height, since the slopes would not fit otherwise.
            return vec4f(0.0056 * plate * (1.0 + 0.5 * large.y) - 0.0013 * split + 0.0006 * grain,
                0.85 * plate * (1.0 + 0.6 * large.y) - 0.3 * split + 0.16 * small.y * plate + 0.26 * grain * plate + 0.14 * slow - 0.42,
                0.16 - 0.24 * plate, 0.3 - 0.4 * plate);
        }
        default: { // cast concrete with pinholes
            let hole = smoothstep(0.34, 0.44, noise(uv, vec2i(53), 130u));
            return vec4f(0.001 * mid - 0.003 * hole, 0.10 * slow + 0.07 * mid - 0.12 * hole, 0.10 * slow, 0.3 * slow);
        }
    }
}

@compute @workgroup_size(8, 8) fn bake(@builtin(global_invocation_id) id: vec3u) {
    let size = vec2f(textureDimensions(newColor));
    let uv = (vec2f(id.xy) + 0.5) / size;
    let step = 1.0 / size.x;
    let here = substance(id.z, uv);
    // Central differences, which wrap like the noise does.
    let rise = vec2f(substance(id.z, uv + vec2f(step, 0)).x - substance(id.z, uv - vec2f(step, 0)).x,
        substance(id.z, uv + vec2f(0, step)).x - substance(id.z, uv - vec2f(0, step)).x);
    let slope = rise / (2.0 * step * TILE[id.z]);
    let tone = GAIN[id.z] * (here.y - MEAN[id.z]);
    // Bright places are a little warmer than dark ones.
    let color = (1.0 + tone) * (vec3f(1) + tone * WARM[id.z] * vec3f(0.12, 0.0, -0.16));
    textureStore(newColor, id.xy, id.z, vec4f(0.5 * color, clamp(0.5 + tone, 0.0, 1.0)));
    textureStore(newShape, id.xy, id.z, vec4f(0.5 + 0.5 * slope / STEEP, 0.5 + here.z, 0.5 + here.w));
}

/// Halve a picture. Brightness, slopes and roughness all average linearly.
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) id: vec3u) {
    if (any(id.xy >= textureDimensions(coarser))) { return; }
    let p = 2u * id.xy;
    let sum = textureLoad(finer, p, id.z, 0) + textureLoad(finer, p + vec2u(1, 0), id.z, 0)
        + textureLoad(finer, p + vec2u(0, 1), id.z, 0) + textureLoad(finer, p + vec2u(1, 1), id.z, 0);
    textureStore(coarser, id.xy, id.z, 0.25 * sum);
}
