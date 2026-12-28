struct ProbeGrid {
    low: vec4i,
    before: vec4i,
    center: vec4f,
    shape: vec4f,
    phase: vec4u,
}
const PROBES = vec3i(32, 32, 16);

@group(0) @binding(17) var<uniform> probeGrid: ProbeGrid;
@group(0) @binding(18) var probeVolumes: texture_3d<f32>;
@group(0) @binding(22) var probeWrap: sampler;
const PROBE_SLICES: i32 = PROBES.z + 2;

fn probeVolume(at: vec3f, volume: f32) -> vec4f {
    let slice = 1.0 + at.z * f32(PROBES.z) + volume * f32(PROBE_SLICES);
    return textureSampleLevel(probeVolumes, probeWrap, vec3f(at.xy, slice / f32(4 * PROBE_SLICES)), 0.0);
}

fn probeLight(p: vec3f, n: vec3f) -> vec4f {
    let voxel = probeGrid.shape.x;
    let at = fract((p + n * (1.25 * voxel)) / (2.0 * voxel * vec3f(PROBES)));
    let mean = probeVolume(at, 0.0);
    let slope = vec3f(dot(probeVolume(at, 1.0).xyz, n), dot(probeVolume(at, 2.0).xyz, n), dot(probeVolume(at, 3.0).xyz, n));
    let light = max(mean.rgb + slope * (2.0 / 3.0), 0.2 * mean.rgb);
    return vec4f(light / max(mean.w, 0.0001), smoothstep(0.05, 0.4, mean.w));
}

fn probeShare(p: vec3f) -> f32 {
    let away = (p - probeGrid.center.xyz) / probeGrid.shape.x;
    return (1.0 - smoothstep(18.0, 24.0, length(away.xy)))
        * smoothstep(-5.0, -2.0, away.z) * (1.0 - smoothstep(13.0, 17.0, away.z));
}

fn probeFill(p: vec3f, n: vec3f, plain: vec3f) -> vec3f {
    if (probeGrid.center.w == 0.0) { return plain; }
    let share = probeShare(p);
    if (share <= 0.0) { return plain; }
    let light = probeLight(p, n);
    return mix(plain, light.rgb, share * light.a * probeGrid.center.w);
}
