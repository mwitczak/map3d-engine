// Fills the detail textures once. Every pattern repeats after one tile.
// Lengths of features count per tile, so a period of 5 on 2.5 m is half a metre.

@group(0) @binding(0) var newColor: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(1) var newShape: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var finer: texture_2d_array<f32>;
@group(0) @binding(3) var coarser: texture_storage_2d_array<rgba8unorm, write>;

/// What `measure` found out about each recipe: the mean of its brightness, height and hue in XYZ, then how far
/// brightness and height usually are from it.
struct Measured { mean: vec4f, spread: vec4f }
@group(0) @binding(4) var<storage, read_write> measured: array<Measured, 27>;
/// What the recipes said: brightness and height, then hue, roughness and pores.
@group(0) @binding(5) var<storage, read_write> sketched: array<vec2u>;

/// Metres per tile, as in `RECIPES` of detail.wgsl.
const TILE = array<f32, 27>(2.5, 1.0, 1.2, 1.5, 3.0, 3.0, 2.5, 2.4, 1.2, 3.6,
    4.0, 2.4, 3.0, 4.0, 3.0, 3.0, 1.6, 3.0, 4.0, 2.0, 1.2, 2.4, 3.0, 1.0, 1.14, 2.0, 2.4);
/// How far the brightness of a texel usually is from the mean. The recipes only say where a surface is bright or dark, so
/// changing one never makes it noisier. From further away a pixel holds many texels and most of this is gone.
const CONTRAST = array<f32, 27>(0.10, 0.09, 0.05, 0.055, 0.13, 0.15, 0.15, 0.09, 0.30, 0.19,
    0.22, 0.12, 0.13, 0.16, 0.22, 0.17, 0.22, 0.15, 0.15, 0.19, 0.15, 0.12, 0.11, 0.11, 0.07, 0.10, 0.13);
/// How the colour turns where the hue of a recipe grows, in red, green and blue.
const HUE = array<vec3f, 27>(TONED, TONED, TONED, TONED, TONED, vec3f(0.13, 0.02, -0.12), vec3f(0.07, 0, -0.1), TONED, TONED, vec3f(0.1, 0, -0.13),
    vec3f(0.21, 0.02, -0.10), vec3f(0.09, 0.01, -0.08), vec3f(0.10, 0.02, -0.10), vec3f(0.20, 0.03, -0.06), vec3f(0.08, 0.01, -0.12),
    vec3f(0.19, 0.0, -0.13), vec3f(0.06, 0, -0.08), vec3f(0.08, 0, -0.10), vec3f(0.05, 0, -0.06), vec3f(0.06, 0, -0.07), vec3f(0.05, 0, -0.06),
    vec3f(0.08, 0.01, -0.10), vec3f(0.08, 0, -0.10), vec3f(0.14, -0.02, -0.10), vec3f(0.22, -0.02, -0.18), vec3f(-0.02, 0.05, -0.06), vec3f(0.10, 0.0, -0.10));
/// Bright places are a little warmer than dark ones.
const TONED = vec3f(0.12, 0.0, -0.16);
/// The layers of noise before the first material.
const NOISES = 2u;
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

struct Grain {
    /// Height in metres.
    high: f32,
    /// Brightness and hue. Only their shape counts, since `bake` takes off the mean and sets the contrast.
    tone: f32,
    hue: f32,
    /// Roughness and pores around zero.
    rough: f32,
    pores: f32,
}

/// A recipe whose hue follows its brightness.
fn even(v: vec4f) -> Grain { return Grain(v.x, v.y, 1.7 * v.y, v.z, v.w); }

/// Long thin stalks that lie in two directions. Whole numbers keep the turned plans periodic.
fn stalks(uv: vec2f, across: i32, along: i32, seed: u32) -> f32 {
    // They bend, or the two directions would look woven.
    let p = uv + 0.016 * vec2f(noise(uv, vec2i(21), seed + 2u), noise(uv, vec2i(21), seed + 3u));
    return noise(vec2f(2.0 * p.x + p.y, p.y - 2.0 * p.x), vec2i(across, along), seed)
        + noise(vec2f(p.x - 2.0 * p.y, p.x + 2.0 * p.y), vec2i(across - 6, along + 2), seed + 1u);
}

