struct LocalLight {
    position: vec4f,
    radiance: vec4f,
    forward: vec4f,
}
struct Weather {
    surface: vec4f,
    fog: vec4f,
    drift: vec4f,
    field: vec4u,
    layer: vec4f,
    seasons: vec4f,
}
struct View {
    vp: mat4x4f,
    lightVP: mat4x4f,
    eye: vec4f,
    sun: vec4f,
    lens: vec4f,
    cutaway: vec4f,
    direct: vec4f,
    ambient: vec4f,
    lightGrid: vec4f,
    weather: Weather,
    photo: vec4f,
    effects: vec4f,
    display: vec4f,
    extra: vec4f,
    look: vec4f,
    volume: vec4f,
    air: vec4f,
    nearVP: mat4x4f,
    spotVP: mat4x4f,
    nearSun: vec4f,
    spotShadow: vec4f,
    shelterVP: mat4x4f,
    groundVP: mat4x4f,
    ground: vec4f,
    shelter: vec4f,
    bokeh: vec4f,
    grade: vec4f,
    roots: vec4f,
    wallLight: array<vec4f, 2>,
    veil: vec4f,
    disc: vec4f,
    pathInfo: vec4f,
    pathBounds: vec4f,
    pathPoints: array<vec4f, 9>,
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var comparison: sampler_comparison;
/// The scene in level water, then in wet ground.
@group(0) @binding(3) var mirrored: texture_2d_array<f32>;
@group(0) @binding(4) var smoothly: sampler;

/// One card style from a pack. Four weights stand for spring, summer, autumn and winter.
struct CardStyle {
    /// Shape, spread in time, whether there is an accent and spread in colour.
    form: vec4f,
    turning: vec4f,
    bare: vec4f,
    tint: mat4x4f,
    turned: array<vec4f, 3>,
    /// Colour, then how even in height the blades are.
    accent: vec4f,
}
const CARDS: u32 = 24u;
const SPRAY: u32 = 0u;
const BRANCH: u32 = 1u;
const BLADES: u32 = 2u;
@group(0) @binding(5) var<uniform> cards: array<CardStyle, 8>;

/// One kind of glass in a window grid.
struct Glass {
    /// Colour as in a vertex, then roughness.
    color: vec4f,
    /// Radiance, then whether it follows the night.
    glow: vec4f,
    /// Metallic, whether the panes are arched and the share of panes with this glass.
    form: vec4f,
}
struct WindowGrid { dark: Glass, lit: Glass }
/// Marks a window panel in `effect.x`. Other surfaces hold radiance there, at most 255.
const GRID: u32 = 256u;
/// Marks bark in `effect.x`. Then `effect.y` holds the height of its foot as a float and `effect.z` a number
/// of the tree above 8 bits for the girth of the stem. `uv` holds metres around and along the wood.
const BARK: u32 = 512u;
/// Marks a blend of two materials in `effect.x`. Then `effect.y` holds the colour of the second one and `effect.z`
/// its roughness, with its finish above 8 bits. `uv.x` grows from 0 to 1 towards it.
const MIXED: u32 = 1024u;
/// Vertices hold a tag below 32 and the number of a variant, which starts at 1. Here a variant has the tag 31 + number.
const VARIANTS: u32 = 31u;
/// A plain finish with a return lobe towards the source of a headlight beam.
const RETROREFLECTIVE: u32 = 50u;
/// The tag of ploughed earth, which has plain patterns of its own.
const SOIL: u32 = 38u;
/// The finish whose plain pattern, weather and season a variant shares, from tag 32 on.
const FAMILY = array<u32, 18>(7, 7, 7, 7, 6, 6, 38, 6, 6, 9, 5, 5, 11, 1, 2, 4, 11, 10);
fn family(tag: u32) -> u32 {
    if (tag <= VARIANTS) { return tag; }
    return FAMILY[min(tag - VARIANTS - 1u, 17u)];
}
/// `flags` hold three bits for light and weather, six for the tag and three for the way of its rows.
fn tagOf(flags: u32) -> u32 { return (flags >> 3u) & 63u; }
/// The flags of a vertex with its variant and the turn of its rows from one byte.
fn withVariant(flags: u32, mark: u32) -> u32 {
    let v = mark & 31u;
    return select((flags & 7u) | ((VARIANTS + v) << 3u) | ((mark >> 5u) << 9u), flags, v == 0u);
}
/// The same where the bit for light tells whether the tag is the number of a variant.
fn withOwnVariant(flags: u32, turn: u32) -> u32 {
    return select(flags, (flags & 6u) | ((VARIANTS + ((flags >> 3u) & 31u)) << 3u), (flags & 1u) != 0u) | (turn << 9u);
}
/// Pipelines leave out what they never draw. Walls know their creases, hold window panels or have rooms behind glass.
override wallSurfaces: bool = true;
/// Water, the sea and rock.
override landSurfaces: bool = true;
/// Windows without a room, such as those of a tram.
override plainWindows: bool = true;
/// Bark repeats after this many metres, and a whole number of times around a stem.
const BARK_TILE: f32 = 1.2;
/// Pipelines that never draw bark leave its code out.
override barkSurfaces: bool = true;
fn isBark(s: Surface) -> bool { return barkSurfaces && s.effect.x == BARK; }
/// Only meshes can blend two materials.
override blendSurfaces: bool = true;
/// Whether one of the two can be rock. Pipelines without such blends leave its code out.
override rockBlends: bool = true;
/// Whether weather can treat the two differently. Pipelines without such blends leave out that as well.
override mixedWeather: bool = true;
fn isBlend(s: Surface) -> bool { return blendSurfaces && s.effect.x == MIXED; }
fn isPanel(s: Surface) -> bool { return wallSurfaces && s.effect.x >= GRID && s.effect.x < BARK; }
/// Marks a wall that knows its creases in `effect.x`. Then `uv` holds the metres down to the ground and up to an
/// overhang, `params` those to a wall on the left and on the right, and `effect.y` the roughness and metallic.
const CREASED: u32 = 2048u;
fn isCreased(s: Surface) -> bool { return wallSurfaces && s.effect.x == CREASED; }
/// Metres to a crease that is not there.
const NO_CREASE: f32 = 1000.0;
@group(0) @binding(6) var<uniform> grids: array<WindowGrid, 8>;
@group(0) @binding(7) var<storage, read> lightData: array<LocalLight>;
@group(0) @binding(8) var<storage, read> lightCells: array<u32>;
@group(0) @binding(9) var nearShadowMap: texture_depth_2d;
@group(0) @binding(10) var spotShadowMap: texture_depth_2d;
/// The highest surface over each place, seen from straight above.
@group(0) @binding(11) var shelterMap: texture_depth_2d;

struct Surface {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    @location(2) color: vec3f,
    @location(3) params: vec2f,
    @location(4) @interpolate(flat) effect: vec4u,
    @location(5) uv: vec2f,
}
@vertex fn shadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(p, 1);
}
fn direction(e: vec2f) -> vec3f {
    let z = 1.0 - abs(e.x) - abs(e.y);
    let fold = max(-z, 0.0);
    return normalize(vec3f(e - select(vec2f(-fold), vec2f(fold), e >= vec2f(0)), z));
}

@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec2f,
              @location(2) color: vec4f, @location(3) params: vec2f,
              @location(4) effect: vec4u) -> Surface {
    var s = surfaceAt(p, direction(n), color.rgb, params, effect);
    // Alpha below 32 marks a corner of a window panel: its edges and its grid.
    let code = u32(round(color.a * 255.0));
    if (code < 32u) {
        let counts = vec2f(f32(effect.x & 15u), f32(effect.x >> 4u));
        let share = vec2f(effect.yz) / 255.0;
        let packed = u32(round(params.y * 65535.0));
        // Across the panel `uv` counts panes, from the left and lower edges.
        s.uv = vec2f(f32(code & 1u), f32((code >> 1u) & 1u)) * (counts / share + vec2f(1));
        let first = u32(round(params.x * 65535.0));
        // Only the height above the ground differs between corners, so the metallic goes with the variant and the seed.
        s.params = vec2f(f32(first >> 8u) / 255.0, creaseAway(first & 255u));
        s.effect = vec4u(GRID | (code >> 2u), effect.x | (effect.y << 8u) | (effect.z << 16u), packed, withVariant(effect.w, (packed >> 8u) & 31u));
    } else if (code == 249u) {
        // Both halves of a window start at a corner that they share, so they agree on a number for it.
        let k = bitcast<vec3u>(vec3i(floor(p * 8.0)));
        s.effect.z |= (1u + (scrambled((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u) ^ (k.z * 0xcb1ab31fu)) >> 9u)) << 8u;
    }
    if (code == 250u) {
        let first = u32(round(params.x * 65535.0));
        s.uv = vec2f(creaseAway(effect.x), creaseAway(effect.y));
        s.params = vec2f(creaseAway(effect.z), creaseAway(first & 255u));
        s.effect = vec4u(CREASED, (first >> 8u) | (u32(round(params.y * 65535.0)) & 0xff00u), 0u, s.effect.w);
    }
    if (code >= 64u && code < 128u) {
        let packed = vec2u(round(params * 65535.0));
        s.params = vec2f(f32(packed.x >> 8u) / 255.0, 0);
        s.uv = vec2f(f32(packed.y >> 8u) / 255.0, 0);
        s.effect = vec4u(MIXED, effect.x | (effect.y << 8u) | (effect.z << 16u), (packed.x & 255u)
                | ((((packed.y & 3u) << 1u) | (((packed.y >> 2u) & 63u) << 3u) | (((code >> 3u) & 7u) << 9u)) << 8u),
            withOwnVariant(effect.w, code & 7u));
    }
    // Meshes have no foot, so nothing on them is close to the ground.
    if (code == 254u) { return barked(s, effect.xyz, vec2f(1), courses(p, s.n), -1e6, 0u); }
    return s;
}

/// Metres to a crease from one byte, finest close to it.
fn creaseAway(code: u32) -> f32 {
    let t = f32(code) / 254.0;
    return select(42.0 * t * t - 2.0, NO_CREASE, code == 255u);
}

/// `place` is the share of the way around a stem, its girth in steps of 2 cm and the way along it in decimetres.
/// Other shapes leave it at zero and lay their bark out `flatly`.
fn barked(s: Surface, place: vec3u, scale: vec2f, flatly: vec2f, foot: f32, tree: u32) -> Surface {
    var b = s;
    b.uv = flatly;
    if (place.y > 0u) {
        let turns = max(1.0, round(f32(place.y) * 0.02 * scale.x / BARK_TILE));
        b.uv = vec2f(f32(place.x) / 255.0 * turns * BARK_TILE, f32(place.z) * 0.1 * scale.y);
    }
    b.effect = vec4u(BARK, bitcast<u32>(foot), (tree & 0xffffff00u) | place.y, s.effect.w);
    return b;
}

fn surfaceAt(p: vec3f, n: vec3f, color: vec3f, params: vec2f, effect: vec4u) -> Surface {
    let uv = vec2f(f32((effect.w >> 3u) & 1u), f32((effect.w >> 4u) & 1u));
    // The metallic takes the high byte and the variant the low one.
    let packed = u32(round(params.y * 65535.0));
    return Surface(view.vp * vec4f(p, 1), p, n, linearColor(color), vec2f(params.x, f32(packed >> 8u) / 255.0),
        vec4u(effect.xyz, withVariant(effect.w, packed & 255u)), uv);
}

fn linearColor(color: vec3f) -> vec3f {
    if (view.display.z > 0.0) {
        return select(pow((color + vec3f(0.055)) / 1.055, vec3f(2.4)), color / 12.92, color <= vec3f(0.04045));
    }
    return pow(color, vec3f(2.2));
}

fn rotated(q: vec4f, v: vec3f) -> vec3f {
    let t = 2.0 * cross(q.xyz, v);
    return v + q.w * t + cross(q.xyz, t);
}

@vertex fn shadowModel(@location(0) p: vec3f, @location(5) at: vec3f,
                       @location(6) scale: vec3f, @location(7) q: vec4f) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(rotated(q, p * scale) + at, 1);
}

@vertex fn vsModel(@location(0) p: vec3f, @location(1) n: vec2f,
                   @location(2) color: vec4f, @location(3) params: vec2f,
                   @location(4) effect: vec4u, @location(5) at: vec3f,
                   @location(6) scale: vec3f, @location(7) q: vec4f,
                   @location(8) tint: vec4u) -> Surface {
    return placed(p, n, color, params, effect, at, scale, q, tint);
}

fn placed(p: vec3f, n: vec2f,
                   color: vec4f, params: vec2f,
                   effect: vec4u, at: vec3f,
                   scale: vec3f, q: vec4f,
                   tint: vec4u) -> Surface {
    let position = rotated(q, p * scale) + at;
    let normal = normalize(rotated(q, direction(n) / scale));
    let code = u32(round(color.a * 255.0));
    let rgb = select(color.rgb * (vec3f(tint.xyz) / 65535.0), color.rgb, (code & 1u) != 0u);
    let channel = (code >> 1u) & 7u;
    var material = effect;
    if (channel != 0u) {
        let mode = (tint.w >> (2u * channel)) & 3u;
        if (mode == 0u) { material = vec4u(0, 0, 0, effect.w); }
        if (mode == 3u) {
            let rounding = (vec3u(code) >> vec3u(4, 5, 6)) & vec3u(1);
            material = vec4u(effect.xyz / 4u + rounding, effect.w);
        }
        if (mode >= 2u) { material.w |= 1u; }
    }
    var s = surfaceAt(position, normal, rgb, params, material);
    // Only windows read the corner that `uv` holds. Elsewhere this tells a model from the ground that it stands on.
    if (code < 128u) {
        // Bit 15 covers a light fixture as a whole, including its support.
        if (effect.w < 128u) { s.uv = vec2f(select(-1.0, -2.0, (tint.w & 32768u) != 0u)); }
        return s;
    }
    let k = bitcast<vec2u>(vec2i(floor(at.xy * 16.0)));
    return barked(s, effect.xyz, scale.xz, courses(p * scale, direction(n)), at.z, scrambled((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u)));
}

/// Four samples around a place in a shadow map. `slope` is the depth of the lit surface per unit of `uv`.
fn shadowTaps(map: texture_depth_2d, uv: vec2f, z: f32, slope: vec2f) -> f32 {
    let a = vec2f(0.82, 0.36) / f32(textureDimensions(map).x);
    let b = vec2f(-a.y, a.x);
    let da = dot(a, slope);
    let db = dot(b, slope);
    return 0.25 * (
        textureSampleCompareLevel(map, comparison, uv - a, z - da) +
        textureSampleCompareLevel(map, comparison, uv + a, z + da) +
        textureSampleCompareLevel(map, comparison, uv - b, z - db) +
        textureSampleCompareLevel(map, comparison, uv + b, z + db));
}

/// Gradient noise from 0 to 1. Neighbouring pixels differ, and a pixel keeps its value while the camera turns.
fn grain(pixel: vec2f) -> f32 {
    return fract(52.9829189 * fract(dot(pixel, vec2f(0.06711056, 0.00583715))));
}

/// Shadows that widen with the distance between an object and its shadow, up to
/// `widest` texels. `scale` is the number of texels as long as the whole depth.
/// Fewer `taps` leave more grain in a wide edge.
fn softShadow(map: texture_depth_2d, uv: vec2f, z: f32, slope: vec2f, scale: f32, widest: f32, taps: i32) -> f32 {
    let size = vec2f(textureDimensions(map));
    let turn = 6.2831853 * grain(uv * size * 3.7);
    var depth = 0.0;
    var blockers = 0.0;
    let probes = taps * 3 / 5;
    for (var i = 0; i < probes; i++) {
        let r = sqrt((f32(i) + 0.5) / f32(probes)) * (widest - 1.0);
        let a = f32(i) * 2.3999632 + turn;
        let offset = r * vec2f(cos(a), sin(a));
        let d = textureLoad(map, clamp(vec2i(uv * size + offset), vec2i(0), vec2i(size) - vec2i(1)), 0)
            - dot(offset / size, slope);
        if (d < z) { depth += d; blockers += 1.0; }
    }
    if (blockers == 0.0) { return 1.0; }
    let gap = (z - depth / blockers) * scale;
    let spread = clamp(0.028 * view.look.x * gap, 0.9, widest) / size.x;
    var lit = 0.0;
    for (var i = 0; i < taps; i++) {
        let a = f32(i) * 2.3999632 + turn;
        let offset = sqrt((f32(i) + 0.5) / f32(taps)) * spread * vec2f(cos(a), sin(a));
        lit += textureSampleCompareLevel(map, comparison, uv + offset, z + dot(offset, slope));
    }
    return lit / f32(taps);
}

fn mapPlace(clip: vec2f) -> vec2f { return clip * vec2f(0.5, -0.5) + vec2f(0.5); }

fn farSunlight(p: vec3f, n: vec3f, soft: bool) -> f32 {
    let light = view.lightVP * vec4f(p + n * view.sun.w, 1);
    let uv = mapPlace(light.xy);
    let edge = max(abs(light.x), abs(light.y));
    if (edge >= 1.0) { return 1.0; }
    let z = light.z - 0.00015;
    var lit = 0.0;
    // The light covers 4 radii in depth and 2 radii over the width of the map.
    if (soft && view.look.x > 0.0) { lit = softShadow(shadowMap, uv, z, vec2f(0), 2.0 * f32(textureDimensions(shadowMap).x), 7.0, 10); }
    else { lit = shadowTaps(shadowMap, uv, z, vec2f(0)); }
    return mix(lit, 1.0, smoothstep(0.9, 1.0, edge));
}

/// Depth of a flat surface in the near cascade per unit of `uv`. Wide filters
/// follow it, so that a slope neither shades itself nor needs a large bias.
fn nearSlope(face: vec3f) -> vec2f {
    let m = view.nearVP;
    let x = vec3f(m[0].x, m[1].x, m[2].x);
    let y = vec3f(m[0].y, m[1].y, m[2].y);
    let z = vec3f(m[0].z, m[1].z, m[2].z);
    let depth = length(z);
    let away = min(dot(z, face) / depth, -0.1);
    return vec2f(-dot(x, face) / dot(x, x), dot(y, face) / dot(y, y)) * (2.0 * depth / away);
}

/// The part of the sun that reaches a place. `face` is the normal without surface detail.
/// The two cascades blend over the border of the near one.
/// A single far call keeps the shadow filter from being inlined three times.
fn sunlight(p: vec3f, n: vec3f, face: vec3f, soft: bool) -> f32 {
    var blend = 1.0;
    var lit = 0.0;
    if (view.nearSun.x != 0.0) {
        let light = view.nearVP * vec4f(p + face * view.nearSun.x, 1);
        blend = smoothstep(0.8, 0.97, max(abs(light.x), abs(light.y)));
        if (blend < 1.0) {
            let uv = mapPlace(light.xy);
            let z = light.z - view.nearSun.y;
            if (soft && view.look.x > 0.0) { lit = softShadow(nearShadowMap, uv, z, nearSlope(face), view.nearSun.z, view.nearSun.w, 16); }
            else if (soft) { lit = shadowTaps(nearShadowMap, uv, z, nearSlope(face)); }
            else { lit = shadowTaps(nearShadowMap, uv, z, vec2f(0)); }
            if (blend <= 0.0) { return lit; }
        }
    }
    return mix(lit, farSunlight(p, n, soft), blend);
}

/// The part of the main spot light that reaches a place. `ray` leads to the lamp.
fn spotlight(p: vec3f, n: vec3f, ray: vec3f) -> f32 {
    let distance = length(ray);
    let texel = view.spotShadow.x * distance;
    let light = view.spotVP * vec4f(p + texel * (1.5 * n + ray / distance), 1);
    // The map leaves out what is closest to the lamp.
    if (light.w <= 0.0 || light.z <= 0.0) { return 1.0; }
    let place = light.xyz / light.w;
    return shadowTaps(spotShadowMap, mapPlace(place.xy), min(place.z, 1.0), vec2f(0));
}

