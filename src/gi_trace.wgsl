// Appended to world.wgsl. Turns the static scene into voxels, lights them and gathers their light in probes.

const VOXELS = vec3i(64, 64, 32);
/// Counters per voxel: fragments, colour, normal and radiance.
const COUNTERS = 10u;
/// Fragments of a surface that fills one side of a voxel, less some for its borders.
const FULL = 12.0;
const RAYS = 48;
/// The part of each update that is new. Fewer jumps when a light goes on, and more lag.
const BLEND = 0.25;
const PHASES = 4u;

@group(0) @binding(23) var<storage, read_write> counters: array<atomic<u32>>;
/// Colour, then how much of the light a voxel stops.
@group(0) @binding(24) var<storage, read_write> solid: array<u32>;
/// Normal, then radiance at night as a share of 8.
@group(0) @binding(25) var<storage, read_write> facing: array<vec2u>;
/// The light that a voxel sends out.
@group(0) @binding(26) var<storage, read_write> sent: array<vec4f>;
/// Mean and slopes of each probe in full precision, so that slow changes do not get stuck.
@group(0) @binding(27) var<storage, read_write> history: array<array<vec4f, 4>>;
@group(0) @binding(28) var newVolumes: texture_storage_3d<rgba16float, write>;

fn within(c: vec3i) -> bool { return all(c >= vec3i(0)) && all(c < VOXELS); }
fn voxelIndex(c: vec3i) -> u32 { return u32(c.x + VOXELS.x * (c.y + VOXELS.y * c.z)); }

fn widest(v: vec3f) -> u32 {
    if (v.z >= v.x && v.z >= v.y) { return 2u; }
    return select(0u, 1u, v.y > v.x);
}

/// The scene is drawn along each axis. Every surface counts in the view that shows most of it.
@fragment fn voxelize(s: Surface) {
    // Derivatives have to come before the first return.
    let size = footprint(s);
    let ray = abs(vec3f(view.vp[0].z, view.vp[1].z, view.vp[2].z));
    if (widest(abs(s.n)) != widest(ray) || ((s.effect.w >> 3u) & 56u) == CARDS) { return; }
    // Slightly behind the surface, so that one on the border of two voxels never switches between them.
    let c = vec3i(floor(s.p / probeGrid.shape.x - 0.25 * s.n)) - probeGrid.low.xyz;
    if (!within(c)) { return; }
    let material = shaded(s, true, size);
    let at = voxelIndex(c) * COUNTERS;
    let color = vec3u(clamp(material.albedo, vec3f(0), vec3f(1)) * 255.0 + 0.5);
    let normal = vec3u((s.n * 0.5 + 0.5) * 254.0 + 0.5);
    let glow = vec3u(clamp(material.glow, vec3f(0), vec3f(8)) * 128.0 + 0.5);
    atomicAdd(&counters[at], 1u);
    for (var i = 0u; i < 3u; i++) {
        atomicAdd(&counters[at + 1u + i], color[i]);
        atomicAdd(&counters[at + 4u + i], normal[i]);
        if (glow[i] > 0u) { atomicAdd(&counters[at + 7u + i], glow[i]); }
    }
}

fn counted(at: u32) -> vec3f {
    return vec3f(f32(atomicLoad(&counters[at])), f32(atomicLoad(&counters[at + 1u])), f32(atomicLoad(&counters[at + 2u])));
}

@compute @workgroup_size(64) fn settle(@builtin(global_invocation_id) id: vec3u) {
    let at = id.x * COUNTERS;
    let count = f32(atomicLoad(&counters[at]));
    if (count == 0.0) {
        solid[id.x] = 0u;
        return;
    }
    solid[id.x] = pack4x8unorm(vec4f(counted(at + 1u) / (255.0 * count), min(count / FULL, 1.0)));
    facing[id.x] = vec2u(pack4x8snorm(vec4f(counted(at + 4u) / (127.0 * count) - 1.0, 0)),
        pack4x8unorm(vec4f(counted(at + 7u) / (1024.0 * count), 0)));
}

/// A walk through all voxels along a ray, in voxels from the least corner.
struct Walk {
    c: vec3i,
    next: vec3f,
    each: vec3f,
    way: vec3i,
}

fn walk(origin: vec3f, d: vec3f) -> Walk {
    let away = select(d, vec3f(1e-6), abs(d) < vec3f(1e-6));
    // Probes stand on corners, so the direction decides which voxel comes first.
    let start = origin + away * 0.001;
    let c = floor(start);
    let each = 1.0 / abs(away);
    let ahead = select(start - c, c + 1.0 - start, away > vec3f(0));
    return Walk(vec3i(c), ahead * each, each, vec3i(sign(away)));
}

fn advance(w: ptr<function, Walk>) {
    let n = (*w).next;
    var axis = vec3f(0, 0, 1);
    if (n.x <= n.y && n.x <= n.z) { axis = vec3f(1, 0, 0); }
    else if (n.y <= n.z) { axis = vec3f(0, 1, 0); }
    (*w).c += vec3i(axis) * (*w).way;
    (*w).next += axis * (*w).each;
}

fn sunThrough(origin: vec3f) -> f32 {
    var w = walk(origin, view.sun.xyz);
    var open = 1.0;
    for (var i = 0; i < 160 && within(w.c); i++) {
        open *= 1.0 - unpack4x8unorm(solid[voxelIndex(w.c)]).a;
        if (open < 0.02) { return 0.0; }
        advance(&w);
    }
    return open;
}

