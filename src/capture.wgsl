// One writer per output pixel. Keep the unexposed mean and luminance M2
// together so that temporal sampling costs a fixed 16 bytes per pixel.
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> moments: array<vec4f>;
@group(0) @binding(2) var<uniform> sampleNumber: u32;

@compute @workgroup_size(8, 8)
fn accumulate(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(scene);
    if (any(id.xy >= size)) { return; }
    let i = id.y * size.x + id.x;
    let color = textureLoad(scene, vec2i(id.xy), 0).rgb;
    if (sampleNumber == 1u) {
        moments[i] = vec4f(color, 0);
        return;
    }
    let old = moments[i];
    let delta = color - old.rgb;
    let mean = old.rgb + delta / f32(sampleNumber);
    let y = vec3f(0.2126, 0.7152, 0.0722);
    moments[i] = vec4f(mean, old.w + dot(y, delta) * dot(y, color - mean));
}

// A separate read-only binding permits a fragment pass to reuse the HDR
// sample target. Bloom and the ordinary lens can then read the finished mean.
@group(0) @binding(3) var<storage, read> finished: array<vec4f>;
@group(0) @binding(4) var<uniform> resolveInfo: vec2u;

@vertex fn triangle(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u), 0, 1);
}

@fragment fn resolveMean(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    return vec4f(finished[u32(pixel.y) * resolveInfo.y + u32(pixel.x)].rgb, 1);
}
