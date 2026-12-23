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
    layer: vec4f,
    seasons: vec4f,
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
    photo: vec4f,
    effects: vec4f,
    display: vec4f,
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
    @location(4) @interpolate(flat) effect: vec4u,
    @location(5) uv: vec2f,
}
@vertex fn shadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(p, 1);
}
fn direction(e: vec2f) -> vec3f {
    let z = 1.0 - abs(e.x) - abs(e.y);
    let fold = max(-z, 0.0);
    return normalize(vec3f(e - select(vec2f(-fold), vec2f(fold), e >= vec2f(0)), z));
}

@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec2f,
              @location(2) color: vec4f, @location(3) params: vec2f,
              @location(4) effect: vec4u) -> Surface {
    return surfaceAt(p, direction(n), color.rgb, params, effect);
}

fn surfaceAt(p: vec3f, n: vec3f, color: vec3f, params: vec2f, effect: vec4u) -> Surface {
    let uv = vec2f(f32((effect.w >> 3u) & 1u), f32((effect.w >> 4u) & 1u));
    var baseColor: vec3f;
    if (view.display.z > 0.0) {
        baseColor = select(pow((color.rgb + vec3f(0.055)) / 1.055, vec3f(2.4)),
                           color.rgb / 12.92, color.rgb <= vec3f(0.04045));
    } else {
        baseColor = pow(color.rgb, vec3f(2.2));
    }
    return Surface(view.vp * vec4f(p, 1), p, n, baseColor, params, effect, uv);
}

fn rotated(q: vec4f, v: vec3f) -> vec3f {
    let t = 2.0 * cross(q.xyz, v);
    return v + q.w * t + cross(q.xyz, t);
}

@vertex fn shadowModel(@location(0) p: vec3f, @location(5) at: vec3f,
                       @location(6) scale: vec3f, @location(7) q: vec4f) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(rotated(q, p * scale) + at, 1);
}

@vertex fn vsModel(@location(0) p: vec3f, @location(1) n: vec2f,
                   @location(2) color: vec4f, @location(3) params: vec2f,
                   @location(4) effect: vec4u, @location(5) at: vec3f,
                   @location(6) scale: vec3f, @location(7) q: vec4f,
                   @location(8) tint: vec4u) -> Surface {
    let position = rotated(q, p * scale) + at;
    let normal = normalize(rotated(q, direction(n) / scale));
    let code = u32(round(color.a * 255.0));
    let rgb = select(color.rgb * (vec3f(tint.xyz) / 65535.0), color.rgb, (code & 1u) != 0u);
    let channel = (code >> 1u) & 7u;
    var material = effect;
    if (channel != 0u) {
        let mode = (tint.w >> (2u * channel)) & 3u;
        if (mode == 0u) { material = vec4u(0, 0, 0, effect.w); }
        if (mode == 3u) {
            let rounding = (vec3u(code) >> vec3u(4, 5, 6)) & vec3u(1);
            material = vec4u(effect.xyz / 4u + rounding, effect.w);
        }
        if (mode >= 2u) { material.w |= 1u; }
    }
    return surfaceAt(position, normal, rgb, params, material);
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
            if (view.effects.w > 0.0) {
                let reflected = reflect(-l, n);
                let error = reflected - eye;
                let side = dot(error.xy, vec2f(-eye.y, eye.x));
                let streak = exp(-84.0 * side * side - 7.0 * dot(error, error));
                highlight += view.effects.w * wet * 1.65 * streak;
            }
        }
        sum += lamp.radiance.xyz * (power * cosine) * (s.color + vec3f(highlight));
    }
    return sum * view.direct.w;
}