fn visibility(nd: f32, k: f32) -> f32 {
    return nd / (nd * (1.0 - k) + k);
}

fn localLight(s: Surface, n: vec3f, wet: f32, slick: f32) -> vec3f {
    if (view.ambient.w == 0.0 || view.lightGrid.z <= 0.0) { return vec3f(0); }
    let side = i32(view.lightGrid.w);
    let cell = vec2i(floor((s.p.xy - view.lightGrid.xy) * view.lightGrid.z));
    if (any(cell < vec2i(0)) || any(cell >= vec2i(side))) { return vec3f(0); }
    let header = u32(cell.y * side + cell.x) * 2u;
    let start = lightCells[header];
    let count = lightCells[header + 1u];
    if (count == 0u) { return vec3f(0); }
    var sum = vec3f(0);
    let eye = normalize(view.eye.xyz - s.p);
    for (var i = 0u; i < count; i++) {
        let lamp = lightData[lightCells[start + i]];
        let ray = lamp.position.xyz - s.p;
        let distance2 = dot(ray, ray);
        if (distance2 >= lamp.position.w * lamp.position.w) { continue; }
        let d = max(sqrt(distance2), 0.001);
        let fade = max(0.0, 1.0 - d / max(0.001, lamp.position.w));
        let l = ray / d;
        var power = fade * fade;
        if (lamp.forward.w > 0.5) {
            power *= smoothstep(0.22, 0.81, l.z);
        } else if (dot(lamp.forward.xyz, lamp.forward.xyz) > 0.5) {
            power *= smoothstep(0.76, 0.95, dot(-l, lamp.forward.xyz));
        }
        let cosine = max(0.0, dot(n, l));
        if (lamp.radiance.w > 0.5 && power * cosine > 0.0) { power *= spotlight(s.p, n, ray); }
        if (power * cosine <= 0.0) { continue; }
        var highlight = 0.0;
        if (wet > 0.0) {
            let alignment = clamp(dot(reflect(-l, n), eye), 0.0, 1.0);
            highlight = wet * 0.32 * pow(alignment, 26.0);
            if (view.effects.w > 0.0) {
                let reflected = reflect(-l, n);
                let error = reflected - eye;
                let side = dot(error.xy, vec2f(-eye.y, eye.x));
                let streak = exp(-84.0 * side * side - 7.0 * dot(error, error));
                highlight += view.effects.w * wet * 1.65 * streak;
                // Standing water and ice show the lamp itself.
                if (slick > 0.0) { highlight += view.effects.w * slick * 4.0 * pow(alignment, 700.0); }
            }
        }
        // Use the incident beam after reach, cone and shadow tests. Widen
        // the return lobe for an elevated camera and limit it close to the lamp.
        var gain = 1.0;
        if (lamp.forward.w < -0.5 && tagOf(s.effect.w) == RETROREFLECTIVE) {
            gain += 2.8 * smoothstep(0.0, 0.72, dot(eye, l)) / (1.0 + 5.0 * power);
        }
        sum += lamp.radiance.xyz * (power * cosine) * (s.color * gain + vec3f(highlight));
    }
    return sum * view.direct.w;
}

/// Light in the tips of grass and ripe crops, for each unit of sunlight. A field seen at a low angle shows only tips.
/// They glow most against a low sun and dry out in winter. Wet blades lie down and stick together.
fn velvet(s: Surface, v: vec3f, nl: f32, fuzz: f32) -> vec3f {
    let l = view.sun.xyz;
    let rim = 1.0 - clamp(dot(s.n, v), 0.0, 1.0);
    let against = 0.5 - 0.5 * dot(l, v);
    let low = 1.0 - smoothstep(0.3, 0.95, l.z);
    // Up close there are real blades.
    let far = 0.2 + 0.8 * smoothstep(12.0, 60.0, dot(view.eye.xyz - s.p, v));
    let dry = (1.0 - 0.8 * view.weather.surface.x) * (1.0 - 0.7 * view.weather.surface.z) * (1.0 - 0.75 * view.weather.seasons.w);
    let glow = fuzz * far * low * dry * rim * rim * rim * (0.25 + 0.75 * against * against) * smoothstep(0.0, 0.15, nl);
    return 0.3 * glow * vec3f(1.12, 1.04, 0.72) * s.color;
}

fn directional(s: Surface, n: vec3f, fuzz: f32) -> vec3f {
    if (all(view.direct.xyz == vec3f(0))) { return vec3f(0); }
    let l = view.sun.xyz;
    let nl = dot(n,l);
    if (nl <= 0.0) { return vec3f(0); }
    let v = normalize(view.eye.xyz - s.p);
    let halfDir = l + v;
    let h = select(vec3f(0), normalize(halfDir), dot(halfDir, halfDir) > 1e-10);
    let nv = max(dot(n,v), 0.001);
    let nh = clamp(dot(n,h), 0.0, 1.0);
    let hv = clamp(dot(h,v), 0.0, 1.0);
    let r = max(0.16, s.params.x);
    let metal = s.params.y;
    let a2 = r*r*r*r;
    let denom = nh*nh*(a2 - 1.0) + 1.0;
    let distribution = a2 / (3.141593 * denom * denom);
    let k = (r+1.0)*(r+1.0)*0.125;
    let masking = visibility(nl,k) * visibility(nv,k);
    let f0 = mix(vec3f(0.04), s.color, metal);
    let f = f0 + (vec3f(1) - f0) * pow(1.0 - hv, 5.0);
    let specular = distribution * masking * f / max(4.0*nl*nv, 0.001);
    let diffuse = (vec3f(1) - f) * (1.0 - metal) * s.color / 3.141593;
    var light = (diffuse + specular) * nl;
    if (fuzz > 0.0) { light += velvet(s, v, nl, fuzz); }
    return light * surfaceSun() * sunlight(s.p, n, select(-s.n, s.n, dot(s.n, l) > 0.0), true) * cloudShade(s.p);
}

fn cellNoise(cell: vec2f) -> f32 {
    let k = bitcast<vec2u>(vec2i(cell));
    return jitter((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u)) - 0.5;
}

fn mottling(p: vec2f) -> f32 {
    let cell = floor(p);
    let f = smoothstep(vec2f(0), vec2f(1), fract(p));
    let a = mix(cellNoise(cell), cellNoise(cell + vec2f(1,0)), f.x);
    let b = mix(cellNoise(cell + vec2f(0,1)), cellNoise(cell + vec2f(1,1)), f.x);
    return mix(a, b, f.y);
}

fn courses(p: vec3f, n: vec3f) -> vec2f {
    if (abs(n.z) > 0.995) { return p.xy; }
    let along = normalize(vec3f(-n.y, n.x, 0));
    return vec2f(dot(p, along), dot(p, cross(n, along)));
}

/// Width and height of a roof tile. It has two rolls, so that these run on from row to row while the joints alternate.
const ROOF_TILE: vec2f = vec2f(0.42, 0.34);

/// Brightness around zero and slope of a roof tile, at a place counted in tiles. `w` is the size of a pixel in tiles.
fn roofTile(q: vec2f, w: vec2f) -> vec3f {
    let clear = vec2f(1) - smoothstep(vec2f(0.35), vec2f(0.95), w * vec2f(2, 1));
    let turn = q.x * 12.566371;
    let up = fract(q.y);
    // The next row lies on top of each tile and shades it. Its own lower edge stands up and catches the light.
    let under = smoothstep(0.74, 1.0, up) - 0.13;
    let lip = 1.0 - smoothstep(0.03, 0.16, up) - 0.095;
    // Hollows are wider than rolls.
    let tone = clear.x * (0.15 * cos(turn) + 0.05 * cos(2.0 * turn)) + clear.y * (0.16 * lip - 0.5 * under);
    return vec3f(tone, -0.34 * clear.x * (sin(turn) + 0.4 * sin(2.0 * turn)), -0.07 * clear.y);
}

fn pattern(tag: u32, p: vec3f, n: vec3f, pixel: f32) -> f32 {
    var xy = p.xy;
    if (tag <= 4u || tag == 10u || tag == 11u) { xy = courses(p, n); }
    if (tag == 8u || tag == 13u) { xy += p.z * vec2f(0.47, 0.81); }
    let fine = 1.0 - smoothstep(0.035, 0.14, pixel);
    let broad = 1.0 - smoothstep(0.3, 1.8, pixel);
    // Slabs and stones have hard grains. Those of loose ground run into each other.
    var speckle = 0.0;
    if (fine > 0.0) {
        if (tag == 6u || tag == 7u) { speckle = 1.6 * mottling(9.0 * vec2f(xy.x + 0.4 * xy.y, xy.y - 0.4 * xy.x)) * fine; }
        else { speckle = cellNoise(floor(xy * 9.0)) * fine; }
    }
    let fleck = mottling(xy * 0.69) * broad;
    if (tag == 1u) { return 0.91 + fleck * 0.25 + speckle * 0.16; }
    if (tag == 6u) { return 1.0 + fleck * 0.14 + speckle * 0.28; }
    if (tag == 9u) {
        let chips = cellNoise(floor(xy * 37.0)) * (1.0 - smoothstep(0.012, 0.04, pixel));
        return 0.99 + fleck * 0.18 + speckle * 0.22 + chips * 0.46;
    }
    if (tag == 10u) {
        let grain = mottling(xy * vec2f(1.7, 18.0)) * fine;
        let seam = abs(fract(xy.y / 0.19) - 0.5);
        return 1.0 + grain * 0.39 + fleck * 0.25 - fine * 0.25 * smoothstep(0.42, 0.49, seam);
    }
    if (tag == 11u) {
        let lines = abs(fract(xy / vec2f(2.4, 1.2)) - vec2f(0.5));
        let joint = smoothstep(0.487 - 0.2 * pixel, 0.5, max(lines.x, lines.y));
        return 0.97 + fleck * 0.18 + speckle * 0.17 - joint * 0.17 * fine;
    }
    if (tag == 12u) { return 1.0 + fleck * 0.12; }
    if (tag == SOIL) {
        var clods = 0.0;
        if (pixel < 0.25) { clods = mottling(xy * 3.7) * (1.0 - smoothstep(0.07, 0.25, pixel)); }
        if (fine > 0.0) { clods += 0.8 * mottling(xy * 9.1) * fine; }
        return 0.95 + fleck * 0.2 + clods * 0.8;
    }
    if (tag == 7u || tag == 8u || tag == 13u) {
        var leaves = 0.0;
        if (pixel < 0.42) { leaves = mottling(xy * 3.8) * (1.0 - smoothstep(0.10, 0.42, pixel)); }
        if (tag == 8u || tag == 13u) {
            let clump = smoothstep(-0.15, 0.18, fleck + leaves * 0.75) - 0.5;
            return 0.9 + clump * 0.54 + leaves * 0.64 + speckle * 0.56;
        }
        return 0.96 + fleck * 0.36 + leaves * 0.43 + speckle * 0.37;
    }

    var size = vec2f(0.5, 0.5);
    if (tag == 2u) { size = vec2f(0.29, 0.095); }
    if (tag == 3u) { size = ROOF_TILE; }
    if (tag == 4u) { size = vec2f(0.62, 2.4); }
    var q = xy / size;
    if (tag == 2u || tag == 3u) { q.x += 0.5 * (floor(q.y) % 2.0); }
    let edge = (vec2f(0.5) - abs(fract(q) - vec2f(0.5))) * size;
    let dist = min(edge.x, edge.y);
    let fade = 1.0 - smoothstep(0.32 * size.y, 0.95 * size.y, pixel);
    let width = max(pixel, 0.002);
    let joint = 1.0 - smoothstep(0.005 - width, 0.005 + width, dist);
    var relief = cellNoise(floor(q)) * 0.18 - joint * 0.42;
    if (tag == 2u) { relief += joint * 0.74; }
    if (tag == 3u) { relief += roofTile(q, vec2f(pixel) / size).x + 0.3 * mottling(xy * 0.31); }
    if (tag == 4u) {
        let seam = 1.0 - smoothstep(0.01, 0.02 + width, edge.x);
        relief += seam * 0.62 * (1.0 - smoothstep(0.15, 0.5, pixel));
    }
    return 0.95 + 0.17 * fleck + 0.14 * speckle + relief * fade;
}

/// How much of the patches a variant takes, from tag 32 on. What is mown, sown or laid is more even than what grows.
const PATCHED = array<f32, 18>(1.8, 0.6, 0.8, 1.1, 0.9, 1, 1, 0.8, 0.9, 1, 0, 0, 0, 0, 0, 0, 0, 0);

/// Patches from a few metres to a hundred metres across, the same with and without baked detail.
/// Grass and gravel turn dry or lush, earth moist or pale, and asphalt wears. Adds to the roughness in W.
fn groundPatches(finish: u32, p: vec2f, pixel: f32) -> vec4f {
    let tag = family(finish);
    let wide = variation(WIDE, p / WIDE_TILE, pixel / WIDE_TILE);
    // The same picture again, turned and three times as large, so that no repeat shows from the air.
    let far = variation(WIDE, mat2x2f(0.8, 0.6, -0.6, 0.8) * p * (0.31 / WIDE_TILE), pixel * (0.31 / WIDE_TILE)).r;
    let near = wide.g;
    let patches = 1.7 * (0.8 * wide.r + 0.6 * far) + 0.45 * near;
    let dry = smoothstep(-0.42, 0.42, patches);
    var tint = mix(vec3f(0.74), vec3f(1.22), dry);
    var rough = 0.0;
    if (tag == 7u) {
        // Tufts of straw stand in the lush grass, and green ones in the dry.
        let tufts = variation(CLOSE, p / CLOSE_TILE, pixel / CLOSE_TILE).r;
        let straw = smoothstep(-0.42, 0.42, patches + 0.45 * tufts);
        tint = mix(vec3f(0.62, 0.77, 0.60), vec3f(1.44, 1.22, 1.08), straw);
        rough = 0.12 * straw - 0.1;
    } else if (tag == SOIL) {
        // Humus and moisture darken the hollows, and the sun bleaches what lies high.
        tint = mix(vec3f(0.60, 0.61, 0.66), vec3f(1.36, 1.30, 1.22), smoothstep(-0.36, 0.36, patches + 0.35 * near));
        rough = 0.16 * dry - 0.14;
    } else if (tag == 9u) {
        // Tar bleaches unevenly. Seams and cracks run through the older parts.
        tint = mix(vec3f(0.80, 0.81, 0.83), vec3f(1.17, 1.16, 1.13), dry) * (1.0 - 0.16 * smoothstep(0.15, 0.22, near));
        rough = 0.08 - 0.16 * dry;
        if (pixel < 0.12) {
            // Metres to the two nets of cracks, which the texture holds up to a quarter of a metre.
            let nets = 0.5 * abs(variation(CLOSE, p / CLOSE_TILE, pixel / CLOSE_TILE).gb);
            let away = min(nets.x, nets.y + 0.05 * (1.0 - dry));
            let width = 0.014 + 0.7 * pixel;
            let seam = (1.0 - smoothstep(0.3 * width, width, away)) * min(1.0, 0.02 / width) * (1.0 - smoothstep(0.04, 0.12, pixel));
            tint *= 1.0 - 0.6 * seam;
            rough -= 0.2 * seam;
        }
    }
    var share = view.look.y;
    if (finish > VARIANTS) { share *= PATCHED[min(finish - VARIANTS - 1u, 17u)]; }
    return mix(vec4f(1, 1, 1, 0), vec4f(tint, rough), min(share, 1.0));
}

/// Height through the bent layers of a cliff, in layers.
fn strata(p: vec3f) -> f32 {
    let bent = p.z + 4.2 * mottling(p.xy * 0.11) + 1.5 * mottling(p.xy * 0.43 + p.z * 0.31);
    return 0.62 * bent + 0.9 * mottling(vec2f(bent * 0.55, 2.0));
}

fn cracks(p: vec3f) -> f32 {
    let along = vec2f(p.x * 0.82 + p.y * 0.57, p.y * 0.82 - p.x * 0.57);
    return abs(mottling(along * 0.95 + vec2f(0.16, 0.23) * p.z));
}

fn rockColor(p: vec3f, n: vec3f, pixel: f32, color: vec3f) -> vec3f {
    let depth = strata(p);
    let near = 1.0 - smoothstep(0.08, 0.5, pixel);
    let tone = cellNoise(vec2f(floor(depth), 3));
    let thin = cellNoise(vec2f(floor(depth * 4.3), 11)) * near;
    let broken = smoothstep(-0.12, 0.22, mottling(p.xy * 0.52 + vec2f(9, 4) + p.z * 0.35));
    let seam = near * broken * (1.0 - smoothstep(0.0, 0.3, fract(depth)));
    let crack = near * (1.0 - smoothstep(0.0, 0.045, cracks(p))) * (1.0 - broken);
    let stain = mottling(p.xy * 0.8 + p.z * 0.4);
    let speckle = cellNoise(floor((p.xy + p.z * vec2f(0.47, 0.81)) * 7.0)) * (1.0 - smoothstep(0.05, 0.18, pixel));
    let value = 1.0 + 0.22 * tone + 0.17 * thin + 0.42 * stain + 0.24 * speckle - 0.34 * seam - 0.3 * crack;
    let hue = mix(vec3f(0.95, 0.99, 1.04), vec3f(1.07, 1.0, 0.91), tone + stain + 0.5);
    let lichen = smoothstep(0.02, 0.26, mottling(p.xy * 0.62 + 5.0)) * smoothstep(0.5, 0.85, n.z);
    return mix(color * hue * max(value, 0.2), vec3f(0.21, 0.24, 0.08), 0.42 * lichen);
}

fn rockNormal(p: vec3f, n: vec3f, pixel: f32) -> vec3f {
    let fade = view.effects.z * (1.0 - smoothstep(0.06, 0.4, pixel));
    if (fade == 0.0) { return n; }
    let layer = fract(strata(p));
    let ledge = smoothstep(0.62, 0.98, layer) - (1.0 - smoothstep(0.02, 0.3, layer));
    let chip = floor(vec2f(p.x + 0.4 * p.z, p.y - 0.3 * p.z) * 1.7);
    let turn = vec3f(cellNoise(chip), cellNoise(chip + vec2f(13, 61)), 0) * 0.55;
    return normalize(n + fade * (vec3f(0, 0, 0.62 * ledge) + turn));
}

const SWELL = array<vec4f, 6>(
    // Wave vector in radians per metre, whole turns in four seconds, steepness.
    vec4f(0.47, 0.17, 1, 0.55), vec4f(0.52, 0.90, -1, 0.6), vec4f(-1.13, 1.5, 1, 0.6),
    vec4f(2.75, -0.9, -2, 0.62), vec4f(1.3, 4.4, 2, 0.6), vec4f(-6.1, 4.2, 3, 0.55));

/// Slope of the sea in XY and its relative height in Z.
fn seaWaves(p: vec2f, pixel: f32) -> vec3f {
    let phase = view.weather.drift.z * 1.57079633;
    let bent = p + 5.0 * vec2f(mottling(p * 0.09), mottling(p.yx * 0.11 + 7.0));
    var sum = vec3f(0);
    for (var i = 0u; i < 6u; i++) {
        let wave = SWELL[i];
        let k = length(wave.xy);
        let visible = wave.w * (1.0 - smoothstep(0.6, 2.2, pixel * k));
        let turn = dot(bent, wave.xy) + wave.z * phase;
        sum += visible * vec3f(wave.xy / k * cos(turn), 0.3 * sin(turn));
    }
    let gust = 1.0 + 1.3 * mottling(p * 0.045 + 3.0);
    let wind = view.weather.drift.w;
    let steep = mix(0.004 + 0.075 * wind * wind, 0.045 + 0.085 * wind, view.look.w);
    return sum * vec3f(vec2f(steep * gust), 1);
}

