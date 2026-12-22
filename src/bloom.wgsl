@group(0) @binding(0) var source: texture_2d<f32>;

@vertex fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((i<<1u)&2u), f32(i&2u));
    return vec4f(p*2.0-vec2f(1), 0, 1);
}

fn readAt(p: vec2i) -> vec3f {
    let last = vec2i(textureDimensions(source)) - vec2i(1);
    return textureLoad(source, clamp(p, vec2i(0), last), 0).rgb;
}

@fragment fn extract(@builtin(position) p: vec4f) -> @location(0) vec4f {
    let origin = 4 * vec2i(p.xy);
    var sum = vec3f(0);
    for (var y = 0; y < 4; y++) {
        for (var x = 0; x < 4; x++) {
            let color = readAt(origin + vec2i(x, y));
            let peak = max(color.r, max(color.g, color.b));
            let excess = max(0.0, peak - 0.7);
            sum += color * (excess / (0.7 + excess));
        }
    }
    return vec4f(sum / 16.0, 1);
}

@fragment fn spread(@builtin(position) p: vec4f) -> @location(0) vec4f {
    var sum = vec3f(0);
    for (var y = -2; y <= 2; y++) {
        for (var x = -2; x <= 2; x++) {
            let weight = f32((3-abs(x)) * (3-abs(y)));
            sum += readAt(vec2i(p.xy) + vec2i(x, y)) * weight;
        }
    }
    return vec4f(sum / 81.0, 1);
}
