@group(0) @binding(67) var cityDepth: texture_depth_2d;
const CITY_SAMPLES = 1;

struct LightPoint {
    @builtin(position) clip: vec4f,
    @location(0) @interpolate(flat) center: vec2f,
    @location(1) @interpolate(flat) energy: vec3f,
    @location(2) @interpolate(flat) profile: vec4f,
    @location(3) @interpolate(flat) head: f32,
}

fn emptyPoint() -> LightPoint {
    return LightPoint(vec4f(2, 2, 2, 1), vec2f(0), vec3f(0), vec4f(0), 0);
}

fn cityMedium(p: vec3f) -> vec2f {
    let a = view.eye.xyz;
    let rain = view.weather.surface.z * 0.0016 + view.weather.surface.w * 0.0012;
    if (view.grade.w == 0.0) {
        let layer = view.weather.layer;
        var sigma = view.weather.fog.w;
        if (layer.y > 0.0) {
            sigma *= meanDensity(a.z, p.z, vec4f(layer.x, 1.0 / layer.y, 0, layer.w));
        }
        return vec2f(0.000018 + sigma, 0.000018 + sigma + rain);
    }
    let h = max(0.0, 0.5 * (a.z + p.z) + wx.planet.y);
    let weights = vec3f(0.2126, 0.7152, 0.0722);
    let molecules = dot(wx.molecular.xyz, weights) * exp(-h / wx.molecular.w);
    let dust = dot(wx.aerosol.xyz, weights) * exp(-h / wx.aerosol.w);
    var sigma = vec2f(molecules) + dust * vec2f(1, wx.planet.z);
    for (var i = 0u; i < 2u; i++) {
        let base = select(0.0, wx.terrain.z, wx.scatter[i].z > 0.0);
        sigma += vec2f(1, wx.scatter[i].x) * airColumn(wx.mist[i], a.z - base, p.z - base);
    }
    return sigma + vec2f(0, rain);
}

fn spreadPoint(i: u32, at: vec3f, clip: vec4f, energy: vec3f, core: f32, window: bool) -> LightPoint {
    if (clip.w <= view.lens.x || clip.z < 0.0 || clip.z > clip.w || all(energy <= vec3f(0))) { return emptyPoint(); }
    let center = (clip.xy / clip.w * vec2f(1, -1) + vec2f(1)) / view.weather.drift.xy;
    let sigma = cityMedium(at);
    let d = distance(at, view.eye.xyz);
    let direct = exp(-sigma.x * d);
    let scatter = (1.0 - exp(-sigma.y * d)) * exp(-0.65 * sigma.x * d);
    let humid = 1.0 - exp(-550.0 * sigma.y);
    let maxScale = select(3.0, 6.0, view.city.x >= 2.0);
    let scale = min(maxScale, 1.35 + humid * min(5.0, 0.95 * view.eye.w / clip.w));
    let halo = scatter * select(0.82, 0.42, window);
    let head = select(nightContrast(), 0.0, window);
    let radius = max(select(2.0, 4.0, head > 0.0), select(0.0, 2.0 * scale, halo > 0.001));
    let corner = vec2f(f32((i >> 1u) & 1u), f32(i & 1u)) * 2.0 - 1.0;
    let delta = corner * view.weather.drift.xy * (radius * clip.w);
    return LightPoint(vec4f(clip.xy + delta, clip.zw), center, energy,
                      vec4f(clip.w, scale, direct * core, halo), head);
}

@vertex fn lampPoint(@builtin(vertex_index) i: u32, @builtin(instance_index) index: u32) -> LightPoint {
    let lamp = lightData[index];
    if (lamp.forward.w < 0.5) { return emptyPoint(); }
    let at = lamp.position.xyz;
    let clip = view.vp * vec4f(at, 1);
    let scale = view.eye.w / max(clip.w, 0.01);
    if (lamp.forward.w > 2.5) {
        let facing = dot(lamp.forward.xyz, view.eye.xyz - at) / max(clip.w, 0.01);
        if (facing <= 0.0 || clip.w <= view.lens.x) { return emptyPoint(); }
        var own = unpack4x8unorm(scrambled(roomSeed(at)));
        own.w = 0.45 + 0.55 * own.w;
        let area = min(4.0, 1.9 * scale * scale * facing);
        let energy = roomLight(lamp.radiance.rgb, own) * (area * view.direct.w * nightContrast());
        return spreadPoint(i, at, clip, energy, 1.0, true);
    }
    let power = mix(min(5.0, 0.78 * scale * scale), min(12.0, 2.6 * scale * scale), nightContrast());
    let area = power * smoothstep(3.0, 18.0, clip.w);
    return spreadPoint(i, at, clip, lamp.radiance.rgb * (view.direct.w * area), 1.0, false);
}