fn seaColor(p: vec2f, pixel: f32, color: vec3f, height: f32) -> vec3f {
    let phase = view.weather.drift.z * 1.57079633;
    let sway = 0.3 * vec2f(cos(phase), sin(phase));
    let light = abs(mottling(p * 0.85 + sway) + mottling(p.yx * 1.25 - sway));
    let net = (1.0 - smoothstep(0.0, 0.13, light)) * (1.0 - smoothstep(0.1, 0.45, pixel));
    let shallow = smoothstep(0.2, 0.62, color.g);
    let lit = color * (1.0 + 0.32 * net * shallow + 0.3 * mottling(p * 0.06));
    let torn = height + 1.5 * mottling(p * vec2f(0.7, 1.6)) + 0.5 * cellNoise(floor(p * 5.0)) * (1.0 - smoothstep(0.05, 0.2, pixel));
    let foam = smoothstep(0.62, 0.95, torn) * smoothstep(0.4, 1.0, view.weather.drift.w);
    return mix(lit, vec3f(0.82, 0.88, 0.9), mix(0.14, 0.8, view.look.w) * foam);
}

fn detailedNormal(tag: u32, p: vec3f, n: vec3f, pixel: f32) -> vec3f {
    if (tag == 14u) { return rockNormal(p, n, pixel); }
    if (tag == SOIL && pixel < 0.16) {
        let turn = vec2f(mottling(p.xy * 5.3), mottling(p.yx * 5.3 + 31.0)) * (1.0 - smoothstep(0.04, 0.16, pixel));
        return normalize(n - view.effects.z * 1.1 * vec3f(turn, 0));
    }
    if (view.effects.z == 0.0 || pixel >= 0.18 || tag == 0u || tag >= 12u) { return n; }
    let fade = view.effects.z * (1.0 - smoothstep(0.035, 0.18, pixel));
    var u = vec3f(1,0,0);
    if (abs(n.z) <= 0.995 && (tag <= 4u || tag >= 10u)) {
        u = normalize(vec3f(-n.y, n.x, 0));
    }
    let v = cross(n, u);
    var xy = p.xy;
    if (tag <= 4u || tag >= 10u) { xy = courses(p, n); }
    var slope = vec2f(0);
    if ((tag >= 2u && tag <= 5u) || tag >= 10u) {
        var pitch = vec2f(0.5);
        if (tag == 2u) { pitch = vec2f(0.29, 0.095); }
        if (tag == 3u) { pitch = ROOF_TILE; }
        if (tag == 4u) { pitch = vec2f(0.62, 2.4); }
        if (tag == 10u) { pitch = vec2f(2.4, 0.19); }
        if (tag == 11u) { pitch = vec2f(2.4, 1.2); }
        var q = xy / pitch;
        if (tag == 2u || tag == 3u) { q.x += 0.5 * (floor(q.y) % 2.0); }
        let edge = (fract(q + vec2f(0.5)) - vec2f(0.5)) * pitch;
        let extent = max(0.012, pixel);
        slope = 0.22 * sign(edge) * (vec2f(1) - smoothstep(vec2f(0), vec2f(extent), abs(edge)));
        if (tag == 3u) { slope = 0.4 * slope + roofTile(q, vec2f(pixel) / pitch).yz; }
        if (tag == 4u) { slope.x = -slope.x; }
        if (tag == 10u) { slope.x = 0.0; }
    } else if (tag == 1u || tag == 6u || tag == 9u) {
        let cell = floor(xy * 9.0);
        slope = 0.10 * vec2f(cellNoise(cell), cellNoise(cell + vec2f(13, 61)));
        if (tag == 6u) { slope = 0.16 * vec2f(mottling(xy * 9.0), mottling(xy * 9.0 + vec2f(13, 61))); }
    } else { return n; }
    return normalize(n - fade * (slope.x * u + slope.y * v));
}

fn glazing(uv: vec2f, pixel: f32, base: vec3f, arch: bool) -> vec4f {
    let x = abs(uv.x - 0.5);
    let top = select(1.0, 0.69 + 0.31 * sqrt(max(0.0, 1.0 - 4.0 * x * x)), arch);
    let edge = min(0.5 - x, min(uv.y, top - uv.y));
    let bar = min(select(x, 1.0, arch), abs(uv.y - 0.68));
    let w = clamp(pixel * 0.5, 0.002, 0.15);
    let opening = smoothstep(0.045 - w, 0.045 + w, edge);
    let clear = opening * smoothstep(0.015 - w, 0.015 + w, bar);
    let sill = 1.0 - smoothstep(0.025 - w, 0.045 + w, uv.y);
    let frame = vec3f(0.49, 0.43, 0.34) * (mix(0.77, 0.46, opening) + 0.48 * sill);
    let depth = smoothstep(0.04, 0.13, edge) * (0.60 + 0.72 * uv.y);
    let reflection = smoothstep(0.03, 0.43, uv.x - 0.32 * uv.y);
    let pane = base * (0.42 + depth) + vec3f(0.019, 0.023, 0.031) * uv.y * reflection;
    let detail = 1.0 - smoothstep(0.17, 0.46, pixel);
    return mix(vec4f(base, 0.69), vec4f(mix(frame, pane, clear), clear), detail);
}

/// The colour of thick air. Fog scatters sunlight mostly onwards, so it glows around the sun.
fn legacyAirColor(ray: vec3f) -> vec3f {
    if (view.volume.w == 0.0) { return view.weather.fog.rgb; }
    let toward = max(0.0, dot(ray, view.sun.xyz));
    return view.weather.fog.rgb + view.volume.w * view.direct.rgb * (0.1 * pow(toward, 4.0) + 0.2 * pow(toward, 32.0));
}

/// How much of the sky shows through the air above a height. Haze reaches 250 metres
/// up. With a fog layer all rays near the horizon end in it, as a distant shore does.
fn skyVisibility(ray: vec3f, height: f32) -> f32 {
    let fog = view.weather.fog.w;
    if (fog == 0.0) { return 1.0; }
    let layer = view.weather.layer;
    if (layer.y == 0.0) { return exp(-fog * 250.0); }
    if (ray.z <= 0.0) { return 0.0; }
    let over = height - layer.x;
    let depth = 250.0 * layer.w + (1.0 - layer.w) * min(250.0, exp(-max(0.0, over) * layer.y) / layer.y + max(0.0, -over));
    return exp(-fog * depth / ray.z);
}

// Alpha follows just the painted disc through the same mixing as its RGB.
fn plainSky(ray: vec3f, clear: f32) -> vec4f {
    let high = smoothstep(0.0, 0.95, ray.z);
    let color = view.weather.fog.rgb * mix(vec3f(1.13, 1.06, 1.0), vec3f(0.32, 0.52, 0.85), high);
    let cosine = clamp(dot(ray, view.sun.xyz), 0.0, 1.0);
    let haze = exp(-90.0 * (1.0 - cosine));
    let disc = smoothstep(0.99992, 0.99999, cosine);
    let radiance = color + view.direct.rgb * (0.32 * haze + 4.0 * disc);
    let source = 4.0 * disc * clear * dot(view.direct.rgb, vec3f(0.2126,0.7152,0.0722));
    return vec4f(mix(legacyAirColor(ray), radiance, clear), source);
}

const CLOUD_BASE = 900.0;
const CLOUD_RANGE = 64000.0;

/// Legacy decks share one world-space slab. Sort intersections for descending
/// rays and bound the path of a viewer looking horizontally through the bank.
fn legacySlab(z: f32, dz: f32, depth: f32) -> vec2f {
    if (abs(dz) < 0.000001) {
        return vec2f(0, select(0.0, CLOUD_RANGE, z >= CLOUD_BASE && z <= CLOUD_BASE + depth));
    }
    let a = (CLOUD_BASE - z) / dz;
    let b = (CLOUD_BASE + depth - z) / dz;
    return clamp(vec2f(min(a, b), max(a, b)), vec2f(0), vec2f(CLOUD_RANGE));
}

/// The shapes that clouds are cut from. Small billows lean with height, which breaks up the walls.
/// Below `enough` the sum may be too high, but never reaches it. That leaves out the small shapes of clear air.
fn billowsOver(at: vec2f, up: f32, octaves: i32, enough: f32) -> f32 {
    let drift = view.extra.x;
    var p = at / 760.0 + vec2f(drift, 0.3 * drift);
    var sum = 0.0;
    var gain = 0.62;
    let end = gain * pow(0.52, f32(octaves));
    for (var i = 0; i < octaves; i++) {
        sum += gain * mottling(p + vec2f(0.9, -0.7) * up * f32(i));
        p = vec2f(p.x * 1.64 - p.y * 1.27, p.x * 1.27 + p.y * 1.64) + vec2f(17.3, -9.1);
        gain *= 0.52;
        // Each octave adds at most half of its gain. The margin covers rounding.
        let most = sum + (gain - end) / 0.96;
        if (most < enough - 0.001) { return most; }
    }
    return sum;
}

fn billows(at: vec2f, up: f32, octaves: i32) -> f32 { return billowsOver(at, up, octaves, -100.0); }

/// Cover in X, and in Y how deep the cloud is behind its lower side.
fn cloudAt(at: vec2f, octaves: i32) -> vec2f {
    let sum = billows(at, 0.0, octaves);
    let edge = 0.36 - 0.92 * view.extra.y;
    return vec2f(smoothstep(edge, edge + 0.24, sum), smoothstep(edge, max(edge + 0.5, 0.55), sum));
}

/// How far a place inside the cloud layer lies within a cloud. Clouds narrow
/// towards their tops, so the base is the widest part and small ones stay low.
/// Outside the clouds only the sign is exact.
fn legacyBody(at: vec2f, up: f32, octaves: i32) -> f32 {
    let edge = 0.42 - 0.92 * view.extra.y;
    let narrow = up * (0.42 + 0.16 * up);
    return billowsOver(at, up, octaves, edge + narrow) - edge - narrow;
}

/// Colour of heaped clouds along a ray, with their cover in A. Fewer steps are enough for reflections.
/// `start` places the samples within their steps, from 0 to 1.
fn heapedClouds(ray: vec3f, steps: i32, start: f32) -> vec4f {
    let l = view.sun.xyz;
    let toward = max(0.0, dot(ray, l));
    let air = view.weather.fog.rgb;
    let depth = max(0.01, 620.0 * view.air.x);
    let path = legacySlab(view.eye.z, ray.z, depth);
    if (path.y <= path.x) { return vec4f(0); }
    var light = vec3f(0);
    var open = 1.0;
    for (var i = 0; i < steps; i++) {
        let d = mix(path.x, path.y, (f32(i) + start) / f32(steps));
        let up = clamp((view.eye.z + ray.z * d - CLOUD_BASE) / depth, 0.0, 1.0);
        let place = view.eye.xy + ray.xy * d;
        let inside = legacyBody(place, up, 5);
        if (inside <= 0.0) { continue; }
        // One look towards the sun tells the bright side from the dark one.
        let ahead = legacyBody(place + l.xy * 170.0, up + 0.27 * max(l.z, 0.12), 3);
        let shade = exp(-4.5 * max(0.0, ahead)) * (0.45 + 0.55 * up);
        let cover = 1.0 - exp(-inside * 9.0);
        let edge = 0.5 * pow(toward, 12.0) * exp(-inside * 7.0);
        let color = air * mix(0.52, 0.8, smoothstep(0.0, 0.8, up)) + view.direct.xyz * (0.42 * shade + edge);
        light += open * cover * color;
        open *= 1.0 - cover;
        if (open < 0.02) { break; }
    }
    return vec4f(light / max(1.0 - open, 0.0001), 1.0 - open);
}

// A shadow on the ground is too soft to show the small shapes.
fn cloudCover(at: vec2f) -> f32 { return cloudAt(at, 2).x; }

fn cloudShade(p: vec3f) -> f32 {
    if (view.grade.w > 0.0) { return projectedSun(p); }
    return legacyShade(p);
}

fn legacyShade(p: vec3f) -> f32 {
    if (view.extra.y == 0.0) { return 1.0; }
    let l = view.sun.xyz;
    let depth = max(view.shelter.w, 0.01);
    let left = clamp((CLOUD_BASE + depth - p.z) / depth, 0.0, 1.0);
    if (l.z <= 0.0 || left == 0.0) { return 1.0; }
    let d = min(max(CLOUD_BASE - p.z, 0.0) / l.z, CLOUD_RANGE);
    return 1.0 - 0.72 * left * cloudCover(p.xy + l.xy * d);
}

/// Colour of a thin layer of clouds along a ray, with its cover in A.
fn flatClouds(ray: vec3f) -> vec4f {
    if (abs(ray.z) < 0.000001) { return vec4f(0); }
    let d = (CLOUD_BASE - view.eye.z) / ray.z;
    if (d < 0.0 || d > CLOUD_RANGE) { return vec4f(0); }
    let place = view.eye.xy + ray.xy * d;
    let cloudy = cloudAt(place, 5);
    let cover = cloudy.x;
    let thick = max(cloudy.y, cloudAt(place + view.sun.xy * 130.0, 3).y);
    let toward = max(0.0, dot(ray, view.sun.xyz));
    let lit = view.direct.xyz * (0.13 + 0.12 * exp(-2.2 * thick) + 0.35 * pow(toward, 24.0) * (1.0 - cover));
    let cloud = view.weather.fog.rgb * mix(1.0, 0.46, thick * cover) + lit;
    return vec4f(cloud, cover);
}

/// Clouds as a thin layer, as heaps, or in between while the depth grows from zero.
/// Only one copy of each march is needed, including on the reflection path.
fn cloudsAlong(ray: vec3f, steps: i32, start: f32) -> vec4f {
    let heaped = smoothstep(0.0, 0.2, view.air.x);
    var flat = vec4f(0);
    if (heaped < 1.0) {
        flat = flatClouds(ray);
        if (heaped == 0.0) { return flat; }
    }
    return mix(flat, heapedClouds(ray, steps, start), heaped);
}

fn skyLight(ray: vec3f, height: f32, steps: i32, start: f32) -> vec4f {
    let visible = skyVisibility(ray, height);
    var clear = plainSky(ray, visible);
    if (view.extra.y == 0.0 || (ray.z <= 0.0 && view.eye.z < CLOUD_BASE)) { return clear; }
    // Away from the horizon a clear sky stays blue, also when the sun is low.
    let bright = dot(view.weather.fog.rgb, vec3f(0.21, 0.72, 0.07));
    let open = (1.0 - view.extra.y * view.extra.y) * visible;
    clear = mix(clear, vec4f(bright * vec3f(0.27, 0.48, 0.86), 0), 0.8 * open * smoothstep(0.0, 0.42, ray.z));
    let near = select(smoothstep(0.01, 0.2, ray.z), 1.0, view.eye.z >= CLOUD_BASE);
    var sky = clear;
    if (view.direct.w > 0.3) {
        let grid = ray.xy / (0.35 + abs(ray.z)) * 130.0;
        let star = cellNoise(floor(grid)) + 0.5;
        let spark = 1.0 - smoothstep(0.03, 0.22, length(fract(grid) - vec2f(0.5)));
        sky += vec4f(0.7, 0.78, 0.95, 0) * spark * smoothstep(0.985, 1.0, star) * (view.direct.w - 0.3) * near;
    }
    // Thick air hides the clouds, so there is nothing to look for.
    if (steps == 0 || (view.air.x > 0.0 && near * visible < 0.004)) { return sky; }
    let cloud = cloudsAlong(ray, steps, start);
    return mix(sky, vec4f(mix(legacyAirColor(ray), cloud.rgb, visible), 0), cloud.a * near * 0.96);
}

fn waterNormal(p: vec3f, n: vec3f, pixel: f32) -> vec3f {
    let phase = view.weather.drift.z * 1.57079633;
    let swell = cos(dot(p.xy, vec2f(2.4, 1.5)) + phase);
    let ripple = cos(dot(p.xy, vec2f(-3.3, 10.1)) - 3.0 * phase)
        * (1.0 - smoothstep(0.08, 0.32, pixel));
    let slope = vec2f(0.84, 0.54) * swell + vec2f(-0.31, 0.95) * ripple;
    let tilt = (0.035 + 0.065 * view.weather.drift.w) * (1.0 - smoothstep(0.3, 1.2, pixel));
    return normalize(n + vec3f(slope * tilt * view.effects.w, 0));
}

fn seasonal(tag: u32, p: vec3f, color: vec3f) -> vec3f {
    let growth = view.weather.seasons;
    if (all(growth == vec4f(0))) { return color; }
    if (tag == 13u) {
        return color * mix(vec3f(1), vec3f(0.76, 0.83, 1.13), growth.w);
    }
    let grass = tag == 7u;
    let gold = 0.5 + cellNoise(floor(p.xy / 4.5));
    let autumn = mix(vec3f(2.24, 0.44, 0.20), vec3f(3.2, 1.02, 0.27), gold);
    var tint = mix(vec3f(1), vec3f(1.34, 1.3, 0.88), growth.x);
    tint *= mix(vec3f(1), vec3f(0.85, 0.94, 0.93), growth.y);
    tint = mix(tint, select(autumn, vec3f(1.29, 0.93, 0.68), grass), growth.z);
    let winter = select(vec3f(0.87, 0.47, 0.36), vec3f(1.04, 0.84, 0.71), grass);
    return min(vec3f(1), color * mix(tint, winter, growth.w));
}

fn cameraAir(p: vec3f, ray: vec3f) -> vec4f {
    // The full-size resolve owns the entire camera leg on the volume path.
    if (view.grade.w >= 3.0 || (view.grade.w >= 2.0 && view.extra.w == 0.0)) { return vec4f(0,0,0,1); }
    if (view.grade.w > 0.0) { return fastAir(airOrigin(p), p, false, ray); }
    return vec4f(legacyAirColor(ray), legacyVisibility(p));
}

fn legacyVisibility(p: vec3f) -> f32 {
    let fog = view.weather.fog.w;
    if (fog == 0.0) { return 1.0; }
    var start = view.eye.xyz;
    if (view.extra.w > 0.0) {
        // The water surface adds the air in front of it, so a reflection starts there.
        start += (p - start) * clamp((view.volume.y - start.z) / max(p.z - start.z, 0.0001), 0.0, 1.0);
    }
    let layer = view.weather.layer;
    var density = 1.0;
    if (layer.y > 0.0) {
        let low = min(p.z, start.z);
        let high = max(p.z, start.z);
        let a = max(0.0, low - layer.x) * layer.y;
        let b = max(0.0, high - layer.x) * layer.y;
        let above = clamp((high - layer.x) / max(0.0001, high - low), 0.0, 1.0);
        var falloff = exp(-a);
        if (b - a > 0.001) { falloff = (falloff - exp(-b)) / (b - a); }
        density = mix(1.0, falloff, (1.0 - layer.w) * above);
    }
    return exp(-fog * density * distance(start, p));
}