fn substance(layer: u32, uv: vec2f) -> Grain {
    let slow = noise(uv, vec2i(4), layer * 16u) + 0.6 * noise(uv, vec2i(9), layer * 16u + 1u);
    let mid = noise(uv, vec2i(19), layer * 16u + 2u) + 0.7 * noise(uv, vec2i(41), layer * 16u + 3u);
    let fine = noise(uv, vec2i(97), layer * 16u + 4u);
    switch layer {
        case 0u: { // plaster: trowelled, with damp patches
            return even(vec4f(0.0015 * mid + 0.001 * fine, 0.09 * slow + 0.08 * mid + 0.05 * fine, 0.08 * slow, 0.4 * slow));
        }
        case 1u: { // fired clay
            return even(vec4f(0.001 * mid + 0.0008 * fine, 0.10 * slow + 0.10 * mid + 0.08 * fine, 0.12 * mid, 0.3 * mid));
        }
        case 2u: { // sheet metal: slight dents and run-off marks
            let run = noise(uv, vec2i(23, 3), 40u);
            return even(vec4f(0.001 * slow, 0.05 * slow + 0.08 * run, 0.16 * run + 0.10 * slow, -0.5));
        }
        case 3u: { // cut stone
            return even(vec4f(0.0012 * mid + 0.0008 * fine, 0.08 * slow + 0.09 * mid + 0.08 * fine, 0.12 * slow, 0.3 * slow));
        }
        case 4u: { // soil and gravel
            let s = stones(uv, 60, 70u);
            return even(vec4f(0.006 * mid - 0.008 * min(s.x, 0.8), 0.12 * slow + 0.12 * mid + 0.16 * s.y, 0.06 * slow, 0.3 + 0.2 * slow));
        }
        case 5u: { // turf
            // Tussocks of a hand to a foot, with blades that hang over dark gaps.
            let p = uv + 0.02 * vec2f(noise(uv, vec2i(9), 92u), noise(uv, vec2i(9), 93u));
            let large = stones(p, 13, 94u);
            let small = stones(p, 31, 97u);
            let blades = stalks(p, 53, 17, 90u);
            let tussock = 0.4 * (0.5 - large.x) + 0.6 * (0.5 - small.x);
            return Grain(0.05 * tussock + 0.008 * blades, 0.45 * tussock + 0.12 * small.y + 0.45 * blades + 0.3 * fine,
                0.7 * large.y + 0.6 * small.y + 0.5 * blades + 0.8 * slow, 0.10 * slow - 0.25 * tussock, 0.4);
        }
        case 6u: { // asphalt: stones in tar, worn in patches
            let s = stones(uv, 90, 110u);
            let grit = stones(uv, 125, 114u);
            let worn = smoothstep(-0.1, 0.4, slow);
            // Pale chips stand out where the tar has worn off.
            let chip = smoothstep(0.12, 0.3, s.y) * (1.0 - smoothstep(0.3, 0.55, s.x));
            return even(vec4f(-0.004 * min(s.x, 0.7) - 0.002 * min(grit.x, 0.7), 0.14 * slow + 0.10 * mid + 0.16 * s.y + 0.20 * grit.y + (0.12 + 0.3 * worn) * chip,
                -0.14 * (worn - 0.15) + 0.08 * mid, 0.35 * mid - 0.2 * worn));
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
            return even(vec4f(rough, 0.34 * lump + 0.30 * piece + 0.16 * crumb + 0.2 * small.y + 0.16 * slow + 0.16 * mid + 0.1 * fine - 0.35,
                0.05 * slow - 0.08 * lump, 0.4 - 0.2 * lump));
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
            return even(vec4f(0.0056 * plate * (1.0 + 0.5 * large.y) - 0.0013 * split + 0.0006 * grain,
                0.85 * plate * (1.0 + 0.6 * large.y) - 0.3 * split + 0.16 * small.y * plate + 0.26 * grain * plate + 0.14 * slow - 0.42,
                0.16 - 0.24 * plate, 0.3 - 0.4 * plate));
        }
        case 10u: { // meadow: herbs, straw and seed heads between tall stalks
            let p = uv + 0.03 * vec2f(noise(uv, vec2i(7), 170u), noise(uv, vec2i(7), 171u));
            // Each kind of plant grows in patches of half a metre to a metre.
            let kind = noise(p, vec2i(5), 172u) + 0.9 * noise(p, vec2i(11), 173u);
            let clump = stones(p, 17, 174u);
            let tuft = stones(p, 41, 177u);
            let stalk = stalks(p, 67, 19, 180u);
            let head = stones(uv, 37, 183u);
            let flower = smoothstep(0.24, 0.3, head.y) * (1.0 - smoothstep(0.12, 0.3, head.x));
            let body = 0.45 * (0.5 - clump.x) + 0.55 * (0.5 - tuft.x);
            return Grain(0.09 * body + 0.012 * stalk, 0.34 * body + 0.42 * stalk + 0.20 * fine + 0.10 * tuft.y + 0.34 * flower,
                1.3 * kind + 0.6 * clump.y + 0.4 * stalk + 0.2 * fine, 0.06 * slow - 0.2 * body, 0.4);
        }
        case 11u: { // lawn: short blades of one height, a few of them pale
            let blades = stalks(uv, 97, 37, 186u);
            let tuft = stones(uv, 43, 189u);
            return Grain(0.012 * blades + 0.01 * (0.5 - tuft.x), 0.6 * blades + 0.4 * fine + 0.25 * (0.5 - tuft.x) + 0.10 * mid,
                0.8 * slow + 0.5 * tuft.y + 0.3 * blades, 0.06 * slow, 0.3);
        }
        case 12u: { // crops: drilled rows, 25 cm apart, with leaves that close over dark earth
            let sway = 0.16 * noise(uv, vec2i(9, 12), 192u) + 0.10 * noise(uv, vec2i(31, 12), 193u);
            let row = 0.5 + 0.5 * cos(6.2831853 * (12.0 * uv.y + sway));
            let leaf = stones(uv, 47, 194u);
            let blades = noise(uv, vec2i(61, 97), 197u) + noise(uv, vec2i(113, 53), 198u);
            let green = row + 0.6 * (0.5 - leaf.x) + 0.25 * mid;
            return Grain(0.07 * green, 0.42 * green + 0.24 * blades + 0.12 * leaf.y, 0.5 * slow - 0.4 * green + 0.5 * leaf.y, 0.05 - 0.1 * row, 0.4);
        }
        case 13u: { // reeds and sedge: tall tussocks with wet, dark gaps
            let p = uv + 0.03 * vec2f(noise(uv, vec2i(7), 208u), noise(uv, vec2i(7), 209u));
            let clump = stones(p, 9, 210u);
            let tuft = stones(p, 29, 213u);
            let stalk = stalks(p, 71, 17, 216u);
            let body = 0.7 * (0.62 - clump.x) + 0.4 * (0.5 - tuft.x);
            return Grain(0.12 * body + 0.012 * stalk, 0.40 * smoothstep(-0.15, 0.3, body) + 0.36 * stalk + 0.2 * fine + 0.12 * tuft.y,
                1.2 * clump.y + 0.7 * slow + 0.5 * stalk, 0.05 - 0.2 * body, 0.5);
        }
        case 14u: { // stubble: cut straw in rows, with chaff on the earth between them
            let sway = 0.10 * noise(uv, vec2i(9, 12), 224u);
            let row = 0.5 + 0.5 * cos(6.2831853 * (12.0 * uv.y + sway));
            let cut = stones(uv, 71, 225u);
            let chaff = stalks(uv, 59, 21, 228u);
            let straw = pow(row, 3.0) * (1.0 - smoothstep(0.15, 0.55, cut.x)) * (0.7 + cut.y);
            return Grain(0.05 * straw + 0.004 * chaff, 0.55 * straw + 0.16 * row + 0.32 * chaff + 0.12 * mid + 0.12 * fine,
                straw + 0.8 * chaff + 0.5 * slow, 0.04 * slow, 0.4);
        }
        case 15u: { // the floor of a forest: fallen leaves and needles, moss in the hollows
            let p = uv + 0.02 * vec2f(noise(uv, vec2i(23), 240u), noise(uv, vec2i(23), 241u));
            let leaf = stones(p, 41, 242u);
            let small = stones(p, 67, 245u);
            let needles = stalks(uv, 83, 23, 248u);
            let lying = smoothstep(-0.2, 0.1, leaf.y) * (1.0 - smoothstep(0.3, 0.5, leaf.x));
            return Grain(0.012 * lying + 0.02 * mid, 0.42 * lying * (0.7 + leaf.y) + 0.26 * small.y + 0.3 * needles + 0.22 * mid,
                1.3 * leaf.y * lying + 0.8 * small.y + 0.9 * mid + 0.6 * slow, 0.05 * slow - 0.06 * lying, 0.5);
        }
        case 16u: { // gravel: loose stones of two sizes, each with a shade of its own
            let large = stones(uv, 43, 256u);
            let small = stones(uv, 79, 259u);
            let top = 1.0 - smoothstep(0.1, 0.62, large.x);
            let stone = select(small.y, 1.3 * large.y, large.x < 0.42);
            return Grain(0.012 * top + 0.004 * (0.5 - small.x), 0.38 * stone + 0.34 * top + 0.16 * (0.5 - small.x) + 0.08 * mid,
                1.6 * stone + 0.4 * slow, 0.05 * slow - 0.08 * top, 0.35);
        }
        case 17u: { // a dirt road: trodden earth, dust and single stones
            let s = stones(uv, 53, 272u);
            let stone = smoothstep(0.18, 0.28, s.y) * (1.0 - smoothstep(0.18, 0.36, s.x));
            let hollow = noise(uv, vec2i(13), 275u) + 0.6 * noise(uv, vec2i(29), 276u);
            return Grain(0.014 * hollow + 0.008 * stone, 0.16 * hollow + 0.16 * mid + 0.20 * fine + 0.30 * stone + 0.08 * slow,
                0.7 * hollow + 0.5 * slow - 0.8 * stone, 0.10 * hollow - 0.1 * stone, 0.45);
        }
        case 18u: { // worn asphalt: bare stones, and a net of cracks where it has given way
            let s = stones(uv, 131, 288u);
            let grit = stones(uv, 83, 291u);
            let tired = smoothstep(-0.05, 0.4, slow + 0.25 * mid);
            let p = uv + 0.012 * vec2f(noise(uv, vec2i(29), 294u), noise(uv, vec2i(29), 295u));
            let net = plates(p, vec2i(13), 296u);
            let crack = tired * (1.0 - smoothstep(0.015, 0.06, net.x));
            return Grain(-0.003 * min(s.x, 0.7) - 0.004 * crack, 0.20 * s.y + 0.26 * grit.y * (0.5 + tired) + 0.12 * mid + 0.10 * tired - 0.55 * crack,
                grit.y + 0.8 * slow, 0.10 - 0.1 * tired, 0.3 - 0.2 * tired);
        }
        case 19u: { // cobblestones: worn round, with sand and moss in the joints
            let p = uv + 0.008 * vec2f(noise(uv, vec2i(19), 304u), noise(uv, vec2i(19), 305u));
            let s = plates(p, vec2i(13, 14), 306u);
            let dome = smoothstep(0.03, 0.30, s.x);
            return Grain(0.022 * dome + 0.0015 * mid, 0.50 * dome + 0.55 * s.y + 0.16 * mid + 0.12 * fine, 2.2 * s.y - 0.4 * dome + 0.5 * slow,
                0.14 - 0.26 * dome, 0.4 - 0.5 * dome);
        }
        case 20u: { // concrete blocks of 10 by 20 cm in herringbone
            let q = uv * 12.0;
            let c = vec2i(floor(q));
            let kind = ((c.x - c.y) % 4 + 4) % 4;
            // Two squares make one block. This is the lower left one of them.
            let own = c - select(vec2i(0), vec2i(1, 0), kind == 1) - select(vec2i(0), vec2i(0, 1), kind == 2);
            let flat = kind < 2;
            let size = select(vec2f(1, 2), vec2f(2, 1), flat);
            let edge = min(q - vec2f(own), size - (q - vec2f(own)));
            let away = min(edge.x, edge.y);
            let top = smoothstep(0.02, 0.09, away);
            let shade = at(own, vec2i(12), 320u);
            return Grain(0.004 * top + 0.0006 * mid, 0.30 * top + 0.30 * shade + 0.10 * mid + 0.16 * fine + 0.10 * slow, 1.6 * shade + 0.6 * slow,
                0.1 - 0.12 * top, 0.3 - 0.2 * top);
        }
        case 21u: { // old concrete: run-off, lime, pinholes and hair cracks
            let run = noise(uv, vec2i(29, 3), 336u) + 0.6 * noise(uv, vec2i(61, 7), 337u);
            let hole = smoothstep(0.3, 0.42, noise(uv, vec2i(53), 338u));
            let p = uv + 0.02 * vec2f(noise(uv, vec2i(17), 339u), noise(uv, vec2i(17), 340u));
            let crack = (1.0 - smoothstep(0.006, 0.02, plates(p, vec2i(4), 341u).x)) * smoothstep(-0.05, 0.25, slow);
            return Grain(0.0012 * mid - 0.003 * hole - 0.002 * crack, 0.22 * slow + 0.18 * run + 0.12 * mid + 0.08 * fine - 0.16 * hole - 0.22 * crack,
                0.8 * run + 0.9 * slow, 0.12 * slow + 0.08 * run, 0.4 * slow);
        }
        case 22u: { // old plaster: damp stains, and places where the top coat has come off
            let edge = noise(uv, vec2i(5), 352u) + 0.55 * noise(uv, vec2i(13), 353u) + 0.3 * noise(uv, vec2i(37), 354u);
            let bare = smoothstep(0.38, 0.43, edge);
            return Grain(0.0015 * mid + 0.001 * fine - 0.004 * bare, 0.20 * slow + 0.14 * mid + 0.09 * fine - 0.30 * bare + 0.16 * bare * mid,
                0.6 * slow + 0.4 * mid - 0.9 * bare, 0.08 * slow + 0.1 * bare, 0.4 * slow + 0.2 * bare);
        }
        case 23u: { // old brick: soot, salt and chipped faces
            let salt = smoothstep(0.2, 0.55, noise(uv, vec2i(5), 368u) + 0.6 * noise(uv, vec2i(23), 369u));
            let chip = smoothstep(0.28, 0.4, noise(uv, vec2i(31), 370u));
            return Grain(0.0016 * mid + 0.001 * fine - 0.004 * chip, 0.16 * slow + 0.18 * mid + 0.12 * fine + 0.30 * salt - 0.14 * chip,
                0.8 * mid + 0.5 * slow - 1.2 * salt, 0.12 * mid + 0.08 * salt, 0.4 * mid);
        }
        case 24u: { // corrugated sheets: 15 waves of 76 mm, rust that runs down from the lap
            let wave = cos(6.2831853 * 15.0 * uv.x);
            let run = noise(uv, vec2i(37, 2), 384u) + 0.7 * noise(uv, vec2i(75, 5), 385u);
            let rust = smoothstep(0.1, 0.5, run + 0.5 * slow);
            let lap = 1.0 - smoothstep(0.004, 0.016, min(uv.y, 1.0 - uv.y));
            return Grain(0.005 * wave, 0.10 * wave + 0.10 * run + 0.06 * slow - 0.12 * rust - 0.20 * lap, 1.6 * rust + 0.3 * slow, 0.3 * rust + 0.08 * slow, -0.3 + 0.5 * rust);
        }
        case 25u: { // roofing felt: mineral grit, wrinkles and places where water stood
            let grit = stones(uv, 101, 400u);
            let wrinkle = noise(uv + 0.05 * vec2f(slow, mid), vec2i(3, 23), 403u);
            let pond = smoothstep(0.05, 0.3, slow + 0.3 * mid);
            return Grain(0.003 * wrinkle + 0.001 * (0.5 - grit.x), 0.22 * grit.y + 0.16 * slow + 0.12 * mid + 0.16 * wrinkle + 0.10 * pond,
                0.8 * mid - 1.0 * pond + 0.4 * grit.y, 0.06 * slow, 0.2);
        }
        case 26u: { // planks of 15 cm with grain, knots and staggered joints
            let v = uv.y * 16.0;
            let board = i32(floor(v));
            let away = min(fract(v), 1.0 - fract(v));
            let shade = at(vec2i(board, 3), vec2i(16), 416u);
            let joint = at(vec2i(board, 7), vec2i(16), 417u) + 0.5;
            let gap = abs(fract(uv.x - joint + 0.5) - 0.5);
            let top = smoothstep(0.02, 0.07, away) * smoothstep(0.0008, 0.0025, gap);
            // Every board comes from another piece of wood.
            let q = vec2f(uv.x, uv.y) + vec2f(0, 0.012 * noise(uv, vec2i(7, 16), 418u));
            let grain = noise(q, vec2i(5, 113), 419u) + 0.7 * noise(q, vec2i(11, 125), 420u);
            let knot = stones(uv, 11, 421u);
            let eye = smoothstep(0.2, 0.3, knot.y) * (1.0 - smoothstep(0.05, 0.16, knot.x));
            return Grain(0.004 * top + 0.0006 * grain, 0.42 * top + 0.32 * shade + 0.26 * grain + 0.06 * slow - 0.4 * eye,
                1.4 * shade + 0.5 * grain - 0.6 * eye, 0.12 - 0.12 * top, 0.3 - 0.2 * top);
        }
        default: { // cast concrete with pinholes
            let hole = smoothstep(0.34, 0.44, noise(uv, vec2i(53), 130u));
            return even(vec4f(0.001 * mid - 0.003 * hole, 0.10 * slow + 0.07 * mid - 0.12 * hole, 0.10 * slow, 0.3 * slow));
        }
    }
}

