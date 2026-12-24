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
/// Light averaged over all directions, then the share of it that can be trusted.
@group(0) @binding(18) var probeMean: texture_3d<f32>;
/// How the light of each channel grows along X, Y and Z.
@group(0) @binding(19) var probeRed: texture_3d<f32>;
@group(0) @binding(20) var probeGreen: texture_3d<f32>;
@group(0) @binding(21) var probeBlue: texture_3d<f32>;
@group(0) @binding(22) var probeWrap: sampler;

/// Light on a surface from the probes around it. A tells whether any of them is in the open.
fn probeLight(p: vec3f, n: vec3f) -> vec4f {
    let voxel = probeGrid.shape.x;
    // A step away from the surface keeps the probes behind a wall out of it.
    let at = fract((p + n * (1.25 * voxel)) / (2.0 * voxel * vec3f(PROBES)));
    let mean = textureSampleLevel(probeMean, probeWrap, at, 0.0);
    let slope = vec3f(
        dot(textureSampleLevel(probeRed, probeWrap, at, 0.0).xyz, n),
        dot(textureSampleLevel(probeGreen, probeWrap, at, 0.0).xyz, n),
        dot(textureSampleLevel(probeBlue, probeWrap, at, 0.0).xyz, n));
    let light = max(mean.rgb + slope * (2.0 / 3.0), 0.2 * mean.rgb);
    return vec4f(light / max(mean.w, 0.0001), smoothstep(0.05, 0.4, mean.w));
}

/// The even light on a surface: that of the probes near the middle and `plain` elsewhere.
fn probeFill(p: vec3f, n: vec3f, plain: vec3f) -> vec3f {
    if (probeGrid.center.w == 0.0) { return plain; }
    let away = (p - probeGrid.center.xyz) / probeGrid.shape.x;
    let share = (1.0 - smoothstep(18.0, 24.0, length(away.xy)))
        * smoothstep(-5.0, -2.0, away.z) * (1.0 - smoothstep(13.0, 17.0, away.z));
    if (share <= 0.0) { return plain; }
    let light = probeLight(p, n);
    return mix(plain, light.rgb, share * light.a * probeGrid.center.w);
}
