struct LocalLight {
    position: vec4f,
    radiance: vec4f,
    forward: vec4f,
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
    lights: array<LocalLight, 8>,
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
    @location(5) @interpolate(flat) effect: vec4u,
}
@vertex fn shadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(p, 1);
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f,
              @location(2) color: vec3f, @location(3) params: vec2f,
              @location(4) effect: vec4u, @builtin(instance_index) moving: u32) -> Surface {
    return Surface(view.vp * vec4f(p, 1), p, n, pow(color, vec3f(2.2)), params, moving, effect);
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

// Local sources have finite range. A nonzero forward vector forms a beam
// in the actor's travel direction. Neither case adds a shadow map.
fn localLight(p: vec3f, n: vec3f) -> vec3f {
    var sum = vec3f(0);
    for (var i = 0u; i < u32(view.ambient.w); i++) {
        let lamp = view.lights[i];
        let ray = lamp.position.xyz - p;
        let d = max(length(ray), 0.001);
        let fade = max(0.0, 1.0 - d / max(0.001, lamp.position.w));
        let l = ray / d;
        var power = fade * fade;
        if (dot(lamp.forward.xyz, lamp.forward.xyz) > 0.5) {
            power *= smoothstep(0.76, 0.95, dot(-l, lamp.forward.xyz));
        }
        sum += lamp.radiance.xyz * (power * max(0.0, dot(n, l)));
    }
    return sum * view.direct.w;
}

// Cook-Torrance with GGX and Schlick Fresnel.
fn directional(s: Surface, n: vec3f) -> vec3f {
    if (all(view.direct.xyz == vec3f(0))) { return vec3f(0); }
    let l = view.sun.xyz;
    let v = normalize(view.eye.xyz - s.p);
    let halfDir = l + v;
    let h = select(vec3f(0), normalize(halfDir), dot(halfDir, halfDir) > 1e-10);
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
    return (diffuse + specular) * view.direct.xyz * nl * sunlight(s.p,n);
}

@fragment fn shade(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    // Clip only elevated scenery between the subject and eye. Keep actors and shadows intact.
    let area = view.cutaway;
    if (s.moving == 0u && area.w > 0.0 && s.p.z > area.z) {
        let axis = view.eye.xyz - area.xyz;
        let delta = s.p - area.xyz;
        let t = dot(delta, axis) / max(dot(axis, axis), 1e-8);
        if (t > 0.0 && t < 1.0 && length(delta - axis * t) < area.w) { discard; }
    }
    let n = select(-s.n, s.n, front);
    let direct = directional(s, n);
    let ambient = mix(vec3f(0.14,0.11,0.08), vec3f(0.37,0.45,0.54), n.z*0.5+0.5);
    let glow = vec3f(s.effect.xyz) * (8.0 / 255.0) * select(1.0, view.direct.w, s.effect.w == 1u);
    let fill = ambient * view.ambient.xyz + localLight(s.p, n);
    return vec4f(direct + fill * s.color + glow, 1);
}
