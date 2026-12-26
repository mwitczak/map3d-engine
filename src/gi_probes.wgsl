// Appended to world.wgsl and indirect.wgsl. Looks up the light that reaches a place from all sides.

struct ProbeGrid {
    /// The least corner of the volume, in voxels.
    low: vec4i,
    /// The same corner at the last update. W is zero while there is no history.
    before: vec4i,
    /// The middle of the effect in metres, then its intensity. Zero turns it off.
    center: vec4f,
    /// Voxel size in metres and the strength of lamps and lit windows.
    shape: vec4f,
    /// Which share of the probes is due.
    phase: vec4u,
}
/// Probes stand two voxels apart. A place in the world always has the same texel, whatever
/// the volume around it does, so moving never shifts the light.
const PROBES = vec3i(32, 32, 16);

@group(0) @binding(17) var<uniform> probeGrid: ProbeGrid;
/// Four volumes, one above the other. The first holds light averaged over all directions, then the share of it that
/// can be trusted, and the others how the light of each channel grows along X, Y and Z.
@group(0) @binding(18) var probeVolumes: texture_3d<f32>;
@group(0) @binding(22) var probeWrap: sampler;
/// Slices of each volume in the texture: its own, with the last one again below and the first one again above.
/// So each volume repeats along Z as all of them do along X and Y.
const PROBE_SLICES: i32 = PROBES.z + 2;

fn probeVolume(at: vec3f, volume: f32) -> vec4f {
    let slice = 1.0 + at.z * f32(PROBES.z) + volume * f32(PROBE_SLICES);
    return textureSampleLevel(probeVolumes, probeWrap, vec3f(at.xy, slice / f32(4 * PROBE_SLICES)), 0.0);
}

/// Light on a surface from the probes around it. A tells whether any of them is in the open.
fn probeLight(p: vec3f, n: vec3f) -> vec4f {
    let voxel = probeGrid.shape.x;
    // A step away from the surface keeps the probes behind a wall out of it.
    let at = fract((p + n * (1.25 * voxel)) / (2.0 * voxel * vec3f(PROBES)));
    let mean = probeVolume(at, 0.0);
    let slope = vec3f(dot(probeVolume(at, 1.0).xyz, n), dot(probeVolume(at, 2.0).xyz, n), dot(probeVolume(at, 3.0).xyz, n));
    let light = max(mean.rgb + slope * (2.0 / 3.0), 0.2 * mean.rgb);
    return vec4f(light / max(mean.w, 0.0001), smoothstep(0.05, 0.4, mean.w));
}

/// How much the probes count at a place, before their intensity.
fn probeShare(p: vec3f) -> f32 {
    let away = (p - probeGrid.center.xyz) / probeGrid.shape.x;
    return (1.0 - smoothstep(18.0, 24.0, length(away.xy)))
        * smoothstep(-5.0, -2.0, away.z) * (1.0 - smoothstep(13.0, 17.0, away.z));
}

/// The even light on a surface: that of the probes near the middle and `plain` elsewhere.
fn probeFill(p: vec3f, n: vec3f, plain: vec3f) -> vec3f {
    if (probeGrid.center.w == 0.0) { return plain; }
    let share = probeShare(p);
    if (share <= 0.0) { return plain; }
    let light = probeLight(p, n);
    return mix(plain, light.rgb, share * light.a * probeGrid.center.w);
}
