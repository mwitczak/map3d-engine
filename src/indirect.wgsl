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
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var depth: texture_depth_2d;
@group(0) @binding(3) var surface: texture_2d<f32>;
@group(0) @binding(4) var geometry: texture_2d<f32>;
@group(0) @binding(5) var radiance: texture_2d<f32>;
@group(0) @binding(6) var gathered: texture_2d<f32>;

const SLICES = 2;
const STEPS = 8;
const REACH = 24.0;
const WIDEST = 128.0;
const THICKNESS = 4.0;
const HALF_PI = 1.5707963;
override depthSamples: i32 = 1;

@vertex fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4f(p * 2.0 - vec2f(1), 0, 1);
}

fn full() -> vec2i { return vec2i(textureDimensions(hdr)); }

fn linearDepth(d: f32) -> f32 {
    if (d >= 1.0) { return 0.0; }
    return view.lens.x * view.lens.y / (view.lens.x + (1.0 - d) * (view.lens.y - view.lens.x));
}

fn distanceAt(p: vec2i) -> f32 {
    return linearDepth(textureLoad(depth, clamp(p, vec2i(0), full() - vec2i(1)), 0));
}

fn surfaceDepth(p: vec2i) -> vec2f {
    let z = distanceAt(p);
    var covered = select(0, 1, z > 0.0);
    var sameSurface = true;
    for (var i = 1; i < depthSamples; i++) {
        let other = linearDepth(textureLoad(depth, p, i));
        covered += select(0, 1, other > 0.0);
        sameSurface = sameSurface && abs(z - other) <= 0.05 + 1.5 * z / view.eye.w;
    }
    return vec2f(select(0.0, z, sameSurface), f32(covered) / f32(depthSamples));
}

fn place(p: vec2i, z: f32) -> vec3f {
    let size = 2.0 / view.weather.drift.xy;
    let center = 0.5 * size * (vec2f(1) - view.spotShadow.yz * vec2f(1, -1));
    return vec3f((vec2f(p) + vec2f(0.5) - center) * (z / view.eye.w), z);
}

fn normalAt(p: vec2i, z: f32) -> vec3f {
    let x = vec2i(1, 0);
    let y = vec2i(0, 1);
    let l = distanceAt(p - x);
    let r = distanceAt(p + x);
    let u = distanceAt(p - y);
    let d = distanceAt(p + y);
    let here = place(p, z);
    let left = here - place(p - x, l);
    let right = place(p + x, r) - here;
    let up = here - place(p - y, u);
    let down = place(p + y, d) - here;
    let last = full() - vec2i(1);
    let n = cross(select(right, left, p.x > 0 && (p.x == last.x || abs(left.z) < abs(right.z))),
                  select(down, up, p.y > 0 && (p.y == last.y || abs(up.z) < abs(down.z))));
    // A one-pixel leaf against sky can have four neighbours at the
    // eye-space origin. No plane can be fitted to two parallel vectors.
    let norm2 = dot(n,n);
    if (norm2 < 1e-20) { return vec3f(0,0,-1); }
    return -normalize(n);
}

struct IndirectSky {
    up: vec4f,
    side: vec4f,
    down: vec4f,
    beam: vec4f,
}
@group(0) @binding(39) var<uniform> hemisphere: IndirectSky;

fn fill(up: f32) -> vec3f {
    if (view.grade.w > 0.0) {
        let z = up * 2.0 - 1.0;
        return mix(hemisphere.side.rgb, select(hemisphere.down.rgb, hemisphere.up.rgb, z > 0.0), abs(z));
    }
    return mix(vec3f(0.14, 0.11, 0.08), vec3f(0.37, 0.45, 0.54), up) * view.ambient.xyz;
}

struct Prepared {
    @location(0) geometry: vec4f,
    @location(1) radiance: vec4f,
}

@fragment fn prepare(@builtin(position) at: vec4f) -> Prepared {
    let p = vec2i(at.xy) * 2;
    let z = surfaceDepth(p).x;
    if (z == 0.0) { return Prepared(vec4f(0), vec4f(0)); }
    let n = normalAt(p, z);
    var light = vec3f(0);
    var count = 0.0;
    for (var i = 0; i < 4; i++) {
        let q = min(p + vec2i(i & 1, i >> 1u), full() - vec2i(1));
        if (i != 0 && abs(surfaceDepth(q).x - z) > 0.05 + 3.0 * z / view.eye.w) { continue; }
        let s = textureLoad(surface, q, 0);
        light += textureLoad(hdr, q, 0).rgb + s.rgb * fillAt(q, z, n, s.a);
        count += 1.0;
    }
    return Prepared(vec4f(n, z), vec4f(light / count, 1));
}

fn order(p: vec2i) -> u32 {
    let x = vec2u(p) & vec2u(3);
    let y = x.x ^ x.y;
    return ((y & 1u) << 3u) | ((x.y & 1u) << 2u) | (y & 2u) | (x.y >> 1u);
}