fn directional(s: Surface, n: vec3f) -> vec3f {
    if (all(view.direct.xyz == vec3f(0))) { return vec3f(0); }
    let l = view.sun.xyz;
    let nl = dot(n,l);
    if (nl <= 0.0) { return vec3f(0); }
    let v = normalize(view.eye.xyz - s.p);
    let halfDir = l + v;
    let h = select(vec3f(0), normalize(halfDir), dot(halfDir, halfDir) > 1e-10);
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

fn courses(p: vec3f, n: vec3f) -> vec2f {
    if (abs(n.z) > 0.995) { return p.xy; }
    let along = normalize(vec3f(-n.y, n.x, 0));
    return vec2f(dot(p, along), dot(p, cross(n, along)));
}

fn pattern(tag: u32, p: vec3f, n: vec3f, pixel: f32) -> f32 {
    var xy = p.xy;
    if (tag <= 4u || tag == 10u || tag == 11u) { xy = courses(p, n); }
    if (tag == 8u || tag == 13u) { xy += p.z * vec2f(0.47, 0.81); }
    let fine = 1.0 - smoothstep(0.035, 0.14, pixel);
    let broad = 1.0 - smoothstep(0.3, 1.8, pixel);
    let speckle = cellNoise(floor(xy * 9.0)) * fine;
    let fleck = mottling(xy * 0.69) * broad;
    if (tag == 1u) { return 0.91 + fleck * 0.21 + speckle * 0.12; }
    if (tag == 6u) { return 1.0 + fleck * 0.14 + speckle * 0.28; }
    if (tag == 9u) {
        let chips = cellNoise(floor(xy * 37.0)) * (1.0 - smoothstep(0.012, 0.04, pixel));
        return 0.99 + fleck * 0.18 + speckle * 0.22 + chips * 0.46;
    }
    if (tag == 10u) {
        let grain = mottling(xy * vec2f(1.7, 18.0)) * fine;
        let seam = abs(fract(xy.y / 0.19) - 0.5);
        return 1.0 + grain * 0.39 + fleck * 0.25 - fine * 0.25 * smoothstep(0.42, 0.49, seam);
    }
    if (tag == 11u) {
        let lines = abs(fract(xy / vec2f(2.4, 1.2)) - vec2f(0.5));
        let joint = smoothstep(0.487 - 0.2 * pixel, 0.5, max(lines.x, lines.y));
        return 0.97 + fleck * 0.18 + speckle * 0.17 - joint * 0.17 * fine;
    }
    if (tag == 12u) { return 1.0 + fleck * 0.12; }
    if (tag == 7u || tag == 8u || tag == 13u) {
        let leaves = mottling(xy * 3.8) * (1.0 - smoothstep(0.10, 0.42, pixel));
        if (tag == 8u || tag == 13u) {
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

fn detailedNormal(tag: u32, p: vec3f, n: vec3f, pixel: f32) -> vec3f {
    if (view.effects.z == 0.0 || pixel >= 0.18 || tag == 0u || tag >= 12u) { return n; }
    let fade = view.effects.z * (1.0 - smoothstep(0.035, 0.18, pixel));
    var u = vec3f(1,0,0);
    if (abs(n.z) <= 0.995 && (tag <= 4u || tag >= 10u)) {
        u = normalize(vec3f(-n.y, n.x, 0));
    }
    let v = cross(n, u);
    var xy = p.xy;
    if (tag <= 4u || tag >= 10u) { xy = courses(p, n); }
    var slope = vec2f(0);
    if ((tag >= 2u && tag <= 5u) || tag >= 10u) {
        var pitch = vec2f(0.5);
        if (tag == 2u) { pitch = vec2f(0.29, 0.095); }
        if (tag == 3u) { pitch = vec2f(0.26, 0.34); }
        if (tag == 4u) { pitch = vec2f(0.62, 2.4); }
        if (tag == 10u) { pitch = vec2f(2.4, 0.19); }
        if (tag == 11u) { pitch = vec2f(2.4, 1.2); }
        var q = xy / pitch;
        if (tag == 2u || tag == 3u) { q.x += 0.5 * (floor(q.y) % 2.0); }
        let edge = (fract(q + vec2f(0.5)) - vec2f(0.5)) * pitch;
        let extent = max(0.012, pixel);
        slope = 0.22 * sign(edge) * (vec2f(1) - smoothstep(vec2f(0), vec2f(extent), abs(edge)));
        if (tag == 3u) { slope.x += 0.12 * sin(q.x * 6.2831853); }
        if (tag == 4u) { slope.x = -slope.x; }
        if (tag == 10u) { slope.x = 0.0; }
    } else if (tag == 1u || tag == 6u || tag == 9u) {
        let cell = floor(xy * 9.0);
        slope = 0.10 * vec2f(cellNoise(cell), cellNoise(cell + vec2f(13, 61)));
    } else { return n; }
    return normalize(n - fade * (slope.x * u + slope.y * v));
}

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

fn skyLight(ray: vec3f) -> vec3f {
    let high = smoothstep(0.0, 0.95, ray.z);
    let color = view.weather.fog.rgb * mix(vec3f(1.13, 1.06, 1.0), vec3f(0.32, 0.52, 0.85), high);
    let cosine = clamp(dot(ray, view.sun.xyz), 0.0, 1.0);
    let haze = exp(-90.0 * (1.0 - cosine));
    let disc = smoothstep(0.99992, 0.99999, cosine);
    let clear = exp(-view.weather.fog.w * 250.0);
    let radiance = color + view.direct.rgb * (0.32 * haze + 4.0 * disc);
    return mix(view.weather.fog.rgb, radiance, clear);
}

fn waterNormal(p: vec3f, n: vec3f, pixel: f32) -> vec3f {
    let phase = view.weather.drift.z * 1.57079633;
    let swell = cos(dot(p.xy, vec2f(2.4, 1.5)) + phase);
    let ripple = cos(dot(p.xy, vec2f(-3.3, 10.1)) - 3.0 * phase)
        * (1.0 - smoothstep(0.08, 0.32, pixel));
    let slope = vec2f(0.84, 0.54) * swell + vec2f(-0.31, 0.95) * ripple;
    let tilt = (0.035 + 0.065 * view.weather.drift.w) * (1.0 - smoothstep(0.3, 1.2, pixel));
    return normalize(n + vec3f(slope * tilt * view.effects.w, 0));
}

fn seasonal(tag: u32, p: vec3f, color: vec3f) -> vec3f {
    let growth = view.weather.seasons;
    if (all(growth == vec4f(0))) { return color; }
    if (tag == 13u) {
        return color * mix(vec3f(1), vec3f(0.76, 0.83, 1.13), growth.w);
    }
    let grass = tag == 7u;
    let gold = 0.5 + cellNoise(floor(p.xy / 4.5));
    let autumn = mix(vec3f(2.24, 0.44, 0.20), vec3f(3.2, 1.02, 0.27), gold);
    var tint = mix(vec3f(1), vec3f(1.34, 1.3, 0.88), growth.x);
    tint *= mix(vec3f(1), vec3f(0.85, 0.94, 0.93), growth.y);
    tint = mix(tint, select(autumn, vec3f(1.29, 0.93, 0.68), grass), growth.z);
    let winter = select(vec3f(0.87, 0.47, 0.36), vec3f(1.04, 0.84, 0.71), grass);
    return min(vec3f(1), color * mix(tint, winter, growth.w));
}

fn visibilityThroughAir(p: vec3f) -> f32 {
    let fog = view.weather.fog.w;
    if (fog == 0.0) { return 1.0; }
    let layer = view.weather.layer;
    var density = 1.0;
    if (layer.y > 0.0) {
        let low = min(p.z, view.eye.z);
        let high = max(p.z, view.eye.z);
        let a = max(0.0, low - layer.x) * layer.y;
        let b = max(0.0, high - layer.x) * layer.y;
        let above = clamp((high - layer.x) / max(0.0001, high - low), 0.0, 1.0);
        var falloff = exp(-a);
        if (b - a > 0.001) { falloff = (falloff - exp(-b)) / (b - a); }
        density = mix(1.0, falloff, 0.75 * above);
    }
    return exp(-fog * density * distance(view.eye.xyz, p));
}

struct Shaded {
    direct: vec3f,
    fill: vec3f,
    localLights: vec3f,
    glow: vec3f,
    albedo: vec3f,
    transmission: f32,
}

fn cutout(s: Surface) {
    let area = view.cutaway;
    if (area.w > 0.0 && s.p.z > area.z) {
        let axis = view.eye.xyz - area.xyz;
        let delta = s.p - area.xyz;
        let t = dot(delta, axis) / max(dot(axis, axis), 1e-8);
        let radius = length(delta - axis * t) / area.w;
        if (t > 0.0 && t < 1.0 && radius < 1.35) {
            let dither = fract(52.982 * fract(dot(floor(s.clip.xy), vec2f(0.06711, 0.00584))));
            if (radius < 1.0 || dither >= smoothstep(1.0, 1.35, radius)) { discard; }
        }
    }
}

fn footprint(s: Surface) -> vec2f {
    return vec2f(max(length(dpdx(s.p)), length(dpdy(s.p))),
                 max(length(dpdx(s.uv)), length(dpdy(s.uv))));
}

fn shaded(s: Surface, front: bool, size: vec2f) -> Shaded {
    let pixel = size.x;
    let panelPixel = size.y;
    var normal = detailedNormal(s.effect.w >> 3u, s.p, s.n, pixel);
    let water = (s.effect.w >> 3u) == 12u && front && s.n.z > 0.0;
    if (water && view.effects.w > 0.0) { normal = waterNormal(s.p, normal, pixel); }
    let n = select(-normal, normal, front);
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
        if (tag == 7u || tag == 8u || tag == 13u) {
            material.color = seasonal(tag, s.p, material.color);
        }
    }
    var wet = 0.0;
    if (any(view.weather.surface.xy > vec2f(0)) && (flags & 6u) != 0u) {
        let exposure = smoothstep(0.25, 0.85, s.n.z);
        let snow = select(0.0, exposure * view.weather.surface.y, (flags & 4u) != 0u);
        wet = select(0.0, exposure * view.weather.surface.x * (1.0 - snow), (flags & 2u) != 0u);
        material.color = mix(material.color * (1.0 - 0.38 * wet), vec3f(0.82, 0.88, 0.96), snow * 0.8);
        // Falling rain comes with cloud, which spreads the sun over the wet film.
        let film = max(s.params.x * (1.0 - 0.77 * wet), min(s.params.x, 0.6 * view.weather.surface.z));
        material.params = mix(vec2f(film, s.params.y), vec2f(0.9, 0), snow);
    }
    var reflected = vec3f(0);
    if (view.effects.w > 0.0 && (water || wet > 0.0)) {
        let eye = normalize(view.eye.xyz - s.p);
        let fresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(eye, n), 0.0, 1.0), 5.0);
        let amount = view.effects.w * select(0.52 * wet, 1.0, water) * fresnel;
        reflected = amount * skyLight(reflect(-eye, n));
        material.color *= 1.0 - amount;
        if (water) {
            wet = 1.0;
            material.params.x = mix(material.params.x, 0.22, view.effects.w);
        }
    }
    let direct = directional(material, n) + reflected;
    let ambient = mix(vec3f(0.14,0.11,0.08), vec3f(0.37,0.45,0.54), n.z*0.5+0.5);
    let glow = vec3f(s.effect.xyz) * (8.0 / 255.0) * select(1.0, view.direct.w, (flags & 1u) != 0u);
    let fill = ambient * view.ambient.xyz * material.color;
    let transmission = visibilityThroughAir(s.p);
    return Shaded(direct, fill, localLight(material, n, wet), glow * lit, material.color, transmission);
}

fn litColor(light: Shaded) -> vec4f {
    let color = light.direct + light.fill + light.localLights + light.glow;
    if (view.weather.fog.w == 0.0) { return vec4f(color, 1); }
    return vec4f(mix(view.weather.fog.xyz, color, light.transmission), 1);
}

@fragment fn shade(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    return litColor(shaded(s, front, footprint(s)));
}

@fragment fn shadeCut(s: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let size = footprint(s);
    cutout(s);
    return litColor(shaded(s, front, size));
}

struct Split {
    @location(0) color: vec4f,
    @location(1) surface: vec4f,
}

fn splitColor(s: Surface, front: bool, light: Shaded) -> Split {
    let up = select(-s.n.z, s.n.z, front) * 0.5 + 0.5;
    let color = light.direct + light.localLights + light.glow;
    return Split(vec4f(mix(view.weather.fog.xyz, color, light.transmission), 1),
        vec4f(light.albedo * light.transmission, up));
}

@fragment fn shadeSplit(s: Surface, @builtin(front_facing) front: bool) -> Split {
    return splitColor(s, front, shaded(s, front, footprint(s)));
}

@fragment fn shadeSplitCut(s: Surface, @builtin(front_facing) front: bool) -> Split {
    let size = footprint(s);
    cutout(s);
    return splitColor(s, front, shaded(s, front, size));
}

@vertex fn horizon(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((i<<1u)&2u), f32(i&2u));
    return vec4f(p*2.0-vec2f(1), 1, 1);
}