/// All recipes at all places. Compilers copy the recipes to each call of `substance`, so this is the only one.
@compute @workgroup_size(8, 8) fn sketch(@builtin(global_invocation_id) id: vec3u) {
    let g = substance(id.z, (vec2f(id.xy) + 0.5) / 256.0);
    sketched[placeOf(vec2i(id.xy), id.z)] = vec2u(pack2x16float(vec2f(g.tone, 64.0 * g.high)), pack4x8snorm(vec4f(0.25 * g.hue, g.rough, g.pores, 0)));
}

fn placeOf(p: vec2i, layer: u32) -> u32 {
    let q = vec2u(p & vec2i(255));
    return q.x + 256u * (q.y + 256u * layer);
}

/// Brightness and height of a recipe at a texel, over the edges as well.
fn sketchAt(p: vec2i, layer: u32) -> vec2f { return unpack2x16float(sketched[placeOf(p, layer)].x) * vec2f(1, 1.0 / 64.0); }

/// One recipe from every fourth texel of every fourth row, shifted so that no wave of it falls in step.
@compute @workgroup_size(1) fn measure(@builtin(global_invocation_id) id: vec3u) {
    var sum = vec3f(0);
    var squares = vec2f(0);
    for (var i = 0u; i < 4096u; i++) {
        let p = vec2i(vec2u(i % 64u, i / 64u) * 4u + vec2u(vec2f(jitter(2u * i + 1u), jitter(2u * i + 2u)) * 4.0));
        let v = sketchAt(p, id.x);
        sum += vec3f(v, 4.0 * unpack4x8snorm(sketched[placeOf(p, id.x)].y).x);
        squares += v * v;
    }
    let mean = sum / 4096.0;
    measured[id.x] = Measured(vec4f(mean, 0), vec4f(sqrt(max(squares / 4096.0 - mean.xy * mean.xy, vec2f(1e-12))), 0, 0));
}