// One GGX slope per subpixel, rotated across pixels and stratified by the
// seeded base-17 capture sequence. Width is the film slope scale.
fn photoReflection(pixel: vec2f, p: vec3f, eye: vec3f, n: vec3f, width: f32, water: bool) -> vec3f {
    let turn = view.spotShadow.w;
    let u = fract(turn + grain(floor(pixel)));
    let angle = 6.2831853 * fract(7.0 * turn + grain(floor(pixel.yx) + vec2f(19,31)));
    let slope = width * sqrt(u / max(1e-6,1.0-u)) * vec2f(cos(angle),sin(angle));
    let ray = reflect(-eye, normalize(n + vec3f(slope,0)));
    let layer = select(1,0,water);
    let at = pixel * view.weather.drift.xy * 0.5;
    let size = vec2i(textureDimensions(mirrored));
    let center = min(vec2i(at * vec2f(size)),size-1);
    let km = textureLoad(mirrored,center,layer,0).a;
    // Project the sampled hit through the same shifted lens, reflecting
    // the endpoint instead of the camera. Sky is at optical infinity.
    let level = select(view.ground.w,view.volume.y,water);
    let hit = p + ray * select(1000.0 * km,120000.0,km < 0.0);
    let clip = view.vp * vec4f(hit.xy,2.0*level-hit.z,1);
    var trust = 0.0;
    var sample = vec3f(0);
    if (km != 0.0 && ray.z > 0.0 && clip.w > 0.0) {
        let tap = mapPlace(clip.xy/clip.w);
        let edge = 2.0 * max(abs(tap.x-0.5),abs(tap.y-0.5));
        trust = (1.0-smoothstep(0.9,1.0,edge)) * (1.0-smoothstep(0.08,0.18,distance(at,tap)));
        if (!water) { trust *= 1.0-smoothstep(1.5,4.0,abs(p.z-level)); }
        if (trust > 0.0) {
            let texel = vec2i(tap * vec2f(size));
            if (textureLoad(mirrored,texel,layer,0).a == 0.0) { trust = 0.0; }
            sample = textureSampleLevel(mirrored,smoothly,tap,layer,0.0).rgb;
        }
    }
    if (trust >= 1.0) { return sample; }
    return mix(skyEnvironment(ray,log2(1.0+64.0*width)),sample,trust);
}

/// The scene above the water, shifted by the slope of each wave and blurred by small ones.
fn mirrorLight(pixel: vec2f, p: vec3f, n: vec3f) -> vec3f {
    let at = pixel * view.weather.drift.xy * 0.5;
    let side = normalize(vec3f(view.vp[0].x, view.vp[1].x, view.vp[2].x)).xy;
    let ahead = normalize(p.xy - view.eye.xy);
    let focal = view.eye.w * view.weather.drift.xy;
    let shift = vec2f(dot(n.xy, side) * 0.5, abs(dot(n.xy, ahead)) + 0.4 * dot(n.xy, ahead)) * focal;
    let rough = (0.0015 + 0.02 * view.weather.drift.w * view.weather.drift.w + 0.006 * view.weather.surface.z) * focal.y;
    var sum = vec3f(0);
    for (var i = -2; i <= 2; i++) {
        let tap = at + vec2f(shift.x, shift.y + f32(i) * rough);
        sum += textureSampleLevel(mirrored, smoothly, clamp(tap, vec2f(0.002), vec2f(0.998)), 0, 0.0).rgb;
    }
    return sum * 0.2;
}

/// Place on the shelter map and depth of a point that lies a little higher.
fn shelterPlace(p: vec3f, lift: f32) -> vec3f {
    let clip = view.shelterVP * vec4f(p + vec3f(0, 0, lift), 1);
    return vec3f(mapPlace(clip.xy), clip.z);
}

/// How much of the sky over a surface is hidden by a deck or a roof, from 0 to 1.
/// Most of a small area must be covered, so wires, poles and kerbs do not count.
fn covered(p: vec3f) -> f32 {
    let at = shelterPlace(p, 1.2);
    let edge = 2.0 * max(abs(at.x - 0.5), abs(at.y - 0.5));
    if (edge >= 1.0) { return 0.0; }
    let r = view.shelter.x;
    var open = textureSampleCompareLevel(shelterMap, comparison, at.xy, at.z);
    for (var i = 0; i < 4; i++) {
        let corner = vec2f(f32(i & 1), f32(i >> 1u)) * 2.0 - vec2f(1);
        open += textureSampleCompareLevel(shelterMap, comparison, at.xy + r * corner, at.z);
    }
    return smoothstep(0.45, 0.95, 1.0 - 0.2 * open) * (1.0 - smoothstep(0.88, 1.0, edge));
}

/// Whether a drop or a flake has already met something above it.
fn caught(p: vec3f) -> bool {
    if (view.shelter.x == 0.0) { return false; }
    let at = shelterPlace(p, 0.1);
    if (any(at.xy < vec2f(0)) || any(at.xy >= vec2f(1))) { return false; }
    return textureLoad(shelterMap, vec2i(at.xy * vec2f(textureDimensions(shelterMap))), 0) < at.z;
}

/// Hollows in level ground that hold water or ice. More of them fill up as the amount grows to one.
fn pool(p: vec2f, amount: f32, high: f32) -> f32 {
    if (amount == 0.0) { return 0.0; }
    let hollow = mottling(p * 0.23) + 0.5 * mottling(p * 0.71 + 5.0) + 0.16 * mottling(p * 2.9 - 3.0) - high;
    let edge = 0.46 - 0.72 * amount;
    return smoothstep(edge, edge + 0.09, hollow);
}

/// Slope of the rings that raindrops leave on standing water.
fn dropRings(p: vec2f, pixel: f32) -> vec2f {
    let rain = view.weather.surface.z;
    let near = 1.0 - smoothstep(0.05, 0.22, pixel);
    if (rain == 0.0 || near == 0.0) { return vec2f(0); }
    var slope = vec2f(0);
    for (var i = 0u; i < 3u; i++) {
        // One ring at a time grows within each cell. Three grids overlap.
        let size = 0.38 + 0.11 * f32(i);
        let q = p / size + vec2f(0.37, 0.61) * f32(i);
        let cell = bitcast<vec2u>(vec2i(floor(q)));
        let seed = (cell.x * 0x8da6b343u) ^ (cell.y * 0xd8163841u) ^ (i * 0x9e3779b9u);
        let t = view.extra.z * (1.5 - 0.2 * f32(i)) + jitter(seed);
        let own = seed ^ (bitcast<u32>(i32(floor(t))) * 0xcb1ab31fu);
        if (jitter(own) > 0.15 + 0.85 * rain) { continue; }
        let age = fract(t);
        let reach = 0.3 * age;
        let center = vec2f(0.32) + 0.36 * vec2f(jitter(own ^ 0xe6a04c23u), jitter(own ^ 0x98b361c1u));
        let away = fract(q) - center;
        let r = length(away);
        let wave = (r - reach) * size / max(0.018, 0.6 * pixel);
        slope += away / max(r, 0.001) * wave * exp(-wave * wave) * (1.0 - age) * (1.0 - age);
    }
    return 0.34 * near * slope;
}

/// The scene in wet ground. A mirrored picture holds for one level, so a ray that leaves
/// ground a little higher, lower or tilted looks up a place some way along it.
/// A holds how far the picture can be trusted.
fn wetLight(pixel: vec2f, p: vec3f, ray: vec3f, rough: f32) -> vec4f {
    if (view.ground.z == 0.0) { return vec4f(0); }
    let clip = view.groundVP * vec4f(p + 12.0 * ray, 1);
    if (clip.w <= 0.0) { return vec4f(0); }
    let at = mapPlace(clip.xy / clip.w);
    let edge = 2.0 * max(abs(at.x - 0.5), abs(at.y - 0.5));
    let trust = (1.0 - smoothstep(0.9, 1.0, edge)) * (1.0 - smoothstep(1.5, 4.0, abs(p.z - view.ground.w)));
    if (trust == 0.0) { return vec4f(0); }
    // A rough film draws reflections out towards the eye.
    let spread = view.eye.w * view.weather.drift.y * 0.5 * rough;
    let start = fract(52.982919 * fract(dot(floor(pixel), vec2f(0.06711056, 0.00583715)))) - 0.5;
    var sum = vec3f(0);
    for (var i = 0; i < 8; i++) {
        let tap = at + vec2f(0, (f32(i) - 3.5 + start) * 0.25 * spread);
        sum += textureSampleLevel(mirrored, smoothly, clamp(tap, vec2f(0.002), vec2f(0.998)), 1, 0.0).rgb;
    }
    return vec4f(sum * 0.125, trust);
}

struct Shaded {
    direct: vec3f,
    fill: vec3f,
    localLights: vec3f,
    glow: vec3f,
    albedo: vec3f,
    transmission: f32,
    air: vec3f,
}

// A point on a sightline has zero offset in homogeneous pixel coordinates.
// Clip each segment to the part behind this surface and below its elevation,
// then take the closest offset. One transition covers all the joins.
fn pathCut(s: Surface, solid: bool) {
    let info = view.pathInfo;
    let p = s.clip.xy;
    if (s.p.z <= info.z || s.clip.w * info.w <= 1.0 ||
        any(p < view.pathBounds.xy) || any(p > view.pathBounds.zw)) { return; }
    let depth = 1.0 / s.clip.w;
    var a = view.pathPoints[0];
    var offset = a.xy - p * a.z;
    // Let foliage frame the sightline without shaving the sides off crowns.
    let width = select(min(info.y, view.cutaway.w * view.eye.w), info.y, solid);
    let edge = 1.18 * 1.18 * width * width;
    var best = edge;
    for (var i = 1u; i <= u32(info.x); i++) {
        let b = view.pathPoints[i];
        let end = b.xy - p * b.z;
        let startSide = vec2f(a.z - depth, s.p.z - a.w);
        let endSide = vec2f(b.z - depth, s.p.z - b.w);
        if (all(max(startSide, endSide) > vec2f(0))) {
            let hit = startSide / select(startSide - endSide, vec2f(1), startSide == endSide);
            let lo = select(vec2f(0), hit, startSide <= vec2f(0));
            let hi = select(vec2f(1), hit, endSide <= vec2f(0));
            let lower = max(lo.x, lo.y);
            let upper = min(hi.x, hi.y);
            if (lower <= upper) {
                let d = end - offset;
                let t = clamp(-dot(offset, d) / max(dot(d, d), 1e-8), lower, upper);
                // Leave more room through the nearest storeys. The clear core
                // stays within the world radius even at the edge of the view.
                let scale = select(1.0, clamp(0.75 * mix(a.z, b.z, t) * s.clip.w, 1.0, 1.5), solid);
                let delta = (offset + d * t) / scale;
                best = min(best, dot(delta, delta));
            }
        }
        a = b;
        offset = end;
    }
    if (best >= edge) { return; }
    let radius = sqrt(best) / width;
    let dither = fract(52.982 * fract(dot(floor(p), vec2f(0.06711, 0.00584))));
    if (radius < 1.0 || dither >= smoothstep(1.0, 1.18, radius)) { discard; }
}

fn subjectCut(s: Surface) {
    let area = view.cutaway;
    if (area.w > 0.0 && s.p.z > area.z) {
        let axis = view.eye.xyz - area.xyz;
        let delta = s.p - area.xyz;
        let t = dot(delta, axis) / max(dot(axis, axis), 1e-8);
        let radius = length(delta - axis * t) / area.w;
        if (t > 0.0 && t < 1.0 && radius < 1.35) {
            let dither = fract(52.982 * fract(dot(floor(s.clip.xy), vec2f(0.06711, 0.00584))));
            if (radius < 1.0 || dither >= smoothstep(1.0, 1.35, radius)) { discard; }
        }
    }
}

fn cutout(s: Surface) {
    subjectCut(s);
    if (view.pathInfo.x > 0.0) { pathCut(s, false); }
}

fn solidCut(s: Surface) {
    subjectCut(s);
    if (view.pathInfo.x > 0.0 && !all(s.uv == vec2f(-2))) { pathCut(s, !isBark(s)); }
}

fn stripes(t: f32, share: f32) -> f32 { return floor(t) * share + min(fract(t), share); }

/// How much of a pixel lies on panes along one axis. A pane starts at every whole number.
fn paneCover(t: f32, share: f32, width: f32) -> f32 {
    let w = max(width, 0.001);
    return clamp((stripes(t + 0.5 * w, share) - stripes(t - 0.5 * w, share)) / w, 0.0, 1.0);
}

/// The window that a pixel lies on.
struct Opening {
    /// Place from 0 to 1, from the lower left corner, and the size in metres.
    at: vec2f,
    size: vec2f,
    /// Size of a pixel along both sides in metres.
    pixel: vec2f,
    color: vec3f,
    params: vec2f,
    glow: vec3f,
    arch: bool,
    /// Four numbers from 0 to 1 that stay with this window.
    own: vec4f,
    /// How much of the pixel lies on it.
    cover: f32,
}

struct Glazed {
    color: vec3f,
    params: vec2f,
    /// What the glass mirrors, and light from the room.
    sheen: vec3f,
    glow: vec3f,
    /// The share of the sun that the wall around the window lets through.
    sunny: f32,
}

/// How far glass lies behind the face of the wall, in metres.
const RECESS: f32 = 0.13;

/// How much of a pixel a bar covers that reaches `half` metres to each side of its middle.
fn barCover(away: f32, half: f32, pixel: f32) -> f32 {
    let w = max(pixel, 0.004);
    return clamp((half - away) / w + 0.5, 0.0, 1.0) * min(1.0, 2.0 * half / w);
}

/// Metres from the edge of an opening, positive inside. Arched ones end in a flat arc.
fn openingEdge(q: vec2f, size: vec2f, arch: bool) -> vec2f {
    let x = q.x / size.x - 0.5;
    let top = size.y * select(1.0, 0.69 + 0.31 * sqrt(max(0.0, 1.0 - 4.0 * x * x)), arch);
    return vec2f(min(q.x, size.x - q.x), min(q.y, top - q.y));
}

/// A window that lies back in its wall: casing and sill, frame and bars, and a room with curtains or a blind behind glass.
fn glazed(o: Opening, n: vec3f, p: vec3f) -> Glazed {
    let along = vec3f(-n.y, n.x, 0);
    let v = normalize(view.eye.xyz - p);
    let nv = max(dot(v, n), 0.1);
    let pixel = max(o.pixel.x, o.pixel.y);
    let detail = 1.0 - smoothstep(0.12, 0.4, pixel);
    // Wide windows belong to newer buildings, which have dark frames and few curtains.
    let wide = smoothstep(2.1, 2.5, o.size.x);
    let casing = vec2f(0.055, 0.08);
    let inner = max(o.size - vec2f(2.0, 1.0) * casing - vec2f(0, casing.x), vec2f(0.1));
    let m = o.at * o.size - casing;
    let face = openingEdge(m, inner, o.arch);
    let hole = clamp(min(face.x / max(o.pixel.x, 0.004), face.y / max(o.pixel.y, 0.004)) + 0.5, 0.0, 1.0);

    // The same place on the glass, seen past the edges of the wall.
    let q = m - vec2f(dot(v, along), v.z) * (min(RECESS, 0.2 * min(inner.x, inner.y)) / nv);
    let edge = openingEdge(q, inner, o.arch);
    let seen = clamp(min(edge.x / max(o.pixel.x, 0.004), edge.y / max(o.pixel.y, 0.004)) + 0.5, 0.0, 1.0);
    let columns = max(1.0, round(inner.x / mix(0.72, 1.15, wide)));
    let pitch = inner.x / columns;
    let k = clamp(round(q.x / pitch), 1.0, max(1.0, columns - 1.0));
    var bars = max(barCover(edge.x - 0.025, 0.03, o.pixel.x), barCover(edge.y - 0.025, 0.03, o.pixel.y));
    if (columns > 1.0) { bars = max(bars, barCover(abs(q.x - k * pitch), 0.027, o.pixel.x)); }
    if (inner.y > 1.1 && wide < 1.0) { bars = max(bars, (1.0 - wide) * barCover(abs(q.y - 0.68 * inner.y), 0.022, o.pixel.y)); }

    // Lintel and jambs keep light from the glass.
    let hidden = 0.62 * exp2(-max(edge.y + select(9.0, 0.0, q.y > 0.5 * inner.y), 0.0) / 0.1) + 0.34 * exp2(-max(edge.x, 0.0) / 0.07);
    let shade = clamp(1.0 - hidden, 0.2, 1.0);
    let l = view.sun.xyz;
    let facing = dot(n, l);
    var sunny = 1.0;
    if (facing > 0.0) {
        let entry = openingEdge(q + vec2f(dot(l, along), l.z) * (RECESS / max(facing, 0.05)), inner, o.arch);
        sunny = smoothstep(-0.02, 0.02 + pixel, min(entry.x, entry.y));
    }

    // The room: dark, with curtains, a blind or nothing.
    let t = q / inner;
    let kind = o.own.x + 0.25 * wide;
    let cream = mix(vec3f(0.60, 0.54, 0.43), vec3f(0.42, 0.47, 0.50), o.own.y);
    let folds = 0.8 + 0.2 * cos(q.x * 46.0 + 9.0 * o.own.y) * (1.0 - smoothstep(0.02, 0.07, o.pixel.x));
    var cloth = 0.0;
    if (kind < 0.36) { cloth = 0.85 * smoothstep(0.0, 0.05, abs(t.x - 0.5) - 0.12 - 0.24 * o.own.y) * folds; }
    else if (kind < 0.58) { cloth = 0.92 * smoothstep(-0.01, 0.01, t.y - 0.25 - 0.5 * o.own.y); }
    else if (kind < 0.7) { cloth = 0.42 * folds; }
    let room = mix(0.32 * o.color, vec3f(0.050, 0.043, 0.037), 0.55) * (0.5 + 0.6 * t.y * (1.0 - t.y) + 0.45 * o.own.z);
    let behind = mix(room, 0.6 * cream, cloth);

    // Glass mirrors the sky towards the horizon, and what stands on the ground below it. No two panes hang quite alike.
    let tilt = 0.16 * (o.own.zw - vec2f(0.5));
    let up = -v.z + 2.0 * nv * tilt.y + 0.45 * (t.y - 0.5) + 0.1 * sin(3.0 * t.x + 6.0 * o.own.w);
    let air = view.weather.fog.rgb;
    let sky = mix(0.2 * air + 0.05 * max(l.z, 0.0) * view.direct.xyz, air * mix(vec3f(1.05, 1.03, 1.0), vec3f(0.30, 0.52, 0.95), clamp(up, 0.0, 1.0)), smoothstep(-0.75, 0.2, up));
    let grazing = 1.0 - nv;
    let mirrored = 0.09 + 0.6 * grazing * grazing * grazing * grazing;

    // Rooms differ in brightness and in the colour of their lamps. Few are cold.
    let lamp = mix(vec3f(1.12, 0.93, 0.70), vec3f(0.72, 1.02, 1.55), smoothstep(0.80, 0.93, o.own.z)) * mix(0.5, 2.6, o.own.w * o.own.w);
    let lampAt = (t - vec2f(0.3 + 0.4 * o.own.y, 0.78)) * vec2f(1.0, 1.25);
    let pool = (0.5 + 1.15 / (1.0 + 7.0 * dot(lampAt, lampAt))) * mix(vec3f(1), vec3f(0.62, 0.52, 0.42), cloth);

    let frame = mix(vec3f(0.48, 0.455, 0.40), vec3f(0.055, 0.06, 0.066), wide);
    let stone = vec3f(0.44, 0.40, 0.33);
    let clear = seen * (1.0 - bars);
    let jamb = stone * mix(0.42, 0.8, step(0.0, -q.y));
    let sill = 1.0 - smoothstep(-0.02, 0.02, m.y);
    var color = mix(jamb, mix(behind * (1.0 - mirrored), frame, bars) * shade, seen);
    color = mix(stone * (0.86 + 0.42 * sill), color, hole);
    // Far away only the mean is left.
    let mean = mix(behind * (1.0 - mirrored), frame, 0.2) * 0.86;
    let share = mix(0.72, clear * hole, detail);
    var glow = o.glow * lamp * mix(vec3f(0.86), pool, detail) * share;
    glow += o.glow * lamp * (0.16 * detail * hole * (1.0 - share));
    return Glazed(mix(mean, color, detail), mix(vec2f(0.8, 0), o.params * vec2f(1, 0.35), share), sky * (mirrored * share * mix(1.0, shade, 0.6)), glow,
        mix(0.85, mix(1.0, sunny, hole), detail));
}

fn paneGlow(glass: Glass) -> vec3f {
    return glass.glow.rgb * select(1.0, view.direct.w, glass.glow.w > 0.0);
}