fn plainFill(up: f32) -> vec3f {
    return surfaceSky(vec3f(0, 0, up));
}

@compute @workgroup_size(4, 4, 4) fn light(@builtin(global_invocation_id) id: vec3u) {
    let c = vec3i(id);
    let i = voxelIndex(c);
    let material = unpack4x8unorm(solid[i]);
    if (material.a == 0.0) { return; }
    let look = facing[i];
    // Both sides of a thin wall in one voxel leave a short normal, and such a voxel takes light from all sides.
    let n = unpack4x8snorm(look.x).xyz;
    let round = clamp(1.0 - length(n), 0.0, 1.0);
    let middle = vec3f(c) + 0.5;
    let p = (middle + n * 0.5 + vec3f(probeGrid.low.xyz)) * probeGrid.shape.x;
    var sum = vec3f(0);
    if (any(view.direct.xyz > vec3f(0))) {
        let toward = max(dot(n, view.sun.xyz), 0.0) + 0.25 * round;
        if (toward > 0.0) {
            sum = surfaceSun() * cloudShade(p) * (toward / 3.141593 * sunThrough(middle + n * 1.5 + view.sun.xyz * 0.5 * round));
        }
    }
    let plain = plainFill(n.z);
    let near = probeLight(p, n);
    sum += mix(plain, near.rgb, near.a);
    let lamps = localLight(Surface(vec4f(0), p, n, material.rgb, vec2f(1, 0), vec4u(0), vec2f(0)), n, 0.0, 0.0)
        + unpack4x8unorm(look.y).rgb * (8.0 * view.direct.w);
    sent[i] = vec4f(material.rgb * sum + lamps * probeGrid.shape.y, 0);
}

/// The sky that matches the plain fill of an open place.
fn skyAlong(z: f32) -> vec3f {
    if (view.grade.w > 0.0) { return skyIrradiance(vec3f(0, 0, z)); }
    return (vec3f(0.255, 0.28, 0.31) + vec3f(0.1725, 0.255, 0.345) * z) * view.ambient.xyz;
}

fn rayDirection(i: i32) -> vec3f {
    let z = 1.0 - (2.0 * f32(i) + 1.0) / f32(RAYS);
    let turn = 2.3999632 * f32(i);
    return vec3f(sqrt(1.0 - z * z) * vec2f(cos(turn), sin(turn)), z);
}

fn publish(at: vec3i, probe: array<vec4f, 4>) {
    var values = probe;
    for (var i = 0; i < 4; i++) {
        let first = i * PROBE_SLICES + 1;
        textureStore(newVolumes, vec3i(at.xy, first + at.z), values[i]);
        // The slices beyond both ends let the lookup blend across them.
        if (at.z == 0) { textureStore(newVolumes, vec3i(at.xy, first + PROBES.z), values[i]); }
        if (at.z == PROBES.z - 1) { textureStore(newVolumes, vec3i(at.xy, first - 1), values[i]); }
    }
}

/// Without any trust the first light on the voxels comes from the plain sky.
@compute @workgroup_size(4, 4, 4) fn forget(@builtin(global_invocation_id) id: vec3u) {
    publish(vec3i(id), array<vec4f, 4>());
}

@compute @workgroup_size(4, 4, 4) fn trace(@builtin(global_invocation_id) id: vec3u) {
    let place = vec3i(id);
    let cell = place + probeGrid.low.xyz / 2;
    let old = cell - probeGrid.before.xyz / 2;
    let fresh = probeGrid.before.w == 0 || any(old < vec3i(0)) || any(old >= PROBES);
    // Neighbours take turns, so that a change arrives evenly.
    if (!fresh && (u32(cell.x + 2 * cell.y + cell.z) + probeGrid.phase.x) % PHASES != 0u) { return; }
    var mean = vec3f(0);
    var red = vec3f(0);
    var green = vec3f(0);
    var blue = vec3f(0);
    var inside = 0.0;
    for (var ray = 0; ray < RAYS; ray++) {
        let d = rayDirection(ray);
        var w = walk(vec3f(place) * 2.0 + 1.0, d);
        var open = 1.0;
        var light = vec3f(0);
        for (var i = 0; i < 160 && within(w.c); i++) {
            let at = voxelIndex(w.c);
            let stops = unpack4x8unorm(solid[at]).a;
            if (stops > 0.0) {
                // The back of a surface means that the probe is inside something.
                if (dot(unpack4x8snorm(facing[at].x).xyz, d) > 0.1) { inside += open * stops; }
                else { light += open * stops * sent[at].rgb; }
                open *= 1.0 - stops;
                if (open < 0.02) { open = 0.0; break; }
            }
            advance(&w);
        }
        light += open * skyAlong(d.z);
        mean += light;
        red += light.r * d;
        green += light.g * d;
        blue += light.b * d;
    }
    let trust = 1.0 - smoothstep(0.1, 0.3, inside / f32(RAYS));
    let scale = trust / f32(RAYS);
    let found = array<vec4f, 4>(vec4f(mean * scale, trust), vec4f(3.0 * scale * red, 0),
        vec4f(3.0 * scale * green, 0), vec4f(3.0 * scale * blue, 0));
    let texel = cell & (PROBES - 1);
    let slot = u32(texel.x + PROBES.x * (texel.y + PROBES.y * texel.z));
    for (var i = 0; i < 4; i++) {
        history[slot][i] = mix(history[slot][i], found[i], select(BLEND, 1.0, fresh));
    }
    publish(texel, history[slot]);
}