@vertex fn roomPoint(@builtin(vertex_index) i: u32, @location(0) a: vec3f,
                     @location(1) b: vec3f, @location(2) c: vec3f,
                     @location(3) color: vec4u, @location(4) effect: vec4u) -> LightPoint {
    if (color.w != 249u || (effect.w & 1u) == 0u) { return emptyPoint(); }
    let center = 0.5 * (a + select(b, c, distance(a, b) < distance(a, c)));
    let clip = view.vp * vec4f(center, 1);
    if (clip.w <= view.lens.x) { return emptyPoint(); }
    let normal = cross(b - a, c - a);
    let projected = abs(dot(normal, view.eye.xyz - center));
    let area = projected * view.eye.w * view.eye.w / (clip.w * clip.w * clip.w);
    let core = pointShare(area);
    if (area <= 0.0 || (core == 0.0 && view.city.x < 2.0)) { return emptyPoint(); }
    let own = unpack4x8unorm(scrambled(roomSeed(a)));
    let source = vec3f(effect.xyz) * (8.0 / 255.0) * view.direct.w;
    let energy = roomLight(source, own) * (0.5 * 0.72 * 0.86 * min(area, 12.0));
    return spreadPoint(i, center, clip, energy, core, true);
}

fn cityDistance(d: f32) -> f32 {
    return view.lens.x * view.lens.y / (view.lens.x + (1.0 - d) * (view.lens.y - view.lens.x));
}

fn pointVisible(pixel: vec2i, z: f32) -> f32 {
    let p = clamp(pixel, vec2i(0), vec2i(textureDimensions(cityDepth)) - 1);
    let slack = 0.30 + min(1.7, z / view.eye.w);
    var visible = 0.0;
    for (var j = 0; j < CITY_SAMPLES; j++) {
        let hit = cityDistance(textureLoad(cityDepth, p, j));
        visible += smoothstep(z - 1.6 * slack, z - slack, hit);
    }
    return visible / f32(CITY_SAMPLES);
}

fn pointKernel(delta: vec2f) -> f32 {
    let a = max(vec2f(2) - abs(delta), vec2f(0));
    let b = max(vec2f(1) - abs(delta), vec2f(0));
    let w = (a * a * a - 4.0 * b * b * b) / 6.0;
    return w.x * w.y;
}

@fragment fn pointColor(p: LightPoint) -> @location(0) vec4f {
    let delta = p.clip.xy - p.center;
    let z = p.profile.x;
    let scale = p.profile.y;
    let coverage = min(pointVisible(vec2i(p.center), z), pointVisible(vec2i(p.clip.xy), z));
    let scattered = pointKernel(delta / scale) * p.profile.w / (scale * scale);
    let core = pointKernel(delta) * p.profile.z;
    var light = p.energy * (core + scattered);
    if (p.head > 0.0) {
        let rim = pointKernel(delta * 0.5) * (0.25 * p.profile.z);
        let white = vec3f(max(p.energy.r, max(p.energy.g, p.energy.b)));
        let fitting = mix(p.energy, white, 0.19) * (0.68 * core) + p.energy * (0.32 * rim + scattered);
        light = mix(light, fitting, p.head);
    }
    return vec4f(light * coverage, 0);
}

fn upwardTexel(index: u32) -> vec3f {
    let c = unpack4x8unorm(lightCells[index]).rgb;
    return c * c * 4.0;
}

fn streetSpan() -> f32 {
    return view.streetGrid.w / max(view.streetGrid.z, 1e-8);
}

fn upwardAt(xy: vec2f, broad: bool) -> vec3f {
    if (view.city.z == 0.0) { return vec3f(0); }
    let center = view.streetGrid.xy + vec2f(0.5 * streetSpan());
    let width = u32(view.cityMap.y);
    let side = select(width, width / 2u, broad);
    let invPitch = view.cityMap.z * select(1.0, 0.25, broad);
    let uv = (xy - center) * invPitch + vec2f(0.5 * f32(side - 1u));
    if (any(uv < vec2f(0)) || any(uv >= vec2f(f32(side - 1u)))) { return vec3f(0); }
    let offset = u32(view.city.y) + u32(view.cityMap.x) + select(0u, width * width, broad);
    let index = offset + u32(uv.x) + side * u32(uv.y);
    let f = fract(uv);
    let a = mix(upwardTexel(index), upwardTexel(index + 1u), f.x);
    let b = mix(upwardTexel(index + side), upwardTexel(index + side + 1u), f.x);
    return mix(a, b, f.y);
}