/// The length in the world that one step of `uv` stands for, across and up a wall.
fn openingScale(n: vec3f, area: Footprint) -> vec2f {
    let along = vec3f(-n.y, n.x, 0);
    let across = length(vec2f(dot(area.dx, along), dot(area.dy, along)));
    return vec2f(across, length(vec2f(area.dx.z, area.dy.z))) / max(area.size.zw, vec2f(1e-6));
}

/// The window that a pixel of a window panel lies on.
fn panes(s: Surface, area: Footprint) -> Opening {
    let size = area.size;
    let grid = grids[s.effect.x - GRID];
    let packed = s.effect.y;
    let counts = vec2f(f32(packed & 15u), f32((packed >> 4u) & 15u));
    let share = vec2f(f32((packed >> 8u) & 255u), f32(packed >> 16u)) / 255.0;
    let t = s.uv * share;
    let cell = clamp(floor(t), vec2f(0), counts);
    let place = clamp(s.uv - cell / share, vec2f(0), vec2f(1));
    let width = size.zw * share;
    let cover = paneCover(t.x, share.x, width.x) * paneCover(t.y, share.y, width.y);
    let seed = ((s.effect.z & 255u) * 0x9e3779b9u) ^ (u32(cell.x) * 0x8da6b343u) ^ (u32(cell.y) * 0xd8163841u);
    let own = jitter(seed);
    let fraction = grid.lit.form.z;
    // With more than one bay in a pixel the light is the average of its panes.
    let on = mix(select(0.0, 1.0, own < fraction), fraction, smoothstep(0.5, 1.5, max(width.x, width.y)));
    let color = mix(linearColor(grid.dark.color.rgb), linearColor(grid.lit.color.rgb), on);
    let params = mix(vec2f(grid.dark.color.w, grid.dark.form.x), vec2f(grid.lit.color.w, grid.lit.form.x), on);
    let scale = openingScale(s.n, area);
    return Opening(place, scale, size.zw * scale, color, params, mix(paneGlow(grid.dark), paneGlow(grid.lit), on), grid.dark.form.y > 0.0,
        unpack4x8unorm(scrambled(seed + 1u)), cover);
}

/// What a pixel covers. `dx` and `dy` are the steps in the world to its neighbours.
struct Footprint {
    /// Pixel size in the world and in `uv`, then in `uv` along each of its axes,
    /// so that panes seen at a low angle stay sharp in the other direction.
    size: vec4f,
    dx: vec3f,
    dy: vec3f,
    /// The same steps in `uv`.
    across: vec2f,
    down: vec2f,
}

/// The derivatives are taken here, before any branch.
fn footprint(s: Surface) -> Footprint {
    let x = dpdx(s.uv);
    let y = dpdy(s.uv);
    let dx = dpdx(s.p);
    let dy = dpdy(s.p);
    return Footprint(vec4f(max(length(dx), length(dy)), max(length(x), length(y)),
                 length(vec2f(x.x, y.x)), length(vec2f(x.y, y.y))), dx, dy, x, y);
}

/// A material with everything that its finish adds to it.
struct Look {
    color: vec3f,
    rough: f32,
    normal: vec3f,
    /// How far the ground stands out of water, what it soaks up and what its grain adds to a film of water.
    high: f32,
    soak: f32,
    coarse: f32,
    /// How far this place stands above or below the rest of its material, about -0.5 to 0.5. Only blends read it.
    relief: f32,
    /// How much its fine blades and stalks light up in a low sun.
    fuzz: f32,
    /// Whether the finish changes the roughness.
    uneven: bool,
}

/// Grass is fuzzy all over. Grain is, where it has the colour of straw and ripe crops and not that of gravel.
fn fuzziness(tag: u32, color: vec3f) -> f32 {
    if (tag == 7u) { return 1.0; }
    if (tag != 6u) { return 0.0; }
    return 0.7 * smoothstep(0.35, 0.65, 1.0 - color.b / max(color.r, 0.001));
}

/// Windows and the sea get their colour elsewhere, and rock is left black for `rockColor`.
fn dressed(finish: u32, turn: u32, color: vec3f, rough: f32, s: Surface, area: Footprint) -> Look {
    let pixel = area.size.x;
    let fine = isDetailed(finish);
    let tag = family(finish);
    var look = Look(color, rough, s.n, 0.0, 0.38, 0.0, 0.0, fuzziness(tag, color), fine);
    if (fine) {
        let detail = detailed(finish, turn, s.p, s.n, area);
        look.normal = detail.normal;
        look.color *= detail.color;
        look.rough = clamp(rough + detail.rough, 0.16, 1.0);
        look.high = 0.3 * (detail.high - 0.5);
        look.relief = 1.3 * (detail.high - 0.5);
        look.soak = 0.2 + 0.36 * detail.pores;
        look.coarse = 0.08 * detail.rough;
    } else {
        // Between the corners of a stem the normal gets shorter.
        look.normal = normalize(detailedNormal(tag, s.p, s.n, pixel));
    }
    if (tag == 14u) { look.color = vec3f(0); }
    if (tag == 0u || (tag >= 14u && tag < 24u)) { return look; }
    if (!fine) {
        // Bright grains, leaves and clods are those that stand high.
        let value = pattern(tag, s.p, s.n, pixel);
        look.color *= value;
        look.relief = clamp(2.2 * (value - 0.97), -0.5, 0.5);
    }
    if (view.look.y > 0.0 && (tag == 6u || tag == 7u || tag == 9u || tag == SOIL)) {
        let patches = groundPatches(finish, s.p.xy, pixel);
        look.color *= patches.rgb;
        look.rough = clamp(look.rough + patches.w, 0.16, 1.0);
        look.uneven = true;
    }
    if (tag == 7u || tag == 8u || tag == 13u) { look.color = seasonal(tag, s.p, look.color); }
    return look;
}

/// The second material of a blend.
struct Under { color: vec3f, rough: f32, flags: u32 }

fn underneath(s: Surface) -> Under {
    return Under(linearColor(unpack4x8unorm(s.effect.y).rgb), f32(s.effect.z & 255u) / 255.0, s.effect.z >> 8u);
}

/// The lobes in which two materials reach into each other. Pixels too wide for them see their average, zero.
fn blendTufts(p: vec2f, pixel: f32) -> f32 {
    if (pixel >= 0.45) { return 0.0; }
    return 0.9 * (1.0 - smoothstep(0.1, 0.45, pixel)) * variation(CLOSE, p / CLOSE_TILE, pixel / CLOSE_TILE).a;
}

/// Smaller tufts, for two materials with one finish, whose reliefs are the same.
fn smallTufts(p: vec2f, pixel: f32) -> f32 {
    if (pixel >= 0.09) { return 0.0; }
    let scale = 3.7 / CLOSE_TILE;
    return (1.0 - smoothstep(0.02, 0.09, pixel)) * 0.9 * variation(CLOSE, p * scale, pixel * scale).a;
}

/// The most that one ground can stand above another in a blend.
const MOST_LEAD: f32 = 0.6;

/// Ground that breaks off instead of thinning out: plaster to paving, asphalt, concrete and rock.
fn breaksOff(finish: u32) -> bool {
    let tag = family(finish);
    return (tag >= 1u && tag <= 5u) || tag == 9u || tag == 11u || tag == 14u;
}

/// Height of rock in a blend, from its ledges and lumps.
fn rockRelief(p: vec3f, pixel: f32) -> f32 {
    if (pixel >= 0.25) { return 0.0; }
    let layer = fract(strata(p));
    let ledge = smoothstep(0.0, 0.3, layer) - smoothstep(0.7, 1.0, layer) - 0.7;
    return clamp(0.4 * ledge + 1.1 * mottling(p.xy * 2.3 + vec2f(0.47, 0.81) * p.z), -0.5, 0.5);
}

/// How much of a blend its second material covers. Up close the one that stands higher wins, and `lead` is by how
/// much the second one does. `edge` is half the width of the seam. From afar the cover is the plain weight.
fn blendCover(weight: f32, pixel: f32, tufts: f32, lead: f32, edge: f32) -> f32 {
    let w = clamp(weight, 0.0, 1.0);
    let soft = mix(edge, 0.5, smoothstep(0.1, 0.45, pixel));
    let raised = tufts + clamp(lead, -MOST_LEAD, MOST_LEAD) * (1.0 - smoothstep(0.05, 0.25, pixel));
    return clamp(0.5 + (w + 2.4 * w * (1.0 - w) * raised - 0.5) / (2.0 * soft), 0.0, 1.0);
}

/// Width of the root map in metres.
const ROOTS_SPAN: f32 = 192.0;

/// How much of the sky a wall, a trunk, a post or a shrub hides from the ground beside it.
fn rootShade(p: vec3f) -> f32 {
    let near = 1.0 - smoothstep(84.0, 120.0, distance(p, view.eye.xyz));
    let away = (p.xy - view.roots.xy) / ROOTS_SPAN;
    if (near <= 0.0 || any(abs(away) >= vec2f(0.495))) { return 0.0; }
    let foot = textureSampleLevel(rootMap, smoothly, vec2f(0.5) + away * vec2f(1, -1), 0.0).rg;
    // A bridge above a trunk or a path below one stays as it is.
    return near * view.roots.w * foot.r * (1.0 - smoothstep(0.5, 1.3, abs(p.z - view.roots.z - foot.g)));
}

/// How much light from all sides reaches a wall past the ground, an overhang and the walls that meet it.
fn creaseLight(away: vec4f) -> f32 {
    let ground = 0.46 * exp2(-max(away.x, 0.0) / 0.42);
    let t = max(away.y, 0.0);
    // Above a cornice the wall is free again.
    let above = select(0.56 * (1.0 - t / sqrt(t * t + 0.16)), 0.0, away.y < -0.3);
    let sides = 0.36 * exp2(-max(away.zw, vec2f(0)) / 0.5);
    return (1.0 - ground) * (1.0 - above) * (1.0 - sides.x) * (1.0 - sides.y);
}

/// Width in metres after which the light around buildings repeats, and slices of its texture.
const WALL_LIGHT_SPAN: f32 = 960.0;
const WALL_LIGHT_SLICES: f32 = 5.0;

/// Light that buildings add to a place and the share of the light from all sides that they leave.
fn aroundWalls(p: vec3f, n: vec3f) -> vec4f {
    let shelter = view.wallLight[0].w;
    let bounce = view.wallLight[1].w;
    if (shelter == 0.0 && bounce == 0.0) { return vec4f(0, 0, 0, 1); }
    let away = abs(p.xy - view.wallLight[0].xy);
    let distance = max(away.x, away.y);
    var share = 1.0 - smoothstep(380.0, 440.0, distance);
    // Light probes know the same things better.
    if (probeGrid.center.w > 0.0) { share *= 1.0 - probeShare(p) * probeGrid.center.w; }
    if (share <= 0.0) { return vec4f(0, 0, 0, 1); }
    // Beside a wall the cells in front of it count, not those inside the building.
    let at = (p.xy + 1.6 * n.xy) / WALL_LIGHT_SPAN;
    let place = textureSampleLevel(wallCells, probeWrap, vec3f(at, 0.5 / WALL_LIGHT_SLICES), 0.0);
    let high = max(p.z - place.x - view.wallLight[0].z, 0.0);
    // A roof looks at the first height that lies above it for certain.
    let layer = clamp(log2(1.0 + high / 3.0) + max(n.z, 0.0) * smoothstep(1.0, 2.2, high), 0.0, 3.0);
    let sky = textureSampleLevel(wallCells, probeWrap, vec3f(at, (1.5 + layer) / WALL_LIGHT_SLICES), 0.0).xyz;
    let open = clamp(sky.x + 0.785 * dot(n.xy, sky.yz), 0.0, 1.0);
    // What hides the sky is wall. Its share, and how high it rises towards the sun and across from it.
    let walls = 1.0 - sky.x;
    let level = max(length(view.sun.xy), 0.05);
    let lean = dot(sky.yz, view.sun.xy) / level;
    let climb = view.sun.z / level;
    let sides = clamp(vec2f(walls - lean, walls + lean), vec2f(0.02), vec2f(0.98));
    let rise = sides / sqrt(1.0 - sides * sides);
    // The sun reaches the upper part of the wall across, above the shadow of the one before it.
    let lit = clamp(1.0 - (rise.x - 2.0 * climb) / rise.y, 0.0, 1.0);
    let facing = level * max(walls / 3.1416 + 0.25 * lean, 0.0) / 3.1416;
    // Light that met several walls has lost part of its colour.
    let paint = linearColor(place.yzw);
    let color = mix(vec3f(dot(paint, vec3f(0.3, 0.6, 0.1))), paint, 0.6) * (1.0 + 0.4 * walls);
    let ground = 0.15 * smoothstep(rise.x - 0.4, rise.x + 0.4, climb) * min(8.0 * walls, 1.0) * max(view.sun.z, 0.0) / 3.1416;
    // Light from sunlit walls comes with the sun, so it falls on what faces away from the sun.
    let toward = clamp(0.75 - 0.6 * dot(n.xy, view.sun.xy), 0.1, 1.4);
    let light = color * (facing * lit * toward) + ground * 0.5 * (1.0 - n.z) * vec3f(1.1, 1.0, 0.88);
    // Streetlights fill narrow places at night, so that they keep more of their even light.
    let most = mix(0.7, 0.5, view.direct.w);
    var beam = surfaceSun();
    if (view.grade.w > 0.0) { beam *= projectedSun(p); }
    return vec4f(1.25 * light * beam * (bounce * share), 1.0 - shelter * share * most * (1.0 - open));
}

/// Two reasons for the same shade. The weaker one counts for half, since both hide partly the same sky.
fn eitherShade(a: f32, b: f32) -> f32 { return min(a, b) * mix(1.0, max(a, b), 0.5); }

fn isWeathering(tag: u32) -> bool { return tag == 1u || tag == 2u || tag == 11u; }

/// What rain does to a wall: splashes of dirt above the ground, streaks below an overhang and uneven bleaching.
/// From afar the marks are smaller than a pixel and only their mean, a plain wall, is left.
fn weatheredWall(p: vec3f, n: vec3f, away: vec4f, pixel: f32) -> vec3f {
    let near = 1.0 - smoothstep(0.09, 0.28, pixel);
    // A level surface, such as a ledge, has no direction along it.
    if (near <= 0.0 || abs(n.z) > 0.9) { return vec3f(1); }
    let x = dot(p.xy, normalize(vec2f(-n.y, n.x)));
    let uneven = variation(CLOSE, vec2f(x, 0.7 * p.z) / CLOSE_TILE, pixel / CLOSE_TILE).r;
    let run = 1.3 * variation(CLOSE, vec2f(2.3 * x, 0.12 * p.z) / CLOSE_TILE, 2.3 * pixel / CLOSE_TILE).a;
    var color = vec3f(1.0 + near * (0.09 * run + 0.10 * uneven));
    if (away.x > -2.5 && away.x < 1.6) {
        let splash = 1.0 - smoothstep(0.05, 0.95, away.x + 0.7 * uneven + 0.3 * run);
        color *= mix(vec3f(1), vec3f(0.68, 0.63, 0.55), 0.55 * near * splash);
    }
    if (away.y < 5.0) {
        let streak = smoothstep(-0.05, 0.5, run) * exp2(-max(away.y, 0.0) / 0.9);
        color *= mix(vec3f(1), vec3f(0.66, 0.65, 0.63), 0.6 * near * streak);
    }
    return color;
}

