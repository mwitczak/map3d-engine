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
    @location(6) uv: vec2f,
}
@vertex fn shadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(p, 1);
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f,
              @location(2) color: vec3f, @location(3) params: vec2f,
              @location(4) effect: vec4u, @builtin(instance_index) moving: u32) -> Surface {
    let uv = vec2f(f32((effect.w >> 3u) & 1u), f32((effect.w >> 4u) & 1u));
    return Surface(view.vp * vec4f(p, 1), p, n, pow(color, vec3f(2.2)), params, moving, effect, uv);
}

fn sunlight(p: vec3f, n: vec3f) -> f32 {
    let light = view.lightVP * vec4f(p + n * view.sun.w, 1);
    let uv = light.xy * vec2f(0.5,-0.5) + vec2f(0.5);
    let edge = max(abs(light.x), abs(light.y));
    if (edge >= 1.0) { return 1.0; }
    let texel = 1.0 / f32(textureDimensions(shadowMap).x);
    let z = light.z - 0.00015;
    let a = vec2f(0.82, 0.36) * texel;
    let b = vec2f(-a.y, a.x);
    let coverage = 0.25 * (
        textureSampleCompareLevel(shadowMap, comparison, uv - a, z) +
        textureSampleCompareLevel(shadowMap, comparison, uv + a, z) +
        textureSampleCompareLevel(shadowMap, comparison, uv - b, z) +
        textureSampleCompareLevel(shadowMap, comparison, uv + b, z));
    return mix(coverage, 1.0, smoothstep(0.9, 1.0, edge));
}

fn visibility(nd: f32, k: f32) -> f32 {
    return nd / (nd * (1.0 - k) + k);
}