fn background(p: vec4f) -> vec4f {
    let ndc = p.xy * view.weather.drift.xy * vec2f(1, -1) + vec2f(-1, 1);
    let rows = transpose(view.vp);
    let ray = normalize(rows[3].xyz
        + rows[0].xyz * (ndc.x / dot(rows[0].xyz, rows[0].xyz))
        + rows[1].xyz * (ndc.y / dot(rows[1].xyz, rows[1].xyz)));
    return vec4f(mix(view.weather.fog.rgb, skyLight(ray), view.display.w), 1);
}

@fragment fn skyColor(@builtin(position) p: vec4f) -> @location(0) vec4f {
    return background(p);
}

@fragment fn skySplit(@builtin(position) p: vec4f) -> Split {
    return Split(background(p), vec4f(0));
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

@vertex fn fall(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Drop {
    let air = view.weather;
    let side = air.field.z;
    let layers = air.field.w;
    let count = side * side * layers;
    let snow = index >= count;
    let i = index % count;
    let slot = vec3u(i % side, (i / side) % side, i / (side * side));
    let stepSize = vec3f(3, 3, 5);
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

fn droplet(drop: Drop) -> vec4f {
    let mask = 1.0 - smoothstep(0.25, 1.0, dot(drop.corner, drop.corner));
    return vec4f(drop.color.xyz, drop.color.w * mask);
}

@fragment fn dropColor(drop: Drop) -> @location(0) vec4f {
    return droplet(drop);
}

@fragment fn dropSplit(drop: Drop) -> Split {
    let color = droplet(drop);
    return Split(color, vec4f(0, 0, 0, color.w));
}