/// Smooth noise for patches and stains, in the first two layers. See `variation` in detail.wgsl.
@compute @workgroup_size(8, 8) fn vary(@builtin(global_invocation_id) id: vec3u) {
    let uv = (vec2f(id.xy) + 0.5) / 256.0;
    var v = vec4f(0);
    if (id.z == 0u) {
        // 256 m: patches of 51 and 14 m that bend each other, those of 3.5 m, and damp ground.
        let bend = vec2f(noise(uv, vec2i(5), 500u), noise(uv, vec2i(5), 501u));
        let broad = noise(uv + 0.16 * bend, vec2i(5), 502u) + 0.7 * noise(uv + 0.09 * bend, vec2i(18), 503u);
        v = vec4f(broad / 1.7, noise(uv - 0.022 * bend, vec2i(74), 504u), noise(uv + 0.12 * bend, vec2i(9), 505u), noise(uv, vec2i(37), 506u));
    } else {
        // 24 m: tufts of 0.8 m, the metres to two nets of cracks and tufts of half a metre.
        let bend = vec2f(noise(uv, vec2i(41), 510u), noise(uv, vec2i(41), 511u));
        let q = uv + 0.021 * bend;
        // Noise crosses zero along lines. Its slope there is about 1 per cell.
        let nets = vec2f(noise(q, vec2i(6), 512u) * 4.0, noise(q, vec2i(14), 513u) * 1.7);
        v = vec4f(noise(uv + 0.012 * bend, vec2i(31), 514u), clamp(2.0 * nets, vec2f(-0.5), vec2f(0.5)), noise(uv, vec2i(46), 515u));
    }
    textureStore(newColor, id.xy, id.z, vec4f(0.5) + v);
}