fn share(angle: f32, n: f32, total: f32) -> f32 {
    let a = clamp(angle, n - HALF_PI, n + HALF_PI);
    let from_view = (cos(n) + 2.0 * a * sin(n) - cos(2.0 * a - n)) * 0.25 * sign(a);
    let low = n - HALF_PI;
    let start = (cos(n) + 2.0 * low * sin(n) + cos(n)) * 0.25;
    return clamp((from_view + start) / total, 0.0, 1.0);
}

fn below(count: u32) -> u32 {
    return select((1u << count) - 1u, 0xffffffffu, count >= 32u);
}

@fragment fn gather(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let p = vec2i(at.xy);
    let here = textureLoad(geometry, p, 0);
    if (here.w == 0.0) { return vec4f(0, 0, 0, 1); }
    let size = vec2i(textureDimensions(geometry));
    let origin = place(p * 2, here.w);
    let eye = -normalize(origin);
    let reach = min(REACH * view.eye.w * 0.5 / here.w, WIDEST);
    let k = order(p);
    let turn = (f32(k) + 0.5) / 16.0;
    let shift = (f32((k * 7u + 3u) & 15u) + 0.5) / 16.0;
    let dither = (f32((k * 11u + 5u) & 15u) + 0.5) / 16.0;
    var sum = vec4f(0);
    var weight = 0.0;
    for (var slice = 0; slice < SLICES; slice++) {
        let phi = 3.1415927 * (f32(slice) + turn) / f32(SLICES);
        let line = vec2f(cos(phi), sin(phi));
        let along = vec3f(line, 0) - eye * dot(vec3f(line, 0), eye);
        let axis = normalize(cross(along, eye));
        let flat_normal = here.xyz - axis * dot(here.xyz, axis);
        let len = length(flat_normal);
        if (len < 1e-4) { continue; }
        let n = sign(dot(along, flat_normal)) * acos(clamp(dot(flat_normal, eye) / len, -1.0, 1.0));
        let total = cos(n) + n * sin(n);
        var hidden = 0u;
        var light = vec3f(0);
        for (var side = -1.0; side < 2.0; side += 2.0) {
            for (var i = 0; i < STEPS; i++) {
                let t = (f32(i) + shift) / f32(STEPS);
                let q = p + vec2i(round(line * (side * max(t * t * reach, f32(i) + 1.0))));
                if (any(q < vec2i(0)) || any(q >= size)) { break; }
                let there = textureLoad(geometry, q, 0);
                if (there.w == 0.0) { continue; }
                let ray = place(q * 2, there.w) - origin;
                let behind = ray - eye * THICKNESS;
                let near = side * acos(clamp(dot(normalize(ray), eye), -1.0, 1.0));
                let far = side * acos(clamp(dot(normalize(behind), eye), -1.0, 1.0));
                let a = share(near, n, total);
                let b = share(far, n, total);
                let sectors = vec2u(vec2f(min(a, b), max(a, b)) * 32.0 + vec2f(dither));
                let fresh = below(sectors.y) & ~below(sectors.x) & ~hidden;
                hidden |= fresh;
                if (fresh != 0u && dot(there.xyz, ray) < 0.0) {
                    light += textureLoad(radiance, q, 0).rgb * f32(countOneBits(fresh));
                }
            }
        }
        sum += vec4f(light, f32(32u - countOneBits(hidden))) * (len * total / 32.0);
        weight += len * total;
    }
    return select(vec4f(0, 0, 0, 1), sum / weight, weight > 0.0);
}

@fragment fn compose(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let p = vec2i(at.xy);
    let direct = textureLoad(hdr, p, 0);
    let color = direct.rgb;
    let info = surfaceDepth(p);
    let z = info.x;
    if (info.y == 0.0) { return direct; }
    let s = textureLoad(surface, p, 0);
    if (z == 0.0) { return vec4f(color + s.rgb * fillAcross(p, s.a / info.y), direct.a); }
    let n = normalAt(p, z);
    let here = place(p, z);
    let last = vec2i(textureDimensions(gathered)) - vec2i(1);
    let corner = vec2i(floor((vec2f(p) - vec2f(0.5)) * 0.5)) - vec2i(1);
    let tolerance = 0.05 + 1.5 * z / view.eye.w;
    var sum = vec4f(0, 0, 0, 1) * 1e-4;
    var weight = 1e-4;
    for (var i = 0; i < 16; i++) {
        let q = clamp(corner + vec2i(i & 3, i >> 2u), vec2i(0), last);
        let there = textureLoad(geometry, q, 0);
        if (there.w == 0.0) { continue; }
        let gap = dot(n, place(q * 2, there.w) - here) / tolerance;
        let facing = max(dot(n, there.xyz), 0.0);
        let apart = (there.w - z) / (4.0 * tolerance);
        let w = exp(-gap * gap) * facing * facing + 0.05 * exp(-apart * apart);
        sum += textureLoad(gathered, q, 0) * w;
        weight += w;
    }
    let result = sum / weight;
    return vec4f(color + s.rgb * (fillAt(p, z, n, s.a) * result.w + result.rgb), direct.a);
}
