// Appended to lens.wgsl. Average projected equal-area samples of the *source*,
// never the surrounding halo, reflections, bloom or other bright objects.
@group(0) @binding(12) var<storage, read_write> visibility: vec4f;
var<workgroup> taps: array<f32, 32>;

@compute @workgroup_size(32)
fn measureSun(@builtin(local_invocation_index) i: u32) {
    let sun = view.sun.xyz;
    let axis = select(vec3f(0,0,1), vec3f(0,1,0), abs(sun.z) > 0.9);
    let tangent = normalize(cross(sun, axis));
    let phi = f32(i) * 2.39996323;
    let radius = view.disc.x * sqrt((f32(i) + 0.5) / 32.0);
    let ray = sun + radius * (cos(phi) * tangent + sin(phi) * cross(sun, tangent));
    let clip = view.vp * vec4f(ray, 0);
    var value = 0.0;
    if (clip.w > max(abs(clip.x), abs(clip.y))) {
        let uv = clip.xy / clip.w * vec2f(0.5, -0.5) + 0.5;
        let a = textureSampleLevel(hdr, linearClamp, uv, 0.0).a;
        value = select(a, 1.0 - a, view.disc.y > 0.0);
    }
    taps[i] = saturate(value);
    workgroupBarrier();
    for (var n = 16u; n > 0u; n >>= 1u) {
        if (i < n) { taps[i] += taps[i+n]; }
        workgroupBarrier();
    }
    if (i == 0u) {
        let current = taps[0] / 32.0;
        var result = current;
        if (view.disc.w > 1.0) {
            // A photograph has its own running mean over the jittered views.
            result = visibility.x + (current - visibility.x) / view.disc.w;
        } else if (view.disc.w == 0.0 && view.disc.z < 1.0) {
            // Closing is immediate. A paused edit can change the occluder.
            if (view.disc.z == 0.0) {
                if (visibility.y == current) { result = visibility.x; }
            } else if (current > visibility.x) {
                result = mix(visibility.x, current, view.disc.z);
            }
        }
        visibility = vec4f(result, current, 0, 0);
    }
}