fn shaded(input: Surface, front: bool, area: Footprint) -> Shaded {
    var s = input;
    // Metres to the ground, an overhang and walls on the left and on the right.
    var away = vec4f(NO_CREASE);
    let creased = isCreased(input);
    if (creased) {
        away = vec4f(input.uv, input.params);
        s.params = vec2f(f32(input.effect.y & 255u), f32(input.effect.y >> 8u)) / 255.0;
        s.uv = vec2f(0);
    } else if (isPanel(input)) {
        away.x = input.params.y;
        s.params.y = f32(input.effect.z >> 13u) / 7.0;
    }
    let size = area.size;
    let pixel = size.x;
    let panelPixel = size.y;
    let bark = isBark(s);
    var normal = s.n;
    var material = s;
    // How far the ground stands out of water, what it soaks up and what its grain adds to a film of water.
    var high = 0.0;
    var soak = 0.38;
    var coarse = 0.0;
    var fuzz = 0.0;
    // Whether the finish changes the roughness.
    var uneven = bark || isPanel(s);
    // The reflector uses no detail layer. Keep its original tag in material for localLight.
    let flags = select(s.effect.w, s.effect.w & 7u, tagOf(s.effect.w) == RETROREFLECTIVE);
    var tag = tagOf(flags);
    var turn = flags >> 9u;
    // How much of the second material of a blend shows.
    var blended = 0.0;
    if (bark) {
        let look = barkLook(s, area);
        normal = look.normal;
        material.color = look.color;
        material.params.x = clamp(s.params.x + look.rough, 0.16, 1.0);
    } else {
        var color = s.color;
        var rough = s.params.x;
        var under = Under(vec3f(0), 0.0, flags);
        var tufts = 0.0;
        var edge = 0.2;
        // Whether both materials show, each with a finish of its own.
        var double = false;
        if (isBlend(s) && s.uv.x > 0.0) {
            under = underneath(s);
            tufts = blendTufts(s.p.xy, pixel);
            if ((under.flags >> 3u) == (flags >> 3u)) {
                blended = blendCover(s.uv.x, pixel, tufts + smallTufts(s.p.xy, pixel), 0.0, 0.22);
                color = mix(color, under.color, blended);
                rough = mix(rough, under.rough, blended);
            } else {
                // Where one side covers the pixel, however high the other stands, only its finish is needed.
                edge = select(0.2, 0.08, breaksOff(tag) || breaksOff(tagOf(under.flags)));
                blended = step(1.0, blendCover(s.uv.x, pixel, tufts, -MOST_LEAD, edge));
                double = blended == 0.0 && blendCover(s.uv.x, pixel, tufts, MOST_LEAD, edge) > 0.0;
                if (blended == 1.0) {
                    tag = tagOf(under.flags);
                    turn = under.flags >> 9u;
                    color = under.color;
                    rough = under.rough;
                }
            }
            uneven = true;
        }
        var look = dressed(tag, turn, color, rough, s, area);
        if (double) {
            let other = dressed(tagOf(under.flags), under.flags >> 9u, under.color, under.rough, s, area);
            var lead = other.relief - look.relief;
            if (rockBlends) {
                // Rock gets its look below. On either side it stands out by its ledges.
                let first = tagOf(flags) == 14u;
                if (first || tagOf(under.flags) == 14u) { lead += select(1.0, -1.0, first) * rockRelief(s.p, pixel); }
            }
            blended = blendCover(s.uv.x, pixel, tufts, lead, edge);
            look = Look(mix(look.color, other.color, blended), mix(look.rough, other.rough, blended), normalize(mix(look.normal, other.normal, blended)),
                mix(look.high, other.high, blended), mix(look.soak, other.soak, blended), mix(look.coarse, other.coarse, blended),
                look.relief, mix(look.fuzz, other.fuzz, blended), true);
        }
        normal = look.normal;
        material.color = look.color;
        material.params.x = look.rough;
        high = look.high;
        soak = look.soak;
        coarse = look.coarse;
        fuzz = look.fuzz;
        uneven = uneven || look.uneven;
    }
    let sea = landSurfaces && tag == 15u && front && s.n.z > 0.0;
    let water = sea || (landSurfaces && tag == 12u && front && s.n.z > 0.0);
    var swell = vec3f(0);
    if (water && view.effects.w > 0.0) {
        if (sea) {
            swell = seaWaves(s.p.xy, pixel);
            normal = normalize(normal - vec3f(swell.xy * view.effects.w, 0));
        } else {
            normal = waterNormal(s.p, normal, pixel);
        }
    }
    var lit = 1.0;
    var windowGlow = vec3f(0);
    var sheen = vec3f(0);
    var sunny = 1.0;
    if ((creased || isPanel(s)) && isWeathering(family(tag))) { material.color *= weatheredWall(s.p, s.n, away, pixel); }
    let single = wallSurfaces && (tag & 56u) == 16u && s.effect.z > 255u;
    if (single || isPanel(s)) {
        var o: Opening;
        if (single) {
            let scale = openingScale(s.n, area);
            let night = select(1.0, view.direct.w, (flags & 1u) != 0u);
            o = Opening(s.uv, scale, size.zw * scale, s.color, s.params, vec3f(vec3u(s.effect.xy, s.effect.z & 255u)) * (8.0 / 255.0) * night,
                tag >= 20u, unpack4x8unorm(scrambled(s.effect.z >> 8u)), 1.0);
        } else {
            o = panes(s, area);
        }
        let glass = glazed(o, s.n, s.p);
        material.color = mix(material.color, glass.color, o.cover);
        material.params = mix(material.params, glass.params, o.cover);
        // The relief of the wall ends at the glass.
        normal = normalize(mix(normal, s.n, o.cover));
        windowGlow = o.cover * glass.glow;
        sheen = o.cover * glass.sheen;
        sunny = mix(1.0, glass.sunny, o.cover);
    } else if (plainWindows && tag >= 16u && tag < 24u) {
        // The windows of a model, such as a tram, have no room behind them.
        let glass = glazing(s.uv, panelPixel, s.color, tag >= 20u);
        material.color = glass.rgb;
        material.params = mix(vec2f(0.8, 0), s.params, glass.a);
        lit = glass.a;
    } else if (landSurfaces && (tagOf(flags) == 14u || (rockBlends && isBlend(s) && tagOf(underneath(s).flags) == 14u))) {
        // One call serves both sides of a blend. Within `dressed` it would slow down all other ground.
        var base = s.color;
        var share = 1.0;
        if (rockBlends && isBlend(s)) {
            // Values kept from above would slow it down as well, so read the second material again.
            let second = underneath(s);
            if ((second.flags >> 3u) == (flags >> 3u)) { base = mix(base, second.color, blended); }
            else if (tagOf(flags) == 14u) { share = 1.0 - blended; }
            else { base = second.color; share = blended; }
        }
        material.color += share * rockColor(s.p, s.n, pixel, base);
    } else if (landSurfaces && tag == 15u) {
        if (view.effects.w > 0.0) { material.color = seaColor(s.p.xy, pixel, s.color, swell.z); }
    }
    var shade = 0.0;
    if (view.roots.w > 0.0 && front && s.n.z > 0.5 && s.uv.x > -0.5 && !bark && !water && !isPanel(s)) {
        shade = rootShade(s.p);
        if (shade > 0.0) {
            // Little grows in the dry shade of a trunk. Litter gathers there, and moss and roots hold the damp.
            let litter = smoothstep(0.16, 0.62, shade * (1.0 + 0.9 * mottling(s.p.xy * 5.3)));
            let dull = dot(material.color, vec3f(0.3, 0.6, 0.1));
            material.color = mix(material.color, mix(vec3f(dull), material.color, 0.45) * vec3f(0.72, 0.62, 0.5), 0.75 * litter);
        }
    }
    var n = select(-normal, normal, front);
    var wet = 0.0;
    // Standing water and ice, which reflect like a mirror.
    var slick = 0.0;
    var open = 1.0;
    var ice = 0.0;
    // How much of the surface can get wet, and how much can keep snow.
    var shares = vec2f((vec2u(flags) >> vec2u(1, 2)) & vec2u(1));
    if (mixedWeather && isBlend(s)) { shares = mix(shares, vec2f((vec2u(underneath(s).flags) >> vec2u(1, 2)) & vec2u(1)), blended); }
    let level = select(0.0, shares.x * smoothstep(0.985, 0.998, s.n.z), front);
    let weathered = any(shares > vec2f(0));
    if (weathered && (any(view.weather.surface.xy > vec2f(0)) || any(view.ground.xy > vec2f(0)))) {
        if (view.shelter.x > 0.0) { open = 1.0 - covered(s.p); }
        if (level > 0.0) { ice = level * open * pool(s.p.xy, view.ground.y, high); }
    }
    if (any(view.weather.surface.xy > vec2f(0)) && weathered) {
        let exposure = smoothstep(0.25, 0.85, s.n.z) * open;
        // Snow does not hold on smooth ice.
        let snow = shares.y * exposure * view.weather.surface.y * (1.0 - 0.85 * ice);
        wet = shares.x * exposure * view.weather.surface.x * (1.0 - snow);
        fuzz *= 1.0 - snow;
        material.color = mix(material.color * (1.0 - soak * wet), vec3f(0.82, 0.88, 0.96), snow * 0.8);
        // Falling rain comes with cloud, which spreads the sun over the wet film.
        // The panes of a window panel keep the smoothness of their glass.
        let dry = select(s.params, material.params, uneven);
        let film = max(dry.x * (1.0 - 0.77 * wet), min(dry.x, 0.6 * view.weather.surface.z));
        material.params = mix(vec2f(film, dry.y), vec2f(0.9, 0), snow);
    }
    if (any(view.ground.xy > vec2f(0)) && weathered && front) {
        let bare = 1.0 - view.weather.surface.y * shares.y;
        var puddle = 0.0;
        if (level > 0.0) { puddle = level * open * bare * (1.0 - ice) * pool(s.p.xy, view.ground.x, high); }
        var grown = 0.0;
        if (view.ground.y > 0.0) { grown = clamp(0.6 + 1.1 * mottling(s.p.xy * 0.9) + 0.5 * mottling(s.p.xy * 6.0), 0.0, 1.0); }
        let frost = view.ground.y * open * bare * (1.0 - ice) * smoothstep(0.25, 0.85, s.n.z) * grown;
        slick = max(puddle, ice);
        material.color *= 1.0 - 0.45 * puddle;
        material.color = mix(material.color, vec3f(0.74, 0.82, 0.9), 0.5 * frost);
        // Clear ice is dark. Trapped air clouds it in places.
        var cloudy = 0.0;
        if (ice > 0.0) { cloudy = smoothstep(-0.15, 0.4, mottling(s.p.xy * 1.7) + 0.4 * mottling(s.p.xy * 7.0)); }
        material.color = mix(material.color, vec3f(0.42, 0.52, 0.6), ice * mix(0.18, 0.55, cloudy));
        material.params = mix(material.params, vec2f(0.45, 0), frost);
        material.params = mix(material.params, vec2f(mix(0.16, 0.26, ice * cloudy), 0), slick);
        var bend = vec3f(0);
        if (puddle > 0.0) { bend = vec3f(dropRings(s.p.xy, pixel) * puddle, 0); }
        if (ice > 0.0) { bend += ice * 0.02 * vec3f(mottling(s.p.xy * 3.1), mottling(s.p.yx * 3.1 + 7.0), 0); }
        if (frost > 0.0) {
            // Crystals lean in all directions, so single ones catch the light.
            let crystal = floor(s.p.xy * 55.0);
            let near = 1.0 - smoothstep(0.012, 0.05, pixel);
            bend += frost * near * 0.35 * vec3f(cellNoise(crystal), cellNoise(crystal + vec2f(13, 61)), 0);
        }
        n = normalize(mix(n, s.n, slick) - bend);
        wet = max(wet, slick);
    }
    // Reserve the reflected fraction now. Sample it after lighting so that the
    // wall, window and shadow inputs are no longer live during the sky march.
    let scene = water && view.volume.x > 0.0 && abs(s.p.z - view.volume.y) < 0.25;
    var amount = 0.0;
    let roughness = material.params.x;
    if (view.effects.w > 0.0 && (water || wet > 0.0)) {
        let eye = normalize(view.eye.xyz - s.p);
        let facing = select(0.04, 0.02, scene);
        let fresnel = facing + (1.0 - facing) * pow(1.0 - clamp(dot(eye, n), 0.0, 1.0), 5.0);
        amount = view.effects.w * select(max(0.52 * wet, slick), 1.0, water) * fresnel;
        material.color *= 1.0 - amount;
        if (water) {
            wet = 1.0;
            material.params.x = mix(material.params.x, 0.22, view.effects.w);
        }
    }
    // The body hides much of the sky, and some of the light that comes from a lamp or a low sun.
    var crease = 1.0;
    if (wallSurfaces) { crease = creaseLight(away); }
    let around = aroundWalls(s.p, n);
    let sunPart = directional(material, n, fuzz) * ((1.0 - 0.3 * shade) * sunny * mix(1.0, crease, 0.4));
    let wallPart = around.rgb * material.color * (1.0 - material.params.y);
    var glow = vec3f(s.effect.xyz) * (8.0 / 255.0) * select(1.0, view.direct.w, (flags & 1u) != 0u) * lit;
    // A panel holds its layout where other surfaces hold radiance.
    if (isPanel(s) || single) { glow = windowGlow; }
    if (bark || creased || isBlend(s)) { glow = vec3f(0); }
    let fill = probeFill(s.p, n, surfaceSky(n)) * material.color * eitherShade((1.0 - 0.75 * shade) * crease, around.a);
    let eye = normalize(view.eye.xyz - s.p);
    let air = cameraAir(s.p, -eye);
    let local = localLight(material, n, wet, slick) * ((1.0 - 0.3 * shade) * mix(1.0, crease, 0.6));
    var reflected = vec3f(0);
    if (amount > 0.0) {
        let groundFilm = !water && s.n.z > 0.9 && view.ground.z > 0.0;
        if (view.grade.w >= 3.0 && (scene || groundFilm)) {
            let film = normalize(mix(n,s.n,select(0.75*(1.0-slick),0.0,scene)));
            let width = select(max(0.003,mix(0.05,0.003,slick)+coarse*(1.0-slick)),
                0.0015+0.02*view.weather.drift.w*view.weather.drift.w,scene) + 0.006*view.weather.surface.z;
            reflected = amount * photoReflection(s.clip.xy,s.p,eye,film,width,scene);
        } else if (scene) { reflected = amount * mirrorLight(s.clip.xy, s.p, n); }
        else {
            // The film evens out the grain of the ground below it.
            let film = normalize(mix(n, s.n, 0.75 * view.ground.z * (1.0 - slick)));
            var ground = vec4f(0);
            if (!water && s.n.z > 0.9) {
                let rough = max(0.003, mix(0.05, 0.003, slick) + coarse * (1.0 - slick)) + 0.006 * view.weather.surface.z;
                ground = wetLight(s.clip.xy, s.p, reflect(-eye, film), rough);
            }
            var sky = vec3f(0);
            if (ground.a < 1.0) {
                let r = reflect(-eye, n);
                if (view.grade.w > 0.0) { sky = skyEnvironment(r, 4.0 * roughness); }
                else { sky = skyLight(r, s.p.z, 12, grain(s.clip.xy)).rgb; }
            }
            reflected = amount * mix(sky, ground.rgb, ground.a);
        }
    }
    return Shaded(sunPart + reflected + sheen + wallPart, fill, local, glow, material.color * around.a, air.w, air.rgb);
}

fn litColor(light: Shaded) -> vec4f {
    let color = light.direct + light.fill + light.localLights + light.glow;
    if (light.transmission == 1.0) { return vec4f(color, 1); }
    return vec4f(mix(light.air, color, light.transmission), 1);
}

// A reflected view turns every triangle over.
fn outside(front: bool) -> bool { return front != (view.extra.w > 0.0); }

@fragment fn shade(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let c = litColor(shaded(s, outside(front), footprint(s)));
    // Ocean reflections need the length of the reflected segment. As in
    // the photo resolve, positive distances are in kilometres.
    if (view.extra.w > 1.0) { return vec4f(c.rgb,0.001*distance(view.eye.xyz,s.p)); }
    return c;
}

@fragment fn shadeCut(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let size = footprint(s);
    solidCut(s);
    return litColor(shaded(s, front, size));
}

struct Split {
    @location(0) color: vec4f,
    @location(1) surface: vec4f,
}

fn splitColor(s: Surface, front: bool, light: Shaded) -> Split {
    let up = select(-s.n.z, s.n.z, front) * 0.5 + 0.5;
    let color = light.direct + light.localLights + light.glow;
    return Split(vec4f(mix(light.air, color, light.transmission), 1),
        vec4f(light.albedo * light.transmission, up));
}

@fragment fn shadeSplit(s: Surface, @builtin(front_facing) front: bool) -> Split {
    return splitColor(s, front, shaded(s, front, footprint(s)));
}

@fragment fn shadeSplitCut(s: Surface, @builtin(front_facing) front: bool) -> Split {
    let size = footprint(s);
    solidCut(s);
    return splitColor(s, front, shaded(s, front, size));
}

struct WireSurface {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    @location(2) color: vec3f,
    @location(3) params: vec2f,
    @location(4) @interpolate(flat) effect: vec4u,
    @location(5) uv: vec2f,
    @location(6) cover: vec3f,
}

@vertex fn vsWire(@location(0) p: vec3f, @location(1) n: vec2f,
                  @location(2) color: vec4f, @location(3) params: vec2f,
                  @location(4) effect: vec4u) -> WireSurface {
    let normal = direction(n);
    var clip = view.vp * vec4f(p, 1.0);
    let wPhys = max(color.a * 0.255, 0.002);
    let expandDir = direction((vec2f(f32(effect.x), f32(effect.y)) / 255.0) * 2.0 - vec2f(1.0));
    let uSide = f32(effect.z) / 255.0;
    var cover = 1.0;
    var projPx = 4.0;
    if (view.air.y > 0.0 && clip.w > 0.05) {
        let clipOff = view.vp * vec4f(p + expandDir * wPhys, 1.0);
        if (clipOff.w > 0.05) {
            let pxVec = (clipOff.xy / clipOff.w - clip.xy / clip.w) / view.weather.drift.xy;
            projPx = length(pxVec);
            let isoPx = (wPhys * view.eye.w) / clip.w;
            let minPx = 1.65;
            if (projPx > 0.05 * isoPx && projPx < minPx) {
                clip = vec4f(
                    clip.xy + 0.5 * (minPx - projPx) * (pxVec / projPx) * view.weather.drift.xy * clip.w,
                    clip.z,
                    clip.w
                );
            }
            cover = clamp(projPx / max(projPx, minPx), 0.0, 1.0)
                * smoothstep(0.05 * isoPx, 0.20 * isoPx, projPx)
                * smoothstep(0.03, 0.14, isoPx);
        }
    }
    return WireSurface(
        clip, p, normal, linearColor(color.rgb), params,
        vec4u(0u, 0u, 0u, effect.w), vec2f(uSide, 0.0), vec3f(cover, projPx, uSide),
    );
}

fn wireOutput(w: WireSurface, front: bool) -> vec4f {
    let s = Surface(w.clip, w.p, w.n, w.color, w.params, w.effect, w.uv);
    let base = litColor(shaded(s, outside(front), footprint(s)));
    if (view.air.y <= 0.0) { return vec4f(base.rgb, 1.0); }
    let expand = smoothstep(2.8, 1.4, w.cover.y);
    let dist = abs(w.cover.z - 0.5) * 2.0;
    let profile = mix(1.0, (1.0 - smoothstep(0.15, 1.0, dist)) * 1.45, expand);
    let alpha = clamp(w.cover.x * profile, 0.0, 1.0);
    if (alpha < 0.008) { discard; }
    return vec4f(base.rgb, alpha);
}

@fragment fn shadeWire(w: WireSurface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    return wireOutput(w, front);
}

@fragment fn shadeWireCut(w: WireSurface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let s = Surface(w.clip, w.p, w.n, w.color, w.params, w.effect, w.uv);
    let size = footprint(s);
    subjectCut(s);
    let base = litColor(shaded(s, outside(front), size));
    if (view.air.y <= 0.0) { return vec4f(base.rgb, 1.0); }
    let expand = smoothstep(2.8, 1.4, w.cover.y);
    let dist = abs(w.cover.z - 0.5) * 2.0;
    let profile = mix(1.0, (1.0 - smoothstep(0.15, 1.0, dist)) * 1.45, expand);
    let alpha = clamp(w.cover.x * profile, 0.0, 1.0);
    if (alpha < 0.008) { discard; }
    return vec4f(base.rgb, alpha);
}

@fragment fn shadeSplitWire(w: WireSurface, @builtin(front_facing) front: bool) -> Split {
    let out = wireOutput(w, front);
    return Split(out, vec4f(0.0));
}

@fragment fn shadeSplitWireCut(w: WireSurface, @builtin(front_facing) front: bool) -> Split {
    let s = Surface(w.clip, w.p, w.n, w.color, w.params, w.effect, w.uv);
    let size = footprint(s);
    subjectCut(s);
    let base = litColor(shaded(s, outside(front), size));
    if (view.air.y <= 0.0) { return Split(vec4f(base.rgb, 1.0), vec4f(0.0)); }
    let expand = smoothstep(2.8, 1.4, w.cover.y);
    let dist = abs(w.cover.z - 0.5) * 2.0;
    let profile = mix(1.0, (1.0 - smoothstep(0.15, 1.0, dist)) * 1.45, expand);
    let alpha = clamp(w.cover.x * profile, 0.0, 1.0);
    if (alpha < 0.008) { discard; }
    return Split(vec4f(base.rgb, alpha), vec4f(0.0));
}

/// Leaves are drawn on flat cards.
@vertex fn vsLeaves(@location(0) p: vec3f, @location(1) n: vec2f,
                    @location(2) color: vec4f, @location(3) params: vec2f,
                    @location(4) effect: vec4u, @location(5) at: vec3f,
                    @location(6) scale: vec3f, @location(7) q: vec4f,
                    @location(8) tint: vec4u) -> Leaf {
    let style = (effect.w >> 3u) - CARDS;
    let own = (u32(round(color.a * 255.0)) & 1u) != 0u;
    let rgb = select(color.rgb * (vec3f(tint.xyz) / 65535.0), color.rgb, own);
    var open = vec3f(1, 1, 0);
    let place = swayed(rotated(q, p * scale) + at, at, style, params.x);
    let tree = plant(at);
    var normal = normalize(rotated(q, direction(n)));
    if (view.volume.z > 0.0 && effect.y > 0u) {
        let size = vec3f(effect.xyz) * vec3f(effect.xyz) * (64.0 / 65025.0);
        let inside = (p - vec3f(0, 0, size.x)) / size.yyz;
        let sun = rotated(vec4f(-q.xyz, q.w), view.sun.xyz) / (size.yyz * scale);
        let leaves = 0.15 + 0.85 * fullness(style, tree);
        var light = crownLight(inside, normalize(sun), leaves);
        // The outermost leaves catch the sun in several layers, which sets the lit side off from the depth.
        // Each spray is darker towards its twig, where its own leaves and the next sprays cover it.
        light.x *= 1.0 + 0.6 * leaves * light.x * light.x;
        light.y *= 1.0 + leaves * mix(-0.38, 0.16, params.x);
        open = vec3f(mix(vec2f(1), light.xy, view.volume.z), light.z / length(sun));
        // A crown is lit as one round body. In its middle the cards still face their own way.
        let outward = rotated(q, inside / (size.yyz * scale)) * size.y * scale.x;
        normal = normalize(mix(normal, 0.35 * normal + outward, view.volume.z) + vec3f(0, 0, 0.0001));
    }
    return Leaf(view.vp * vec4f(place, 1), place, normal, linearColor(rgb), params, effect, tree, open, cardSeed(n));
}

struct Leaf {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    @location(2) color: vec3f,
    @location(3) params: vec2f,
    @location(4) @interpolate(flat) effect: vec4u,
    @location(5) uv: vec2f,
    /// Sunlight and sky light in the crown, then the metres of crown towards the sun.
    @location(6) open: vec3f,
    @location(7) @interpolate(flat) seed: u32,
}

