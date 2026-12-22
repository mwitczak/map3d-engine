struct View {
    vp: mat4x4f,
    lightVP: mat4x4f,
    eye: vec4f,
    sun: vec4f,
    lens: vec4f,
    cutaway: vec4f,
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var comparison: sampler_comparison;

struct Surface {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    @location(2) color: vec3f,
    @location(3) params: vec2f,
    @location(4) @interpolate(flat) moving: u32,
}
@vertex fn shadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(p, 1);
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n_metal: vec4f,
              @location(2) color_rough: vec4f,
              @builtin(instance_index) moving: u32) -> Surface {
    return Surface(
        view.vp * vec4f(p, 1), p, n_metal.xyz, color_rough.rgb,
        vec2f(color_rough.a, max(n_metal.w, 0.0)), moving,
    );
}

fn rotate_z(v: vec3f, yaw: f32) -> vec3f {
    let s = sin(yaw);
    let c = cos(yaw);
    return vec3f(v.x * c - v.y * s, v.x * s + v.y * c, v.z);
}

@vertex fn shadow_instanced(
    @location(0) p: vec3f,
    @location(3) at_yaw: vec4f,
    @location(4) scale_mov: vec4f,
) -> @builtin(position) vec4f {
    let world_p = rotate_z(p * scale_mov.xyz, at_yaw.w) + at_yaw.xyz;
    return view.lightVP * vec4f(world_p, 1);
}

@vertex fn vs_instanced(
    @location(0) p: vec3f,
    @location(1) n_metal: vec4f,
    @location(2) color_rough: vec4f,
    @location(3) at_yaw: vec4f,
    @location(4) scale_mov: vec4f,
    @location(5) tint: vec4f,
) -> Surface {
    let world_p = rotate_z(p * scale_mov.xyz, at_yaw.w) + at_yaw.xyz;
    let world_n = normalize(rotate_z(n_metal.xyz / scale_mov.xyz, at_yaw.w));
    let moving = select(0u, 1u, scale_mov.w > 0.5);
    return Surface(
        view.vp * vec4f(world_p, 1), world_p, world_n, color_rough.rgb * tint.rgb,
        vec2f(color_rough.a, max(n_metal.w, 0.0)), moving,
    );
}

fn sunlight(p: vec3f, n: vec3f) -> f32 {
    let light = view.lightVP * vec4f(p + n * view.sun.w, 1);
    let uv = light.xy * vec2f(0.5,-0.5) + vec2f(0.5);
    let coverage = textureSampleCompareLevel(shadowMap, comparison, uv, light.z - 0.00015);
    let edge = max(abs(light.x), abs(light.y));
    return mix(coverage, 1.0, smoothstep(0.9, 1.0, edge));
}

fn visibility(nd: f32, k: f32) -> f32 {
    return nd / (nd * (1.0 - k) + k);
}

// Cook-Torrance with GGX, Schlick Fresnel and a hemispherical sky.
fn shade_surface(s: Surface, front: bool) -> vec4f {
    let n = select(-s.n, s.n, front);
    let l = view.sun.xyz;
    let v = normalize(view.eye.xyz - s.p);
    let h = normalize(l + v);
    let nl = max(dot(n,l), 0.0);
    let nv = max(dot(n,v), 0.001);
    let nh = clamp(dot(n,h), 0.0, 1.0);
    let hv = clamp(dot(h,v), 0.0, 1.0);
    let r = max(0.16, s.params.x);
    let metal = s.params.y;
    let a2 = r*r*r*r;
    let denom = nh*nh*(a2 - 1.0) + 1.0;
    let distribution = a2 / (3.141593 * denom * denom);
    let k = (r+1.0)*(r+1.0)*0.125;
    let masking = visibility(nl,k) * visibility(nv,k);
    let f0 = mix(vec3f(0.04), s.color, metal);
    let f = f0 + (vec3f(1) - f0) * pow(1.0 - hv, 5.0);
    let specular = distribution * masking * f / max(4.0*nl*nv, 0.001);
    let diffuse = (vec3f(1) - f) * (1.0 - metal) * s.color / 3.141593;
    let direct = (diffuse + specular) * vec3f(4.7,4.35,3.8) * nl * sunlight(s.p,n);
    let ambient = mix(vec3f(0.14,0.11,0.08), vec3f(0.37,0.45,0.54), n.z*0.5+0.5);
    return vec4f(direct + ambient * s.color, 1);
}

// Default fragment entry point omits discard so early depth testing stays enabled.
@fragment fn shade(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    return shade_surface(s, front);
}

// Cutaway variant clips only elevated scenery between the subject and eye.
@fragment fn shade_cutaway(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let area = view.cutaway;
    if (s.moving == 0u && area.w > 0.0 && s.p.z > area.z) {
        let axis = view.eye.xyz - area.xyz;
        let delta = s.p - area.xyz;
        let t = dot(delta, axis) / max(dot(axis, axis), 1e-8);
        if (t > 0.0 && t < 1.0 && length(delta - axis * t) < area.w) { discard; }
    }
    return shade_surface(s, front);
}
