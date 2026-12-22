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
    lights: array<LocalLight, 16>,
    weather: Weather,
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var depth: texture_depth_2d;

@vertex fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((i<<1u)&2u), f32(i&2u));
    return vec4f(p*2.0-vec2f(1), 0, 1);
}
fn bound(p: vec2i) -> vec2i {
    return clamp(p, vec2i(0), vec2i(textureDimensions(hdr)) - vec2i(1));
}
fn distanceAt(p: vec2i) -> f32 {
    let d = textureLoad(depth, bound(p), 0);
    let near = view.lens.x;
    let far = view.lens.y;
    return near * far / (near + (1.0-d)*(far-near));
}

// Opposite taps cancel the first-order slope on flat ground.
fn ambientOcclusion(p: vec2i, z: f32) -> f32 {
    var occlusion = 0.0;
    let radius = clamp(view.eye.w / z, 2.0, 12.0);
    var dir = vec2f(1,0);
    for (var i = 0; i < 4; i++) {
        let o = vec2i(round(dir*radius));
        let a = z - distanceAt(p + o);
        let b = z - distanceAt(p - o);
        let weight = 1.0 - smoothstep(1.5, 5.0, max(abs(a),abs(b)));
        occlusion += weight * smoothstep(0.04, 0.85, a+b);
        dir = vec2f(dir.x-dir.y,dir.x+dir.y)*0.707107;
    }
    return 1.0 - 0.095*occlusion;
}

fn photo(p: vec2i) -> vec3f {
    let z = distanceAt(p);
    let y = f32(p.y) / f32(textureDimensions(hdr).y) - 0.5;
    let plane = view.lens.z * (1.0 + 0.28*y);
    let coc = view.lens.w * smoothstep(0.07, 0.85, abs(1.0 - plane/z));
    var sum = textureLoad(hdr, p, 0).rgb;
    var weight = 1.0;
    if (coc > 0.55) {
        // Uniform-area aperture. Keep foreground edges out of distant highlights.
        var dir = vec2f(1,0);
        for (var i = 0; i < 16; i++) {
            let r = sqrt((f32(i)+0.5)/16.0);
            let q = bound(p + vec2i(round(dir * r * coc)));
            let sampleZ = distanceAt(q);
            let w = smoothstep(0.76, 0.98, sampleZ/z);
            sum += textureLoad(hdr, q, 0).rgb * w;
            weight += w;
            dir = vec2f(-0.73737*dir.x - 0.67549*dir.y, 0.67549*dir.x - 0.73737*dir.y);
        }
    }
    let x = sum / weight * ambientOcclusion(p,z);
    return clamp(x*(2.51*x+vec3f(0.03))/(x*(2.43*x+vec3f(0.59))+vec3f(0.14)), vec3f(0), vec3f(1));
}

@fragment fn linearOutput(@builtin(position) p: vec4f) -> @location(0) vec4f {
    return vec4f(photo(vec2i(p.xy)),1);
}
@fragment fn encodedOutput(@builtin(position) p: vec4f) -> @location(0) vec4f {
    let c = photo(vec2i(p.xy));
    return vec4f(select(1.055*pow(c,vec3f(1.0/2.4))-vec3f(0.055),12.92*c,c<=vec3f(0.0031308)),1);
}