/// Light that reaches a place in a crown, which is a unit ball here: sunlight in X, sky light in Y.
/// Z is the way through the crown towards the sun.
fn crownLight(place: vec3f, sun: vec3f, leaves: f32) -> vec3f {
    let inside = min(dot(place, place), 1.0);
    let along = dot(place, sun);
    let through = sqrt(along * along + 1.0 - inside) - along;
    let above = sqrt(place.z * place.z + 1.0 - inside) - place.z;
    let around = 1.0 - sqrt(inside);
    // The sky reaches a leaf from above and from the side. Lower boughs lie below all the others.
    let sky = 0.3 + 0.8 * exp(-3.0 * leaves * around) + 0.7 * exp(-1.6 * leaves * above);
    return vec3f(exp(-1.7 * leaves * through), sky, through);
}

/// Two stable random numbers for the plant that stands at a place.
fn plant(at: vec3f) -> vec2f {
    let k = bitcast<vec2u>(vec2i(floor(at.xy * 16.0)));
    let seed = (k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u);
    return vec2f(jitter(seed), jitter(seed ^ 0x1f123bb5u));
}

/// Tells the cards of a plant apart. Each one faces its own way out of the crown.
fn cardSeed(outward: vec2f) -> u32 {
    let k = bitcast<vec2u>(vec2i(round(outward * 32767.0)));
    return scrambled((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u));
}

/// Metres per second. The pace is steady, so that a change of the wind does not move gusts that are on their way.
const GUSTS: vec2f = vec2f(4.789, 1.437);

fn windAxis() -> vec2f {
    if (view.grade.w == 0.0) { return vec2f(1,0.3); }
    let velocity = view.weather.layer.xy;
    return velocity / max(length(velocity),0.0001);
}

fn gustTravel() -> vec2f {
    return select(GUSTS,view.weather.layer.xy,view.grade.w>0.0);
}

/// Gusts that travel over the land with the wind, about -0.7 to 0.7.
fn gust(at: vec2f) -> f32 {
    let run = at - gustTravel() * view.extra.z;
    return mottling(run * vec2f(0.055, 0.03)) + 0.4 * mottling(run * 0.16);
}

/// Bends a card in the wind. `tip` grows from 0 at the twig that carries it to 1 at its outer end.
fn swayed(p: vec3f, at: vec3f, style: u32, tip: f32) -> vec3f {
    let wind = view.weather.drift.w;
    if (wind <= 0.0) { return p; }
    let time = view.extra.z;
    let high = clamp(p.z - at.z, 0.0, 30.0);
    if (u32(cards[style].form.x) == BLADES) {
        // Stems bend over in a gust, and more so at their tips.
        let wave = sin(time * 1.3 + at.x * 0.07 + at.y * 0.05) + 0.4 * sin(time * 3.7 + p.x + p.z);
        let lean = wind * (0.25 + 0.7 * gust(at.xy) + 0.05 * wave) * high * min(1.0, 0.35 + 0.4 * high);
        return p + vec3f(windAxis() * lean, -0.4 * lean * lean / max(high, 0.2));
    }
    // The wood stands still, so a spray stays on its twig and only its outer end swings. There is more wind
    // higher up, and bare twigs catch little of it. From afar nobody could see it.
    let reach = 1.0 - smoothstep(110.0, 160.0, distance(at, view.eye.xyz));
    if (tip * reach <= 0.0) { return p; }
    let caught = tip * reach * high / (high + 4.0) * mix(0.3, 1.0, fullness(style, plant(at)));
    let flutter = 0.24 * sin(time * 2.9 + dot(p, vec3f(0.9, 0.7, 1.1)));
    let lean = 0.34 * wind * caught * (0.4 + 1.1 * mottling((p.xy - gustTravel() * time) * 0.09) + flutter);
    return p + lean * vec3f(windAxis(), -0.35);
}

struct LeafShadow {
    @builtin(position) clip: vec4f,
    @location(0) card: vec2f,
    @location(1) @interpolate(flat) tag: u32,
    @location(2) @interpolate(flat) plant: vec2f,
    @location(3) @interpolate(flat) seed: u32,
}

@vertex fn shadowLeaves(@location(0) p: vec3f, @location(1) n: vec2f,
                        @location(2) color: vec4f, @location(3) params: vec2f,
                        @location(4) effect: vec4u, @location(5) at: vec3f,
                        @location(6) scale: vec3f, @location(7) q: vec4f) -> LeafShadow {
    var place = rotated(q, p * scale) + at;
    let tag = effect.w >> 3u;
    // Blades bend far enough to take their shadow with them.
    if (cardShape(tag) == BLADES) { place = swayed(place, at, tag - CARDS, params.x); }
    return LeafShadow(view.lightVP * vec4f(place, 1), params, tag, plant(at), cardSeed(n));
}

// An independent, stratified coverage threshold for a finite-aperture exposure.
fn leafThreshold(pixel: vec2f) -> f32 {
    if (view.spotShadow.w == 0.0) { return 0.5; }
    let key = vec2u(pixel);
    return fract(view.spotShadow.w + jitter((key.x * 1597334677u) ^ (key.y * 3812015801u)));
}

@fragment fn leafShadow(s: LeafShadow) {
    let width = max(length(dpdx(s.card)), length(dpdy(s.card)));
    if (leafCover(s.tag - CARDS, s.card, s.plant, s.seed, width, 1.0).alpha < leafThreshold(s.clip.xy)) { discard; }
}

/// How far a plant is in a change of the season. Staggered plants start one after another and end together.
fn progress(style: u32, amount: vec4f, plant: vec2f) -> f32 {
    let wait = 0.7 * cards[style].form.y;
    return clamp((dot(amount, view.weather.seasons) - wait * plant.y) / (1.0 - wait), 0.0, 1.0);
}

/// How many of its leaves a plant carries, 0 to 1.
fn fullness(style: u32, plant: vec2f) -> f32 { return 1.0 - progress(style, cards[style].bare, plant); }

/// What a card shows at one place.
struct Cover {
    alpha: f32,
    /// Leaves (1) or bare twigs (0), or the height on a blade.
    part: f32,
    /// Brightness of the single leaf around 0.5.
    shade: f32,
    /// How far this shoot differs from its plant in colour and in time, around 0.5.
    hue: vec2f,
    /// How the leaf leans away from the crown around it.
    tilt: vec2f,
}

fn leafCover(style: u32, card: vec2f, plant: vec2f, seed: u32, width: f32, facing: f32) -> Cover {
    let c = card - vec2f(0.5);
    let shape = u32(cards[style].form.x);
    if (shape == BLADES) {
        // Two rows of blades, the second one thinner and leaning the other way.
        let even = cards[style].accent.w;
        let ends = 1.0 - 0.62 * (1.0 - even) * c.x * c.x * 4.0;
        var best = vec3f(0, 0, 0.5);
        for (var i = 0; i < 2; i++) {
            let row = f32(i);
            let bend = (mottling(vec2f(card.x * 3.0 + plant.x * 31.0, row * 9.0 + 3.0)) * 0.18 + (row - 0.5) * 0.09) * card.y * card.y;
            let columns = (card.x + bend) * (23.0 + 14.0 * row) + plant.y * 7.0;
            let stem = vec2f(floor(columns), 5.0 + floor(plant.x * 61.0) + 97.0 * row);
            let own = cellNoise(stem) + 0.5;
            let tall = ends * mix(0.42 + 0.58 * own * own * own, 0.8 + 0.2 * own, even) * (1.0 - 0.12 * row);
            let up = max(card.y, 0.0) / tall;
            let plume = smoothstep(0.8, 0.88, up) * step(mix(0.7, 0.12, even), own) * (1.0 - row * (1.0 - even));
            let across = abs(fract(columns) - 0.5 + 0.3 * cellNoise(stem + vec2f(3, 1)));
            let thick = mix((0.1 + 0.13 * own) * (1.0 - 0.75 * up * up), (0.2 * (1.3 - up) + 0.1) * (1.0 - 0.45 * even), plume);
            let edge = max(0.03, width * 30.0);
            let line = (1.0 - smoothstep(thick - edge * 0.5, thick + edge * 0.5, across)) * step(0.08, own);
            let far = 0.7 * (1.0 - smoothstep(0.25, 0.78, card.y / ends + 0.6 * mottling(vec2f(card.x * 7.0, row) + plant * 13.0)));
            let cover = mix(line, far, smoothstep(0.03, 0.09, width)) * step(card.y, max(tall, step(0.03, width)));
            if (cover > best.x) { best = vec3f(cover, up + plume, own); }
        }
        return Cover(best.x, best.y, best.z, vec2f(0.5), vec2f(0));
    }
    if (shape == BRANCH) {
        let rag = mottling(card * 5.0 + plant * 37.0) + 0.55 * mottling(card.yx * 12.0 - plant * 17.0);
        let side = abs(c.x) * 2.0;
        let comb = abs(fract((card.y + side * 0.32) * 13.0 + rag) - 0.5) * 2.0;
        let edge = side + 0.55 * abs(c.y) + rag * 0.9;
        let full = fullness(style, plant);
        let outline = 1.0 - smoothstep(0.72, 0.98, edge + 1.6 * (1.0 - full));
        let needles = mix(smoothstep(0.12, 0.5, comb), 0.78, smoothstep(0.02, 0.07, width));
        let own = 0.5 + 0.5 * comb * (1.0 - smoothstep(0.02, 0.07, width));
        let green = outline * needles * facing;
        if (full > 0.97) { return Cover(green, 1, own, vec2f(0.5), vec2f(0)); }
        let thin = max(0.011, width * 0.8);
        let fork = abs(fract((c.x + 0.6 * abs(c.y)) * 5.0) - 0.5) / 5.0;
        let twigs = max(1.0 - smoothstep(thin, thin * 2.0, abs(c.y)), 0.8 - 0.8 * smoothstep(thin * 0.6, thin * 1.4, fork))
            * (1.0 - smoothstep(0.72, 0.98, edge)) * mix(1.0, 0.5, smoothstep(0.03, 0.12, width)) * facing;
        return Cover(max(green, twigs), green / max(max(green, twigs), 0.001), own, vec2f(0.5), vec2f(0));
    }
    let full = fullness(style, plant);
    // A spray seen from its edge loses whole leaves, so that no veil of half covered pixels remains.
    var cover = rosettes(c, full, facing, seed, width);
    // Among all leaves and from afar the wood does not show.
    if (cover.alpha > 0.99 || (full > 0.6 && width > 0.012 + 0.15 * (1.0 - full))) { return cover; }
    let twigs = twigCover(c, seed, width) * facing;
    let alpha = max(cover.alpha, twigs);
    cover.part = cover.alpha / max(alpha, 0.001);
    cover.alpha = alpha;
    return cover;
}

/// Shoots along one side of a spray.
const SHOOTS: f32 = 10.0;

/// The leaves of a spray. They grow around scattered shoots, each one turned, sized and coloured in its own way,
/// so that a crown shows overlapping clusters and no rows.
fn rosettes(c: vec2f, full: f32, facing: f32, seed: u32, width: f32) -> Cover {
    var best = Cover(0, 1, 0.5, vec2f(0.5), vec2f(0));
    let r = 2.0 * length(c);
    if (full <= 0.0 || r > 1.05) { return best; }
    let spread = unpack4x8unorm(seed);
    let turn = spread.x * 6.2831853;
    let across = vec2f(cos(turn), sin(turn));
    let middle = spread.zw * 9.0;
    let p = vec2f(dot(c, across), c.y * across.x - c.x * across.y) * SHOOTS + middle;
    let corner = vec2i(floor(p - vec2f(0.5)));
    // Single leaves blend into their cluster and clusters into the spray before they get smaller than a pixel.
    let far = smoothstep(0.01, 0.026, width);
    var top = -9.0;
    // With the detail of surfaces a second layer of shoots shows through the gaps of the first.
    let shoots = select(4, 8, view.air.w > 0.0 && far < 1.0);
    for (var i = 0; i < shoots; i++) {
        let below = i > 3;
        if (below && best.alpha > 0.99) { break; }
        let cell = corner + vec2i(i & 1, (i >> 1u) & 1);
        let k = bitcast<vec2u>(cell);
        let own = scrambled((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u) ^ seed ^ select(0u, 0xcb1ab31fu, below));
        let a = unpack4x8unorm(own);
        let at = vec2f(cell) + vec2f(0.25) + 0.5 * a.xy;
        let b = unpack4x8unorm(scrambled(own ^ 0x1f123bb5u));
        // Every shoot points its own way, so its leaves are seen more or less from the side.
        let side = b.w * 6.2831853;
        let axis = vec2f(cos(side), sin(side));
        let d = p - at + axis * (dot(p - at, axis) * (0.8 * a.w));
        let size = 0.64 + 0.12 * a.y;
        let away = length(d);
        let edge = 2.0 / SHOOTS * length(at - middle);
        // Whole shoots end the spray, and some of them are bare before the others.
        if (away > size || a.z > (1.0 - smoothstep(0.66, 0.88, edge)) * min(1.0, 1.6 * full * facing)) { continue; }
        let height = select(b.x, 0.3 * b.x - 0.3, below);
        var cover = 0.0;
        var shade = 0.5;
        var lean = 0.0;
        if (far < 1.0) {
            let angle = atan2(d.y, d.x) / 6.2831853 + a.x;
            // A wide ring of old leaves and a smaller one of young leaves above it.
            for (var ring = 0; ring < 2; ring++) {
                let count = 7.0 - 2.0 * f32(ring);
                let sector = floor((angle + 0.37 * f32(ring)) * count);
                let leaf = unpack4x8unorm(scrambled(own + u32(i32(sector) + 8 + 32 * ring) * 0x9e3779b9u));
                if (leaf.z > full * facing * 0.9) { continue; }
                let off = ((angle + 0.37 * f32(ring)) * count - sector - 0.5 - 0.7 * (leaf.y - 0.5)) * 6.2831853 / count;
                let reach = size * (1.0 - 0.42 * f32(ring)) * (0.55 + 0.45 * leaf.x);
                let along = (away * cos(off) - 0.56 * reach) / (0.46 * reach);
                let thick = 0.31 * reach;
                let across = away * sin(off) / thick;
                let form = 1.0 - along * along - abs(across) * (1.0 + 0.35 * along);
                let single = clamp(0.5 + form * thick / max(width * SHOOTS, 0.001), 0.0, 1.0);
                if (single > 0.5 || single > cover) {
                    cover = max(cover, single);
                    // Leaves are folded a little along their middle.
                    shade = 0.12 + 0.3 * leaf.w + 0.22 * along + 0.25 * f32(ring) + 0.09 * sign(across);
                    lean = leaf.w - 0.5;
                }
            }
        }
        if (far > 0.0) {
            let rim = size * (0.72 + 0.28 * a.x) * sqrt(min(1.0, 1.2 * full * facing));
            let soft = max(0.12, width * SHOOTS);
            cover = mix(cover, clamp(0.5 + (rim - away) / soft, 0.0, 1.0), far);
            shade = mix(shade, 0.35 + 0.3 * away / size, far);
        }
        if ((cover > 0.5 && height > top) || (top < -8.0 && cover > best.alpha)) {
            top = select(top, height, cover > 0.5);
            // Clusters that lie lower get less light.
            best = Cover(best.alpha, 1, shade + 0.55 * (height - 0.45), b.yz, (a.yx - vec2f(0.5)) * 0.9 + d * 0.5 + vec2f(lean) * 0.5);
        }
        best.alpha = max(best.alpha, cover);
    }
    let blend = smoothstep(0.1, 0.24, width);
    if (blend > 0.0) {
        // Uneven, so that a crown that loses its leaves thins out and does not vanish at once.
        let uneven = 0.75 * full + 0.9 * mottling(c * 4.0 + spread.zy * 37.0) * smoothstep(0.0, 0.3, full);
        let mass = clamp(uneven, 0.0, 1.0) * (1.0 - smoothstep(0.55, 0.95, r)) * facing;
        best = Cover(mix(best.alpha, mass, blend), 1, mix(best.shade, 0.5, blend), mix(best.hue, vec2f(0.5), blend), best.tilt * (1.0 - blend));
    }
    return best;
}

/// A line of a given thickness. One thinner than a pixel stays a pixel wide and gets fainter.
fn stroke(away: f32, thick: f32, width: f32, least: f32) -> f32 {
    let wide = max(thick, 0.6 * width);
    return clamp(0.5 + (wide - away) / max(width, 0.0005), 0.0, 1.0) * max(least, min(1.0, thick / wide));
}

/// The wood of a spray: a stem from the inner edge of the card with twigs on both sides, which fork once more.
fn twigCover(c: vec2f, seed: u32, width: f32) -> f32 {
    let own = unpack4x8unorm(scrambled(seed ^ 0x98b361c1u));
    let t = 0.5 - c.y;
    let s = c.x + (own.x - 0.5) * 0.55 * t * (1.0 - t) + 0.012 * sin(t * 17.0 + own.y * 6.0);
    // Without several samples only a cover of one half or more is drawn, so lines never get fainter than that.
    let least = mix(0.55, 0.52, smoothstep(0.02, 0.08, width));
    var best = stroke(abs(s), 0.011 * (1.1 - t), width, least) * step(t, 0.93);
    let side = select(0.0, 1.0, s > 0.0);
    let v = abs(s);
    // Twigs leave the stem at an angle and bend towards its tip.
    let u = (t - 0.95 * v - 0.5 * v * v + 0.02 * sin(v * 23.0 + own.z * 6.0)) * 6.5 + 0.5 * side + own.w;
    let cell = floor(u);
    let a = unpack4x8unorm(scrambled(seed + (u32(i32(cell) + 16) * 2u + u32(side)) * 0x9e3779b9u));
    let start = (cell + 0.5 - 0.5 * side - own.w) / 6.5;
    let long = (0.44 - 0.3 * max(start, 0.0)) * (0.55 + 0.45 * a.x);
    // From afar fewer twigs are drawn instead, or they would close to a solid shape.
    let rare = a.w < 0.75 * smoothstep(0.05, 0.22, width);
    if (rare || start < 0.04 || start > 0.92 || v > long) { return best; }
    let e = (u - cell - 0.32 - 0.36 * a.y) * 0.72 / 6.5;
    best = max(best, stroke(abs(e), 0.0055 * (1.15 - v / long), width, least));
    let w = abs(e);
    let fork = select(0.0, 1.0, e > 0.0);
    let g = (v * 1.4 - 0.9 * w) * 15.0 + 0.5 * fork + a.z;
    let b = unpack4x8unorm(scrambled(seed ^ (u32(i32(floor(g)) + 64) * 0x9e3779b9u + u32(i32(cell) + 16) * 0x8da6b343u + u32(fork))));
    if (w < (0.075 - 0.06 * v / long) * (0.4 + 0.6 * b.x)) {
        best = max(best, stroke(abs(fract(g) - 0.3 - 0.4 * b.y) * 0.74 / 15.0, 0.0026, width, 0.0));
    }
    return best;
}

fn leafColor(style: u32, base: vec3f, whole: vec2f, hue: vec2f, part: f32) -> vec3f {
    // Shoots turn a little earlier or later than their plant and to another shade.
    let plant = clamp(whole + (hue - vec2f(0.5)) * vec2f(0.5, 0.45) * cards[style].form.w, vec2f(0), vec2f(1));
    let own = base * mix(vec3f(1), mix(vec3f(0.74, 0.8, 0.7), vec3f(1.2, 1.12, 1.16), plant.x), cards[style].form.w);
    let growth = view.weather.seasons;
    // Without a season the colour stays, and between two seasons it lies between theirs.
    var color = own * max(vec3f(0), vec3f(1) + (cards[style].tint * growth).xyz - vec3f(dot(growth, vec4f(1))));
    // Each plant takes one of the turned colours.
    var aged = mix(cards[style].turned[0].xyz, cards[style].turned[1].xyz, smoothstep(0.35, 0.8, plant.x));
    aged = mix(aged, cards[style].turned[2].xyz, smoothstep(0.72, 0.95, plant.x));
    color = mix(color, aged, progress(style, cards[style].turning, plant));
    let accent = select(own * 0.35, cards[style].accent.xyz, cards[style].form.z > 0.0);
    if (u32(cards[style].form.x) == BLADES) {
        return mix(color * mix(0.45, 1.0, clamp(part, 0.0, 1.0)), accent, smoothstep(1.2, 1.7, part) * 0.8);
    }
    return mix(accent, color, part);
}

