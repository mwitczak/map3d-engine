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
    lights: array<LocalLight, 8>,
    weather: Weather,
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
    // The effect byte combines the night flag with independent wet and
    // snow permissions. Upright walls and slab undersides stay dry.
    let flags = s.effect.w;
    var material = s;
    if (any(view.weather.surface.xy > vec2f(0)) && (flags & 6u) != 0u) {
        let exposure = smoothstep(0.25, 0.85, s.n.z);
        let wet = select(0.0, exposure * view.weather.surface.x, (flags & 2u) != 0u);
        let snow = select(0.0, exposure * view.weather.surface.y, (flags & 4u) != 0u);
        material.color = mix(s.color * (1.0 - 0.38 * wet), vec3f(0.82, 0.88, 0.96), snow * 0.8);
        material.params = mix(vec2f(s.params.x * (1.0 - 0.77 * wet), s.params.y), vec2f(0.9, 0), snow);
    }
    let direct = directional(material, n);
    let ambient = mix(vec3f(0.14,0.11,0.08), vec3f(0.37,0.45,0.54), n.z*0.5+0.5);
    let glow = vec3f(s.effect.xyz) * (8.0 / 255.0) * select(1.0, view.direct.w, (flags & 1u) != 0u);
    let fill = ambient * view.ambient.xyz + localLight(s.p, n);
    let color = direct + fill * material.color + glow;
    let fog = view.weather.fog;
    if (fog.w == 0.0) { return vec4f(color, 1); }
    let transmission = exp(-fog.w * distance(view.eye.xyz, s.p));
    return vec4f(mix(fog.xyz, color, transmission), 1);
}

struct Drop {
    @builtin(position) clip: vec4f,
    @location(0) corner: vec2f,
    @location(1) @interpolate(flat) color: vec4f,
}

fn jitter(value: u32) -> f32 {
    var h = (value ^ (value >> 16u)) * 0x7feb352du;
    h = (h ^ (h >> 15u)) * 0x846ca68bu;
    return f32((h ^ (h >> 16u)) >> 8u) / 16777216.0;
}

// Particle positions depend only on world cells and time. Fade out at the
// edge of the visible field before recycling a cell.
@vertex fn fall(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Drop {
    let air = view.weather;
    let side = air.field.z;
    let layers = air.field.w;
    let count = side * side * layers;
    let snow = index >= count;
    let i = index % count;
    let slot = vec3u(i % side, (i / side) % side, i / (side * side));
    let stepSize = vec3f(3, 3, 5);
    // Centre the field on the near plane, even when it is farther from the
    // eye than the field radius. The projection's fourth row gives view depth.
    let forward = vec3f(view.vp[0].w, view.vp[1].w, view.vp[2].w);
    let origin = view.eye.xyz + forward * view.lens.x;
    let cell = vec3i(floor(origin / stepSize)) + vec3i(slot)
             - vec3i(vec3u(side, side, layers) / 2u);
    let coords = bitcast<vec3u>(cell);
    let seed = select(air.field.x, air.field.y, snow) ^ (coords.x * 0x8da6b343u)
             ^ (coords.y * 0xd8163841u) ^ (coords.z * 0xcb1ab31fu);
    let amount = select(air.surface.z, air.surface.w, snow);
    let density = clamp((amount - jitter(seed)) * 12.0, 0.0, 1.0);
    let hidden = Drop(vec4f(0, 0, 2, 1), vec2f(0), vec4f(0));
    if (density == 0.0) { return hidden; }

    let rate = select(2.0, 0.25, snow);
    let fallProgress = fract(air.drift.z * rate + jitter(seed ^ 0x1f123bb5u));
    let offset = vec2f(jitter(seed ^ 0xe6a04c23u), jitter(seed ^ 0x98b361c1u));
    let wind = air.drift.w * select(1.1, 2.4, snow);
    var center = (vec3f(cell) + vec3f(offset, 1.0 - fallProgress)) * stepSize;
    center.x += wind * (fallProgress - 0.5);
    if (snow) { center.y += 0.32 * sin((fallProgress + offset.x) * 6.2831853); }

    let d = distance(origin, center);
    let clip = view.vp * vec4f(center, 1);
    if (clip.w <= view.lens.x || d >= 25.0) { return hidden; }
    let depthFade = smoothstep(0.0, 2.0, clip.w - view.lens.x) * (1.0 - smoothstep(18.0, 25.0, d));
    let fade = density * depthFade * smoothstep(0.0, 0.1, min(fallProgress, 1.0 - fallProgress));

    // Project the fall velocity onto the image plane. A downward view
    // foreshortens streaks. Flakes keep a round footprint.
    let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - vec2f(1);
    let pixel = air.drift.xy * clip.w;
    let width = clamp(view.eye.w * select(0.006, 0.026, snow) / clip.w, 0.7, 5.0);
    var along = vec2f(0, 1);
    var halfLength = width;
    if (!snow) {
        let velocity = view.vp * vec4f(vec3f(wind, 0, -stepSize.z) * rate, 0);
        let speed = (velocity.xy - clip.xy * (velocity.w / clip.w)) / pixel;
        let magnitude = length(speed);
        if (magnitude > 0.001) { along = speed / magnitude; }
        halfLength += min(18.0, 0.009 * magnitude);
    }
    let delta = corner.x * width * vec2f(along.y, -along.x) + corner.y * halfLength * along;
    let light = vec3f(0.72, 0.84, 0.98) * (vec3f(0.15) + view.ambient.xyz);
    return Drop(clip + vec4f(delta * pixel, 0, 0), corner,
        vec4f(light, fade * select(0.42, 0.91, snow)));
}

@fragment fn dropColor(drop: Drop) -> @location(0) vec4f {
    let mask = 1.0 - smoothstep(0.25, 1.0, dot(drop.corner, drop.corner));
    return vec4f(drop.color.xyz, drop.color.w * mask);
}