fn cityDome(ray: vec3f, steps: u32) -> vec3f {
    let eye = view.eye.xyz;
    let sigma = cityMedium(eye);
    let directionXY = ray.xy / max(length(ray.xy), 0.001);
    let height = max(0.0, eye.z - view.cityMap.w);
    let beyond = max(700.0, 0.5 * streetSpan());
    let urban = select(0.0, nightContrast(), view.upward.w > 0.0);
    let slope = ray.z + height / beyond;
    let rise = mix(sqrt(ray.z * ray.z + 0.0009) - 0.03,
                   0.5 * (slope + sqrt(slope * slope + 0.0004)), urban);
    let loss = sigma.x + 0.0002 + rise / 310.0;
    let stride = 4000.0 / f32(steps);
    let transmission = exp(-loss * stride);
    var weight = 1.0 - transmission;
    var flux = vec3f(0);
    for (var i = 0u; i < steps; i++) {
        let d = (f32(i) + 0.5) * stride;
        flux += upwardAt(eye.xy + directionXY * d, true) * weight;
        weight *= transmission;
    }
    if (view.grade.w > 0.0 && wx.layers[0].x > eye.z) {
        let band = wx.layers[0];
        let bounce = band.z * (1.0 - exp(-band.w));
        flux *= 1.0 + 1.6 * bounce * exp(-max(0.0, band.x - view.cityMap.w) / 850.0);
    }
    let falloff = exp(-height / 480.0) * (1.0 - smoothstep(0.32, 0.84, rise));
    let local = 0.105 * falloff * min(sigma.y, sigma.x * 1.12) / loss;
    let visible = exp(-sigma.x * beyond);
    let albedo = min(1.0, sigma.y / max(sigma.x, 1e-8));
    let distant = 0.08 * visible + 0.17 * albedo * (1.0 - visible);
    let skyline = distant * falloff * exp(-rise * beyond / 130.0);
    return flux * local + view.upward.rgb * mix(local * exp(-loss * beyond), skyline, urban);
}

fn cloudReturn(ray: vec3f, limit: f32) -> vec3f {
    if (ray.z <= 0.001) { return vec3f(0); }
    var base = CLOUD_BASE;
    var opacity = 0.0;
    if (view.grade.w > 0.0) {
        base = 1e6;
        var layer = 0u;
        for (var i = 0u; i < 3u; i++) {
            let band = wx.layers[i];
            if (band.x < base && band.z > 0.0 && band.w > 0.0) {
                base = band.x;
                layer = i;
            }
        }
        let d = (base - view.eye.z) / ray.z;
        if (d <= 0.0 || d >= limit || base - view.cityMap.w > 4500.0) { return vec3f(0); }
        let mask = sheetMask(view.eye.xy + ray.xy * d, layer);
        opacity = 1.0 - exp(-wx.layers[layer].w * mask / max(0.2, ray.z));
    } else {
        let d = (base - view.eye.z) / ray.z;
        if (view.extra.y == 0.0 || d <= 0.0 || d >= limit) { return vec3f(0); }
        opacity = view.display.w * cloudCover(view.eye.xy + ray.xy * d);
    }
    if (opacity <= 0.0) { return vec3f(0); }
    let d = (base - view.eye.z) / ray.z;
    let h = max(0.0, base - view.cityMap.w);
    let p = view.eye.xyz + ray * d;
    let beyond = max(700.0, 0.5 * streetSpan());
    let light = upwardAt(p.xy, true) + view.upward.rgb * smoothstep(0.5 * beyond, 1.5 * beyond, d);
    let sigma = cityMedium(p);
    let transmit = exp(-sigma.x * d - h / 1500.0) * (1.0 - smoothstep(0.85 * limit, limit, d));
    let humid = 1.0 - exp(-650.0 * sigma.y);
    return light * ((0.09 + 0.045 * humid) * opacity * transmit * smoothstep(0.01, 0.10, ray.z));
}

@fragment fn cityAir(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let depth = textureLoad(cityDepth, vec2i(pixel.xy), 0);
    let sky = depth >= 1.0;
    let sight = viewRay(pixel.xy);
    let ray = normalize(sight);
    let limit = select(cityDistance(depth) * length(sight), CLOUD_RANGE, sky);
    let steps = 2u * u32(view.city.x);
    let cloud = cloudReturn(ray, limit);
    if (sky) { return vec4f((cityDome(ray, steps) + cloud) * view.direct.w, 0); }
    let path = min(limit, 5000.0);
    let sigma = cityMedium(view.eye.xyz + ray * path);
    let rain = smoothstep(0.0, 0.7, view.weather.surface.z);
    let scaleHeight = mix(135.0, 36.0, rain);
    let stride = path / f32(steps);
    var mediumLight = vec3f(0);
    for (var i = 0u; i < steps; i++) {
        let d = (f32(i) + 0.5) * stride;
        let p = view.eye.xyz + ray * d;
        let layer = exp(-abs(p.z - view.cityMap.w) / scaleHeight);
        let near = upwardAt(p.xy, false);
        var flux = near;
        if (d > 750.0) {
            flux = mix(near, upwardAt(p.xy, true), smoothstep(750.0, 2000.0, d));
        }
        mediumLight += flux * (layer * exp(-sigma.x * d));
    }
    let reach = mix(1.0, 0.2 + 0.8 * smoothstep(80.0, 550.0, path), rain);
    let scatter = mix(0.12, 0.042, rain) * reach * min(sigma.x, sigma.y) * stride;
    return vec4f((mediumLight * scatter + cloud) * view.direct.w, 0);
}