// Local sources have finite range. A nonzero forward vector forms a beam
// in the actor's travel direction. Neither case adds a shadow map.
fn localLight(s: Surface, n: vec3f, wet: f32) -> vec3f {
    if (view.ambient.w == 0.0) { return vec3f(0); }
    var sum = vec3f(0);
    let eye = normalize(view.eye.xyz - s.p);
    for (var i = 0u; i < u32(view.ambient.w); i++) {
        let lamp = view.lights[i];
        let ray = lamp.position.xyz - s.p;
        let distance2 = dot(ray, ray);
        if (distance2 >= lamp.position.w * lamp.position.w) { continue; }
        let d = max(sqrt(distance2), 0.001);
        let fade = max(0.0, 1.0 - d / max(0.001, lamp.position.w));
        let l = ray / d;
        var power = fade * fade;
        if (lamp.forward.w > 0.5) {
            power *= smoothstep(0.22, 0.81, l.z);
        } else if (dot(lamp.forward.xyz, lamp.forward.xyz) > 0.5) {
            power *= smoothstep(0.76, 0.95, dot(-l, lamp.forward.xyz));
        }
        let cosine = max(0.0, dot(n, l));
        var highlight = 0.0;
        if (wet > 0.0 && cosine > 0.0) {
            let alignment = clamp(dot(reflect(-l, n), eye), 0.0, 1.0);
            highlight = wet * 0.32 * pow(alignment, 26.0);
        }
        sum += lamp.radiance.xyz * (power * cosine) * (s.color + vec3f(highlight));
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

fn cellNoise(cell: vec2f) -> f32 {
    let k = bitcast<vec2u>(vec2i(cell));
    return jitter((k.x * 0x8da6b343u) ^ (k.y * 0xd8163841u)) - 0.5;
}

fn mottling(p: vec2f) -> f32 {
    let cell = floor(p);
    let f = smoothstep(vec2f(0), vec2f(1), fract(p));
    let a = mix(cellNoise(cell), cellNoise(cell + vec2f(1,0)), f.x);
    let b = mix(cellNoise(cell + vec2f(0,1)), cellNoise(cell + vec2f(1,1)), f.x);
    return mix(a, b, f.y);
}

// Orient courses along the wall or ridge. Ground finishes use map coordinates
// so that neighbouring triangles still meet on sloping terrain.
fn courses(p: vec3f, n: vec3f) -> vec2f {
    if (abs(n.z) > 0.995) { return p.xy; }
    let along = normalize(vec3f(-n.y, n.x, 0));
    return vec2f(dot(p, along), dot(p, cross(n, along)));
}

// Filter out features as the projected pixel footprint approaches their pitch.
fn pattern(tag: u32, p: vec3f, n: vec3f, pixel: f32) -> f32 {
    var xy = p.xy;
    if (tag <= 4u) { xy = courses(p, n); }
    if (tag == 8u) { xy += p.z * vec2f(0.47, 0.81); }
    let fine = 1.0 - smoothstep(0.035, 0.14, pixel);
    let broad = 1.0 - smoothstep(0.3, 1.8, pixel);
    let speckle = cellNoise(floor(xy * 9.0)) * fine;
    let fleck = mottling(xy * 0.69) * broad;
    if (tag == 1u) { return 0.91 + fleck * 0.21 + speckle * 0.12; }
    if (tag == 6u) { return 1.0 + fleck * 0.14 + speckle * 0.28; }
    if (tag == 7u || tag == 8u) {
        let leaves = mottling(xy * 3.8) * (1.0 - smoothstep(0.10, 0.42, pixel));
        if (tag == 8u) {
            let clump = smoothstep(-0.15, 0.18, fleck + leaves * 0.75) - 0.5;
            return 0.9 + clump * 0.54 + leaves * 0.64 + speckle * 0.56;
        }
        return 0.96 + fleck * 0.36 + leaves * 0.43 + speckle * 0.37;
    }

    var size = vec2f(0.5, 0.5);
    if (tag == 2u) { size = vec2f(0.29, 0.095); }
    if (tag == 3u) { size = vec2f(0.26, 0.34); }
    if (tag == 4u) { size = vec2f(0.62, 2.4); }
    var q = xy / size;
    if (tag == 2u || tag == 3u) { q.x += 0.5 * (floor(q.y) % 2.0); }
    let edge = (vec2f(0.5) - abs(fract(q) - vec2f(0.5))) * size;
    let dist = min(edge.x, edge.y);
    let fade = 1.0 - smoothstep(0.32 * size.y, 0.95 * size.y, pixel);
    let width = max(pixel, 0.002);
    let joint = 1.0 - smoothstep(0.005 - width, 0.005 + width, dist);
    var relief = cellNoise(floor(q)) * 0.18 - joint * 0.42;
    if (tag == 2u) { relief += joint * 0.74; }
    if (tag == 3u) { relief += 0.21 * (fract(q.y) - 0.5) + 0.07 * cos(q.x * 6.2831853); }
    if (tag == 4u) {
        let seam = 1.0 - smoothstep(0.01, 0.02 + width, edge.x);
        relief += seam * 0.62 * (1.0 - smoothstep(0.15, 0.5, pixel));
    }
    return 0.95 + 0.17 * fleck + 0.14 * speckle + relief * fade;
}

// Return the shaded albedo and the fraction of light visible from inside.
fn glazing(uv: vec2f, pixel: f32, base: vec3f, arch: bool) -> vec4f {
    let x = abs(uv.x - 0.5);
    let top = select(1.0, 0.69 + 0.31 * sqrt(max(0.0, 1.0 - 4.0 * x * x)), arch);
    let edge = min(0.5 - x, min(uv.y, top - uv.y));
    let bar = min(select(x, 1.0, arch), abs(uv.y - 0.68));
    let w = clamp(pixel * 0.5, 0.002, 0.15);
    let opening = smoothstep(0.045 - w, 0.045 + w, edge);
    let clear = opening * smoothstep(0.015 - w, 0.015 + w, bar);
    let sill = 1.0 - smoothstep(0.025 - w, 0.045 + w, uv.y);
    let frame = vec3f(0.49, 0.43, 0.34) * (mix(0.77, 0.46, opening) + 0.48 * sill);
    let depth = smoothstep(0.04, 0.13, edge) * (0.60 + 0.72 * uv.y);
    let reflection = smoothstep(0.03, 0.43, uv.x - 0.32 * uv.y);
    let pane = base * (0.42 + depth) + vec3f(0.019, 0.023, 0.031) * uv.y * reflection;
    let detail = 1.0 - smoothstep(0.17, 0.46, pixel);
    return mix(vec4f(base, 0.69), vec4f(mix(frame, pane, clear), clear), detail);
}

@fragment fn shade(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let pixel = max(length(dpdx(s.p)), length(dpdy(s.p)));
    let panelPixel = max(length(dpdx(s.uv)), length(dpdy(s.uv)));
    // Clip only elevated scenery between the subject and eye. Keep actors and shadows intact.
    let area = view.cutaway;
    if (s.moving == 0u && area.w > 0.0 && s.p.z > area.z) {
        let axis = view.eye.xyz - area.xyz;
        let delta = s.p - area.xyz;
        let t = dot(delta, axis) / max(dot(axis, axis), 1e-8);
        let radius = length(delta - axis * t) / area.w;
        if (t > 0.0 && t < 1.0 && radius < 1.35) {
            let dither = fract(52.982 * fract(dot(floor(s.clip.xy), vec2f(0.06711, 0.00584))));
            if (radius < 1.0 || dither >= smoothstep(1.0, 1.35, radius)) { discard; }
        }
    }
    let n = select(-s.n, s.n, front);
    // The effect byte combines the night flag with independent wet and
    // snow permissions. Upright walls and slab undersides stay dry.
    let flags = s.effect.w;
    var material = s;
    var lit = 1.0;
    let tag = flags >> 3u;
    if (tag >= 16u) {
        let glass = glazing(s.uv, panelPixel, s.color, tag >= 20u);
        material.color = glass.rgb;
        material.params = mix(vec2f(0.8, 0), s.params, glass.a);
        lit = glass.a;
    } else if (tag != 0u) {
        material.color *= pattern(tag, s.p, s.n, pixel);
    }
    var wet = 0.0;
    if (any(view.weather.surface.xy > vec2f(0)) && (flags & 6u) != 0u) {
        let exposure = smoothstep(0.25, 0.85, s.n.z);
        let snow = select(0.0, exposure * view.weather.surface.y, (flags & 4u) != 0u);
        wet = select(0.0, exposure * view.weather.surface.x * (1.0 - snow), (flags & 2u) != 0u);
        material.color = mix(material.color * (1.0 - 0.38 * wet), vec3f(0.82, 0.88, 0.96), snow * 0.8);
        material.params = mix(vec2f(s.params.x * (1.0 - 0.77 * wet), s.params.y), vec2f(0.9, 0), snow);
    }
    let direct = directional(material, n);
    let ambient = mix(vec3f(0.14,0.11,0.08), vec3f(0.37,0.45,0.54), n.z*0.5+0.5);
    let glow = vec3f(s.effect.xyz) * (8.0 / 255.0) * select(1.0, view.direct.w, (flags & 1u) != 0u);
    let fill = ambient * view.ambient.xyz * material.color;
    let color = direct + fill + localLight(material, n, wet) + glow * lit;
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
