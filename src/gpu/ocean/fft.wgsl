const N = 128u;
const HALF_N = 64u;
@group(0) @binding(0) var<uniform> ocean: OceanData;
@group(0) @binding(1) var<storage, read> modes: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> rows: array<vec4f>;
@group(0) @binding(3) var displaced: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(4) var field: texture_2d_array<f32>;
@group(0) @binding(5) var slopes: texture_storage_2d_array<rgba16float, write>;
var<workgroup> line: array<vec4f, N>;

fn times(a: vec2f, b: vec2f) -> vec2f {
    return a * b.x + vec2f(-a.y, a.x) * b.y;
}

fn evolve(i: vec2u, layer: u32) -> vec4f {
    let base = layer * N * N;
    let j = (vec2u(N) - i) % vec2u(N);
    let a = modes[base + i.y*N + i.x];
    let b = modes[base + j.y*N + j.x];
    if (a.z == 0.0) { return vec4f(0); }
    let sea = ocean.waves[(max(1u,layer) - 1u) / 4u];
    let omega = select(sea.shape.x, 1.0, layer == 0u) * a.z;
    let blocks = floor(ocean.surface.w / 128.0);
    let turns = omega * (ocean.surface.w - blocks*128.0)
        + 6.28318531 * blocks * fract(omega * (128.0/6.28318531));
    let phase = turns - 6.28318531 * round(turns * (1.0/6.28318531));
    let rotation = vec2f(cos(phase), -sin(phase));
    let conjugate = vec2f(1, -1);
    let forward = times(a.xy, rotation);
    let back = times(b.xy, rotation) * conjugate;
    let h = forward + back;
    if (layer == 0u) { return vec4f(h, vec2f(0)); }
    let lag = vec2f(cos(a.w), sin(a.w));
    let old = times(forward, lag) + times(back, lag * conjugate);
    let k = normalize(vec2f(i) - select(vec2f(0), vec2f(f32(N)), i >= vec2u(HALF_N)));
    let xy = times(vec2f(-k.y, k.x), h) * sea.shape.z;
    return sea.wind.w * vec4f(h + vec2f(-old.y, old.x), xy);
}

fn inverse(lane: u32, a: vec4f, b: vec4f) {
    line[reverseBits(2u*lane) >> 25u] = a;
    line[reverseBits(2u*lane + 1u) >> 25u] = b;
    workgroupBarrier();
    for (var stride = 1u; stride < N; stride *= 2u) {
        let local = lane % stride;
        let lo = 2u*lane - local;
        let angle = 3.14159265 * f32(local) / f32(stride);
        let x = line[lo];
        let y = line[lo + stride];
        let t = y * cos(angle) + vec4f(-y.y, y.x, -y.w, y.z) * sin(angle);
        line[lo] = x + t;
        line[lo + stride] = x - t;
        workgroupBarrier();
    }
}

@compute @workgroup_size(64)
fn horizontal(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) lane: u32) {
    let i = lane * 2u;
    let offset = g.y*N*N + g.x*N;
    inverse(lane, evolve(vec2u(i, g.x), g.y), evolve(vec2u(i+1u, g.x), g.y));
    rows[offset + i] = line[i];
    rows[offset + i + 1u] = line[i+1u];
}

@compute @workgroup_size(64)
fn vertical(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) lane: u32) {
    let i = lane * 2u;
    let offset = g.y*N*N + i*N + g.x;
    inverse(lane, rows[offset], rows[offset + N]);
    textureStore(displaced, vec2u(g.x, i), g.y, line[i].zwxy);
    textureStore(displaced, vec2u(g.x, i+1u), g.y, line[i+1u].zwxy);
}

fn neighbour(p: vec2i, layer: i32) -> vec4f {
    return textureLoad(field, p & vec2i(i32(N)-1), layer, 0);
}

fn frontArea(p: vec2i, i: i32, sea: WaveField, pair: vec2f, compression: f32) -> f32 {
    let scale = 0.5 * f32(N) / sea.span.x;
    let x = (neighbour(p + vec2i(1,0), i).xy - neighbour(p - vec2i(1,0), i).xy) * scale;
    let y = (neighbour(p + vec2i(0,1), i).xy - neighbour(p - vec2i(0,1), i).xy) * scale;
    let loss = 1.0 - ((1.0+x.x)*(1.0+y.y) - x.y*y.x);
    let crest = (neighbour(p,i).zw + pair) / max(0.0001,sea.wind.w);
    let amount = crestFoam(crest,loss+compression,sea.wind.z).x;
    return amount * (0.57 + 0.25*amount);
}

@compute @workgroup_size(8, 8)
fn differentiate(@builtin(global_invocation_id) id: vec3u) {
    let p = vec2i(id.xy);
    let i = i32(id.z);
    let band = max(1u,id.z) - 1u;
    let sea = ocean.waves[band / 4u];
    let j = band % 4u;
    let layer = select(slopeBase(band / 4u) + j, 0u, id.z == 0u);
    let span = select(sea.span[j],ocean.loss.w,id.z == 0u);
    let scale = 0.5 * f32(N) / span;
    let east = neighbour(p + vec2i(1,0), i);
    let west = neighbour(p - vec2i(1,0), i);
    let x = (east.xyz - west.xyz) * scale;
    let y = (neighbour(p + vec2i(0,1), i).xyz - neighbour(p - vec2i(0,1), i).xyz) * scale;
    let area = cross(vec3f(1,0,0) + x, vec3f(0,1,0) + y);
    let slope = clamp(-area.xy / max(area.z, 0.45), vec2f(-1.5), vec2f(1.5));
    let compression = 1.0 - area.z;
    if (id.z != 0u && j < 2u) {
        let pair = textureLoad(field, p, i, 0).zw;
        let height = max(0.0001, sea.wind.w);
        let front = vec2f(0.5*(west.x-east.x)/sea.shape.z, pair.y-0.5*(west.w+east.w));
        let gain = select(sea.breaking.xy, sea.breaking.zw, j == 1u);
        let signal = (front + sea.foam.z*pair) * gain / height;
        let mask = smoothstep(vec2f(sea.foam.x-sea.foam.y), vec2f(sea.foam.x+sea.foam.y), signal);
        let trail = 0.12 + 0.22*saturate((sea.wind.z-11.0)/21.0);
        let cover = select(0.0, mix(mask.x, mask.y, trail), sea.wind.z > 0.0 && sea.wind.w > 0.0);
        if (j == 0u) {
            let crest = pair / height;
            let surf = smoothstep(0.15, 0.52, crest.x + 0.46*crest.y + 0.62*compression);
            textureStore(slopes, p, layer + 4u, vec4f(crest, cover, surf));
        } else {
            let areaMean = frontArea(p,i-1,sea,pair,compression);
            textureStore(slopes, p, layer + 4u, vec4f(pair/height, compression, areaMean));
            textureStore(slopes, p, layer, vec4f(slope, dot(slope, slope), cover));
            return;
        }
    }
    textureStore(slopes, p, layer, vec4f(slope, dot(slope, slope), compression));
}

@compute @workgroup_size(8, 8)
fn reduce(@builtin(global_invocation_id) id: vec3u) {
    if any(id.xy >= textureDimensions(slopes)) { return; }
    let p = vec2i(2u * id.xy);
    let i = i32(id.z);
    let sum = textureLoad(field, p, i, 0) + textureLoad(field, p + vec2i(1,0), i, 0)
        + textureLoad(field, p + vec2i(0,1), i, 0) + textureLoad(field, p + vec2i(1,1), i, 0);
    textureStore(slopes, id.xy, id.z, 0.25 * sum);
}