@compute @workgroup_size(8, 8) fn bake(@builtin(global_invocation_id) id: vec3u) {
    let p = vec2i(id.xy);
    let here = sketchAt(p, id.z);
    let more = unpack4x8snorm(sketched[placeOf(p, id.z)].y);
    // Central differences.
    let rise = vec2f(sketchAt(p + vec2i(1, 0), id.z).y - sketchAt(p - vec2i(1, 0), id.z).y,
        sketchAt(p + vec2i(0, 1), id.z).y - sketchAt(p - vec2i(0, 1), id.z).y);
    let slope = rise * 128.0 / TILE[id.z];
    let known = measured[id.z];
    let tone = max(-0.95, CONTRAST[id.z] * (here.x - known.mean.x) / known.spread.x);
    let high = 1.2 * CONTRAST[id.z] * (here.y - known.mean.y) / known.spread.y;
    let color = (1.0 + tone) * max(vec3f(0), vec3f(1) + (4.0 * more.x - known.mean.z) * HUE[id.z]);
    textureStore(newColor, id.xy, id.z + NOISES, vec4f(0.5 * color, clamp(0.5 + high, 0.0, 1.0)));
    textureStore(newShape, id.xy, id.z, vec4f(0.5 + 0.5 * slope / STEEP, 0.5 + more.y, 0.5 + more.z));
}

/// Halve a picture. Brightness, slopes and roughness all average linearly.
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) id: vec3u) {
    if (any(id.xy >= textureDimensions(coarser))) { return; }
    let p = 2u * id.xy;
    let sum = textureLoad(finer, p, id.z, 0) + textureLoad(finer, p + vec2u(1, 0), id.z, 0)
        + textureLoad(finer, p + vec2u(0, 1), id.z, 0) + textureLoad(finer, p + vec2u(1, 1), id.z, 0);
    textureStore(coarser, id.xy, id.z, 0.25 * sum);
}
