// Appended to world.wgsl, so that smoke stands in the same light and air as the scene.

@group(1) @binding(0) var sceneDepth: texture_depth_2d;

struct Puff {
    @builtin(position) clip: vec4f,
    @location(0) corner: vec2f,
    @location(1) color: vec3f,
    @location(2) @interpolate(flat) alpha: f32,
    /// Fade length in metres, whether the particle gives off light and its distance.
    @location(3) @interpolate(flat) look: vec3f,
}

/// Light on a small volume. It has no surface, so light from behind counts too.
fn puffLight(p: vec3f, n: vec3f, color: vec3f) -> vec3f {
    let s = Surface(vec4f(0), p, n, color, vec2f(1, 0), vec4u(0), vec2f(0));
    var light = localLight(s, n, 0.0, 0.0) + localLight(s, -n, 0.0, 0.0);
    light += probeFill(p, n, mix(vec3f(0.14, 0.11, 0.08), vec3f(0.37, 0.45, 0.54), n.z * 0.5 + 0.5) * view.ambient.xyz) * color;
    if (any(view.direct.xyz > vec3f(0))) {
        let facing = 0.5 + 0.5 * dot(n, view.sun.xyz);
        light += view.direct.xyz * color * (facing / 3.141593 * sunlight(p, vec3f(0), vec3f(0), false) * cloudShade(p));
    }
    return light;
}

@vertex fn vsParticle(@builtin(vertex_index) vertex: u32, @location(0) center: vec4f,
                      @location(1) color: vec4f, @location(2) look: vec2f) -> Puff {
    let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - vec2f(1);
    let rows = transpose(view.vp);
    let offset = normalize(rows[0].xyz) * corner.x + normalize(rows[1].xyz) * corner.y;
    let radius = center.w;
    let p = center.xyz + offset * radius;
    let clip = view.vp * vec4f(p, 1);
    let sight = view.eye.xyz - center.xyz;
    let through = visibilityThroughAir(center.xyz);
    var light = color.rgb * through;
    if (look.y == 0.0) {
        let n = normalize(offset + normalize(sight));
        light = mix(airColor(-normalize(sight)), puffLight(p, n, linearColor(color.rgb)), through);
    }
    // Fade out in front of the camera instead of being cut by the near plane.
    let near = clamp((clip.w - view.lens.x) / radius, 0.0, 1.0);
    return Puff(clip, corner, light, color.a * near, vec3f(look, clip.w));
}

/// Premultiplied colour. Coverage of zero adds the colour to what is behind it.
fn puff(p: Puff) -> vec4f {
    var amount = p.alpha * (1.0 - smoothstep(0.0, 1.0, dot(p.corner, p.corner)));
    if (p.look.x > 0.0) {
        let d = textureLoad(sceneDepth, vec2i(p.clip.xy), 0);
        let behind = view.lens.x * view.lens.y / (view.lens.x + (1.0 - d) * (view.lens.y - view.lens.x));
        amount *= clamp((behind - p.look.z) / p.look.x, 0.0, 1.0);
    }
    return vec4f(p.color * amount, select(amount, 0.0, p.look.y > 0.0));
}

@fragment fn particleColor(p: Puff) -> @location(0) vec4f {
    return puff(p);
}

@fragment fn particleSplit(p: Puff) -> Split {
    let color = puff(p);
    return Split(color, vec4f(0, 0, 0, color.a));
}