// The pixel centre can be outside a triangle that covers an MSAA sample.
// Do not let extrapolated negative light enter sqrt or the indirect buffer.
fn shadedLeaves(s: Surface, cover: Cover, interpolated: vec3f) -> Shaded {
    let crown = max(interpolated, vec3f(0));
    let tag = s.effect.w >> 3u;
    let kind = cover.part;
    let spray = cardShape(tag) == SPRAY;
    var color = leafColor(tag - CARDS, s.color, s.uv, cover.hue, kind) * mix(1.0, 0.68 + 0.64 * clamp(cover.shade, 0.0, 1.0), clamp(kind, 0.0, 1.0));
    if (cardShape(tag) == BLADES) { color *= 1.0 + 0.55 * view.weather.drift.w * gust(s.p.xy) * clamp(kind, 0.0, 1.0); }
    var bump = vec3f(cover.tilt, 0);
    if (!spray) { bump = 0.35 * vec3f(mottling(s.params * 9.0 + s.uv * 11.0), mottling(s.params.yx * 9.0 + 4.0), 0.0); }
    let n = normalize(s.n + bump);
    if ((s.effect.w & 4u) != 0u) {
        let laid = view.weather.surface.y * smoothstep(-0.1, 0.65, s.n.z + 0.7 * mottling(s.params * 6.0 + s.uv * 5.0));
        // Bare twigs hold only a little snow.
        color = mix(color, vec3f(0.8, 0.86, 0.94), laid * select(0.66, mix(0.3, 0.88, kind), spray));
    }
    color *= 1.0 - 0.25 * view.weather.surface.x;
    let l = view.sun.xyz;
    let ray = normalize(s.p - view.eye.xyz);
    let front = max(0.0, (dot(n, l) + 0.3) / 1.3);
    // Leaves glow where the sun stands behind them, in a wide soft lobe and a narrow bright one.
    let toward = clamp(dot(ray, l + 0.25 * n), 0.0, 1.0);
    let toward4 = toward * toward * toward * toward;
    let through = 0.24 * max(0.0, -dot(n, l)) + 0.5 * toward4 + 0.6 * toward4 * toward4 * toward4;
    var direct = vec3f(0);
    if (any(view.direct.xyz > vec3f(0))) {
        // Leaves deep in a crown still get some light from their neighbours.
        let sun = sunlight(s.p, n, n, false);
        let clouds = cloudShade(s.p);
        let most = mix(0.17, 1.0, crown.x);
        let open = min(sun * max(most, 1.0), most) * clouds;
        var behind = sun;
        // The leaves of the own crown let light through, but nothing beyond it does.
        if (crown.z > 0.0 && toward4 > 0.04 && sun < 1.0) { behind = max(sun, 0.6 * sunlight(s.p + l * (crown.z + 0.6), n, n, false)); }
        let shine = min(behind, sqrt(crown.x)) * clouds * clamp(kind, 0.0, 1.0);
        // Light that passes through a leaf takes on more of its colour.
        let filtered = color / max(dot(color, vec3f(0.3, 0.6, 0.1)), 0.001);
        direct = color / 3.141593 * surfaceSun() * (open * front + shine * through * filtered);
    }
    let ambient = mix(vec3f(0.14, 0.11, 0.08), vec3f(0.37, 0.45, 0.54), n.z * 0.5 + 0.5);
    var fill = surfaceSky(n) * crown.y;
    if (probeGrid.center.w > 0.0) { fill = probeFill(s.p, n, surfaceSky(n)) * crown.y; }
    let air = cameraAir(s.p,ray);
    return Shaded(direct, fill * color, localLight(s, n, 0.0, 0.0) , vec3f(0), color, air.w, air.rgb);
}

/// The shape behind a card tag.
fn cardShape(tag: u32) -> u32 { return u32(cards[tag - CARDS].form.x); }

/// Size of a pixel on the card in X. Y fades a spray that is seen from its edge.
fn leafWidth(s: Surface) -> vec2f {
    let across = cross(dpdx(s.p), dpdy(s.p));
    let facing = abs(dot(across, normalize(s.p - view.eye.xyz))) / max(length(across), 1e-12);
    let edge = select(smoothstep(0.08, 0.28, facing), 1.0, cardShape(s.effect.w >> 3u) == BLADES);
    return vec2f(max(length(dpdx(s.params)), length(dpdy(s.params))), edge);
}

/// Leaves have shaders of their own. The wood that they grow on is drawn like other models.
fn leafPixel(s: Surface, width: vec2f, crown: vec3f, seed: u32, soft: bool) -> vec4f {
    cutout(s);
    let tag = s.effect.w >> 3u;
    // Without several samples a leaf covers a pixel completely or not at all.
    let cover = leafCover(tag - CARDS, s.params, s.uv, seed, width.x, width.y);
    if (cover.alpha < select(leafThreshold(s.clip.xy), 0.04, soft)) { discard; }
    return vec4f(litColor(shadedLeaves(s, cover, crown)).rgb, select(1.0, cover.alpha, soft));
}

fn leafSplit(s: Surface, width: vec2f, crown: vec3f, seed: u32, soft: bool) -> Split {
    cutout(s);
    let tag = s.effect.w >> 3u;
    let cover = leafCover(tag - CARDS, s.params, s.uv, seed, width.x, width.y);
    if (cover.alpha < select(leafThreshold(s.clip.xy), 0.04, soft)) { discard; }
    let out = splitColor(s, true, shadedLeaves(s, cover, crown));
    return Split(vec4f(out.color.rgb, select(1.0, cover.alpha, soft)), out.surface);
}

@fragment fn shadeLeaves(s: Surface, @location(6) crown: vec3f, @location(7) @interpolate(flat) seed: u32) -> @location(0) vec4f {
    return leafPixel(s, leafWidth(s), crown, seed, false);
}

@fragment fn shadeSoftLeaves(s: Surface, @location(6) crown: vec3f, @location(7) @interpolate(flat) seed: u32) -> @location(0) vec4f {
    return leafPixel(s, leafWidth(s), crown, seed, true);
}

@fragment fn shadeSplitLeaves(s: Surface, @location(6) crown: vec3f, @location(7) @interpolate(flat) seed: u32) -> Split {
    return leafSplit(s, leafWidth(s), crown, seed, false);
}

@fragment fn shadeSplitSoftLeaves(s: Surface, @location(6) crown: vec3f, @location(7) @interpolate(flat) seed: u32) -> Split {
    return leafSplit(s, leafWidth(s), crown, seed, true);
}

struct Blade {
    @builtin(position) clip: vec4f,
    @location(0) color: vec3f,
    @location(1) p: vec3f,
    /// The colour without light, then which way it faces. Only indirect light reads them.
    @location(2) surface: vec4f,
}

/// Blades of grass and weeds. They are lit at their vertices, since a blade is only a few pixels wide.
/// `n` points across the blade, `params` holds the share of its height and the edge, and `effect` its reach,
/// a random number and half its width.
@vertex fn vsBlades(@location(0) p: vec3f, @location(1) n: vec2f,
                    @location(2) color: vec4f, @location(3) params: vec2f,
                    @location(4) effect: vec4u, @location(5) at: vec3f,
                    @location(6) scale: vec3f, @location(7) q: vec4f,
                    @location(8) tint: vec4u) -> Blade {
    let own = f32(effect.y) / 255.0;
    let away = distance(view.eye.xyz, at);
    // Every blade sinks into the ground at a distance of its own.
    let reach = f32(effect.x) * view.shelter.y * (0.62 + 0.38 * own);
    let snow = select(0.0, view.weather.surface.y, (effect.w & 4u) != 0u);
    let grown = 1.0 - smoothstep(0.7 * reach, reach, away);
    if (grown <= 0.0) { return Blade(vec4f(0, 0, 2, 1), vec3f(0), at, vec4f(0)); }
    let high = max(p.z * scale.z, 0.0) * grown * (1.0 - 0.45 * snow);
    let up = rotated(q, vec3f(0, 0, 1));
    let across = direction(n);
    var place = rotated(q, vec3f(p.xy * scale.xy, min(p.z * scale.z, 0.0) + high - 0.06 * (1.0 - grown))) + at;
    // Far blades get a little wider instead of thinner than a pixel.
    let half = f32(effect.z) * 0.001;
    let least = 0.45 * away / view.eye.w * smoothstep(0.0, 0.004, half);
    place += rotated(q, across) * (sign(params.y - 0.5) * max(0.0, least - half));
    let wind = view.weather.drift.w;
    if (wind > 0.0) {
        // Gusts run over the land and small waves over the patch. Each blade trembles on its own, and snow holds it down.
        let run = place.xy - view.extra.z * select(vec2f(2.4, 0.7),gustTravel()*0.5,view.grade.w>0.0);
        let push = 0.35 + 0.9 * gust(at.xy) + 0.35 * mottling(run * 0.8) + 0.12 * sin(view.extra.z * 3.7 + own * 21.0 + at.x);
        let lean = wind * push * high * params.x * (1.0 - 0.7 * snow);
        place += vec3f(windAxis() * lean, -0.4 * lean * lean / max(high, 0.05));
    }
    let random = unpack4x8unorm(scrambled((effect.y * 0x9e3779b9u) ^ bitcast<u32>(at.x) ^ (bitcast<u32>(at.y) << 7u)));
    let finish = tagOf(withOwnVariant(effect.w, 0u));
    let tag = family(finish);
    // The foot has the colour of the ground below it, with the same patches and season.
    var ground = linearColor(color.rgb * (vec3f(tint.xyz) / 65535.0));
    if (tag == 7u && view.look.y > 0.0) { ground *= groundPatches(finish, place.xy, 0.05).rgb; }
    if (tag == 7u || tag == 8u) { ground = seasonal(tag, place.xyz, ground); }
    let tip = params.x;
    var shade = ground * mix(vec3f(0.8), mix(vec3f(0.95, 1.05, 0.8), vec3f(1.75, 1.62, 1.25), random.x), tip);
    // Some blades are dry, more of them towards the winter.
    let dry = 0.1 + dot(view.weather.seasons, vec4f(0, 0.06, 0.26, 0.4));
    let grey = dot(ground, vec3f(0.3, 0.6, 0.1));
    shade = mix(shade, grey * vec3f(2.1, 1.55, 0.72), (0.25 + 0.6 * tip) * smoothstep(random.y - 0.08, random.y + 0.08, dry));
    shade *= 1.0 - 0.25 * view.weather.surface.x;
    shade = mix(shade, vec3f(0.8, 0.86, 0.94), snow * smoothstep(0.1, 0.75, tip + 0.5 * (random.z - 0.5)));
    // Blades shade each other near the ground. Sunk ones leave the ground as it is.
    let open = mix(1.0, mix(0.34, 1.0, smoothstep(0.0, 0.8, tip)), grown);
    // The ground tells which way they are lit, so that no blade shows a dark back.
    let normal = normalize(up + 0.45 * rotated(q, cross(across, vec3f(0, 0, 1))));
    let l = view.sun.xyz;
    let ray = normalize(place - view.eye.xyz);
    var direct = vec3f(0);
    if (any(view.direct.xyz > vec3f(0))) {
        let toward = clamp(dot(ray, l), 0.0, 1.0);
        let through = 0.55 * tip * toward * toward * toward * toward;
        direct = shade / 3.141593 * surfaceSun() * ((max(0.0, (dot(normal, l) + 0.2) / 1.2) + through) * open * sunlight(place, up, up, false) * cloudShade(place));
    }
    let ambient = mix(vec3f(0.14, 0.11, 0.08), vec3f(0.37, 0.45, 0.54), normal.z * 0.5 + 0.5);
    let around = aroundWalls(place, up);
    let fill = probeFill(place, normal, surfaceSky(normal)) * shade * open * around.a;
    let s = Surface(vec4f(0), place, normal, shade, vec2f(0.9, 0), vec4u(0), vec2f(0));
    let air = cameraAir(place, ray);
    let clear = air.w;
    let split = view.shelter.z > 0.0;
    let light = direct + around.rgb * shade * open + localLight(s, normal, 0.0, 0.0) + select(fill, vec3f(0), split);
    return Blade(view.vp * vec4f(place, 1), mix(air.rgb, light, clear), place, vec4f(shade * open * around.a * clear, normal.z * 0.5 + 0.5));
}

@fragment fn shadeBlades(b: Blade) -> @location(0) vec4f { return vec4f(b.color, 1); }

@fragment fn shadeSplitBlades(b: Blade) -> Split { return Split(vec4f(b.color, 1), b.surface); }

fn cutBlade(b: Blade) { cutout(Surface(b.clip, b.p, vec3f(0), vec3f(0), vec2f(0), vec4u(0), vec2f(0))); }

@fragment fn shadeBladesCut(b: Blade) -> @location(0) vec4f {
    cutBlade(b);
    return vec4f(b.color, 1);
}

@fragment fn shadeSplitBladesCut(b: Blade) -> Split {
    cutBlade(b);
    return Split(vec4f(b.color, 1), b.surface);
}

@vertex fn horizon(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((i<<1u)&2u), f32(i&2u));
    return vec4f(p*2.0-vec2f(1), 1, 1);
}

/// From the camera through a pixel, to the plane one metre ahead.
fn viewRay(pixel: vec2f) -> vec3f {
    let ndc = pixel * view.weather.drift.xy * vec2f(1, -1) + vec2f(-1, 1);
    let rows = transpose(view.vp);
    let shift = view.spotShadow.yz;
    let x = rows[0].xyz + shift.x * rows[3].xyz;
    let y = rows[1].xyz + shift.y * rows[3].xyz;
    return rows[3].xyz + x * ((ndc.x + shift.x) / dot(x, x)) + y * ((ndc.y + shift.y) / dot(y, y));
}

fn background(p: vec4f) -> vec4f {
    let ray = normalize(viewRay(p.xy));
    // Opaque geometry stores one. Its complement therefore resolves to the
    // visible share of the disc even through subpixel leaves and wires.
    if (view.grade.w > 0.0) {
        let sky = thinSky(ray);
        if (view.extra.w > 1.0) { return vec4f(sky.rgb,-1.0); }
        return vec4f(sky.rgb, select(1.0, 1.0 - sky.a, view.veil.w > 0.0));
    }
    // A later pass may add the clouds.
    let steps = select(40, 0, view.air.z > 0.0);
    let sky = skyLight(ray, select(view.eye.z, view.volume.y, view.extra.w > 0.0), steps, grain(p.xy));
    let signal = saturate(sky.a * view.display.w / 6.0);
    let color = mix(legacyAirColor(ray), sky.rgb, view.display.w);
    if (view.extra.w > 1.0) { return vec4f(color,-1.0); }
    return vec4f(color, select(1.0, 1.0 - signal, view.veil.w > 0.0));
}

@fragment fn skyColor(@builtin(position) p: vec4f) -> @location(0) vec4f {
    return background(p);
}

@fragment fn skySplit(@builtin(position) p: vec4f) -> Split {
    return Split(background(p), vec4f(0));
}

struct Drop {
    @builtin(position) clip: vec4f,
    @location(0) corner: vec2f,
    @location(1) @interpolate(flat) color: vec4f,
}

fn scrambled(value: u32) -> u32 {
    var h = (value ^ (value >> 16u)) * 0x7feb352du;
    h = (h ^ (h >> 15u)) * 0x846ca68bu;
    return h ^ (h >> 16u);
}

fn jitter(value: u32) -> f32 { return f32(scrambled(value) >> 8u) / 16777216.0; }

@vertex fn fall(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Drop {
    let air = view.weather;
    let side = air.field.z;
    let layers = air.field.w;
    let count = side * side * layers;
    let copies = u32(air.layer.z);
    let snow = index >= count * copies;
    let i = index % count;
    let copy = (index / count) % copies;
    let slot = vec3u(i % side, (i / side) % side, i / (side * side));
    // As a `let`, native wgpu 24 rejects it in a module with overrides.
    const stepSize = vec3f(3, 3, 5);
    let forward = vec3f(view.vp[0].w, view.vp[1].w, view.vp[2].w);
    let origin = view.eye.xyz + forward * view.lens.x;
    let cell = vec3i(floor(origin / stepSize)) + vec3i(slot)
             - vec3i(vec3u(side, side, layers) / 2u);
    let coords = bitcast<vec3u>(cell);
    let seed = select(air.field.x, air.field.y, snow) ^ (coords.x * 0x8da6b343u)
             ^ (coords.y * 0xd8163841u) ^ (coords.z * 0xcb1ab31fu) ^ (copy * 0x9e3779b9u);
    let amount = select(air.surface.z, air.surface.w, snow);
    let density = clamp((amount - jitter(seed)) * 12.0, 0.0, 1.0);
    let hidden = Drop(vec4f(0, 0, 2, 1), vec2f(0), vec4f(0));
    if (density == 0.0) { return hidden; }

    let rate = select(2.0, 0.25, snow);
    let fallProgress = fract(air.drift.z * rate + jitter(seed ^ 0x1f123bb5u));
    let offset = vec2f(jitter(seed ^ 0xe6a04c23u), jitter(seed ^ 0x98b361c1u));
    var wind = vec2f(air.drift.w * select(1.1, 2.4, snow), 0);
    if (view.grade.w > 0.0) { wind = wx.wind.xy / rate; }
    var center = (vec3f(cell) + vec3f(offset, 1.0 - fallProgress)) * stepSize;
    center += vec3f(wind * (fallProgress - 0.5), 0);
    if (snow) { center.y += 0.32 * sin((fallProgress + offset.x) * 6.2831853); }

    let d = distance(origin, center);
    let clip = view.vp * vec4f(center, 1);
    if (clip.w <= view.lens.x || d >= 25.0 || caught(center)) { return hidden; }
    let depthFade = smoothstep(0.0, 2.0, clip.w - view.lens.x) * (1.0 - smoothstep(18.0, 25.0, d));
    let fade = density * depthFade * smoothstep(0.0, 0.1, min(fallProgress, 1.0 - fallProgress));

    let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - vec2f(1);
    let pixel = air.drift.xy * clip.w;
    let width = clamp(view.eye.w * select(0.006, 0.026, snow) / clip.w, 0.7, 5.0);
    var along = vec2f(0, 1);
    var halfLength = width;
    if (!snow) {
        let velocity = view.vp * vec4f(vec3f(wind, -stepSize.z) * rate, 0);
        let speed = (velocity.xy - clip.xy * (velocity.w / clip.w)) / pixel;
        let magnitude = length(speed);
        if (magnitude > 0.001) { along = speed / magnitude; }
        halfLength += min(18.0, 0.009 * magnitude);
    }
    let delta = corner.x * width * vec2f(along.y, -along.x) + corner.y * halfLength * along;
    var light = vec3f(0.72, 0.84, 0.98) * (vec3f(0.15) + view.ambient.xyz);
    if (view.grade.w > 0.0) {
        light = 1.5 * skyIrradiance(vec3f(0,0,1)) + surfaceSun() * (0.075 * projectedSun(center));
    }
    return Drop(clip + vec4f(delta * pixel, 0, 0), corner,
        vec4f(light, fade * select(0.42, 0.91, snow)));
}

fn droplet(drop: Drop) -> vec4f {
    let mask = 1.0 - smoothstep(0.25, 1.0, dot(drop.corner, drop.corner));
    return vec4f(drop.color.xyz, drop.color.w * mask);
}

@fragment fn dropColor(drop: Drop) -> @location(0) vec4f {
    return droplet(drop);
}

@fragment fn dropSplit(drop: Drop) -> Split {
    let color = droplet(drop);
    return Split(color, vec4f(0, 0, 0, color.w));
}
