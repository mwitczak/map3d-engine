// Follows world.wgsl, which holds the view, the shadow maps, the light grid and the shapes of the clouds.

struct Volume {
    /// Strength of the sun and of lamps, haze per metre on top of the fog, and the reach in metres.
    light: vec4f,
    /// Forward scattering, then whether there is lit air and whether there are clouds.
    form: vec4f,
    /// Storm, lightning and the place of the lightning.
    storm: vec4f,
}
@group(0) @binding(13) var sceneDepth: texture_depth_2d;
@group(0) @binding(14) var<uniform> volume: Volume;
@group(0) @binding(15) var litAir: texture_2d<f32>;
@group(0) @binding(16) var litClouds: texture_2d<f32>;
override depthSamples: i32 = 1;

const AIR_STEPS = 24;
const PI = 3.141593;

fn lastPixel() -> vec2i { return vec2i(textureDimensions(sceneDepth)) - vec2i(1); }

/// Depth of a pixel along the view direction in metres.
fn depthAt(p: vec2i) -> f32 {
    let d = textureLoad(sceneDepth, min(p, lastPixel()), 0);
    return view.lens.x * view.lens.y / (view.lens.x + (1.0 - d) * (view.lens.y - view.lens.x));
}

/// Fraction of the slab before the opaque hit, averaged over covered samples.
fn visibleSlab(p: vec2i, path: vec2f) -> f32 {
    if (path.y <= path.x) { return 0.0; }
    let q = min(p, lastPixel());
    let scale = length(viewRay(vec2f(q) + 0.5));
    var count = 0.0;
    for (var i = 0; i < depthSamples; i++) {
        let d = textureLoad(sceneDepth, q, i);
        let hit = scale * view.lens.x * view.lens.y / (view.lens.x + (1.0 - d) * (view.lens.y - view.lens.x));
        count += select(clamp((hit - path.x) / (path.y - path.x), 0.0, 1.0), 1.0, d >= 1.0);
    }
    return count / f32(depthSamples);
}

/// Offsets from 0 to 1 that are spread evenly over each square of 4 by 4 pixels.
fn dither(p: vec2i) -> f32 {
    let x = vec2u(p) & vec2u(3);
    let y = x.x ^ x.y;
    return (f32(((y & 1u) << 3u) | ((x.y & 1u) << 2u) | (y & 2u) | (x.y >> 1u)) + 0.5) / 16.0;
}

/// Henyey-Greenstein phase function. `cosine` is one where light travels on towards the camera.
fn scattering(cosine: f32, forward: f32) -> f32 {
    let square = forward * forward;
    return (1.0 - square) / (4.0 * PI * pow(max(1.0 + square - 2.0 * forward * cosine, 0.0001), 1.5));
}

/// The share of light that a metre of air scatters.
fn haze(height: f32) -> f32 {
    let layer = view.weather.layer;
    var share = 1.0;
    if (layer.y > 0.0) { share = layer.w + (1.0 - layer.w) * exp(-max(0.0, height - layer.x) * layer.y); }
    return view.weather.fog.w * share + volume.light.z;
}

/// The part of the sun that reaches a place in the air. The neighbouring pixels smooth it.
fn sunInAir(p: vec3f) -> f32 {
    if (view.nearSun.x > 0.0) {
        let near = view.nearVP * vec4f(p, 1);
        if (max(abs(near.x), abs(near.y)) < 0.95) { return textureSampleCompareLevel(nearShadowMap, comparison, mapPlace(near.xy), near.z); }
    }
    let far = view.lightVP * vec4f(p, 1);
    let edge = max(abs(far.x), abs(far.y));
    if (edge >= 1.0) { return 1.0; }
    return mix(textureSampleCompareLevel(shadowMap, comparison, mapPlace(far.xy), far.z), 1.0, smoothstep(0.9, 1.0, edge));
}

/// Light of the lamps around a place that the air there scatters along a ray.
fn lampsInAir(p: vec3f, ray: vec3f) -> vec3f {
    let side = i32(view.lightGrid.w);
    let cell = vec2i(floor((p.xy - view.lightGrid.xy) * view.lightGrid.z));
    if (any(cell < vec2i(0)) || any(cell >= vec2i(side))) { return vec3f(0); }
    let header = u32(cell.y * side + cell.x) * 2u;
    let start = lightCells[header];
    let count = lightCells[header + 1u];
    var sum = vec3f(0);
    for (var i = 0u; i < count; i++) {
        let lamp = lightData[lightCells[start + i]];
        let offset = lamp.position.xyz - p;
        let distance2 = dot(offset, offset);
        if (distance2 >= lamp.position.w * lamp.position.w) { continue; }
        let d = max(sqrt(distance2), 0.001);
        let l = offset / d;
        let fade = 1.0 - d / lamp.position.w;
        // The air is brightest right at the lamp, which gives it a halo.
        var power = fade * fade * (1.0 + 8.0 / (1.0 + 0.5 * distance2));
        // The same beams as on surfaces.
        if (lamp.forward.w > 0.5) { power *= smoothstep(0.22, 0.81, l.z); }
        else if (dot(lamp.forward.xyz, lamp.forward.xyz) > 0.5) { power *= smoothstep(0.76, 0.95, dot(-l, lamp.forward.xyz)); }
        if (power <= 0.0) { continue; }
        if (lamp.radiance.w > 0.5) { power *= spotlight(p, vec3f(0), offset); }
        sum += lamp.radiance.xyz * (power * scattering(dot(l, ray), 0.6 * volume.form.x));
    }
    return sum * (PI * view.direct.w);
}

/// Light that the air in front of the scene scatters towards the camera, at half resolution.
/// Alpha holds the depth of the scene up to the reach.
@fragment fn lightAir(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let p = vec2i(at.xy);
    let pixel = min(p * 2, lastPixel());
    let ahead = viewRay(vec2f(pixel) + vec2f(0.5));
    let ray = normalize(ahead);
    let depth = depthAt(pixel);
    let reach = min(length(ahead) * depth, volume.light.w);
    let sun = volume.light.x * view.direct.xyz * scattering(dot(ray, view.sun.xyz), volume.form.x);
    let sunny = any(sun > vec3f(0));
    let lamps = volume.light.y > 0.0 && view.ambient.w > 0.0 && view.lightGrid.z > 0.0;
    // Shadows of clouds are wide, so both ends of the ray tell enough.
    var shade = vec2f(1);
    if (sunny) { shade = vec2f(legacyShade(view.eye.xyz), legacyShade(view.eye.xyz + ray * reach)); }
    let turn = dither(p);
    var sum = vec3f(0);
    var open = 1.0;
    var start = 0.0;
    for (var i = 0; i < AIR_STEPS; i++) {
        let end = reach * pow(f32(i + 1) / f32(AIR_STEPS), 1.5);
        let along = mix(start, end, turn);
        let place = view.eye.xyz + ray * along;
        var light = vec3f(0);
        if (sunny) { light += sun * (sunInAir(place) * mix(shade.x, shade.y, along / max(reach, 0.001))); }
        if (lamps) { light += volume.light.y * lampsInAir(place, ray); }
        let kept = exp(-haze(place.z) * (end - start));
        sum += open * (1.0 - kept) * light;
        open *= kept;
        start = end;
    }
    return vec4f(sum, min(depth, volume.light.w));
}

/// Puts both half resolution pictures over the scene. Alpha is the share of the scene that stays.
/// Each pixel averages one whole square of `dither` that glides over the picture, and air only
/// from places at about its own depth.
@fragment fn composeAir(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let p = vec2i(at.xy);
    var sky = 0.0;
    if (volume.form.z > 0.0) {
        sky = visibleSlab(p, legacySlab(view.eye.z, normalize(viewRay(at.xy)).z, deckDepth()));
    }
    if (volume.form.y == 0.0 && sky == 0.0) { return vec4f(0, 0, 0, 1); }
    let z = min(depthAt(p), volume.light.w);
    let tolerance = 0.1 + 0.04 * z;
    let last = (lastPixel() + vec2i(2)) / 2 - vec2i(1);
    let origin = at.xy * 0.5 - vec2f(2);
    let corner = vec2i(floor(origin));
    let part = fract(origin);
    var air = vec4f(0);
    var cloud = vec4f(0);
    var clouds = 0.0001;
    for (var i = 0; i < 25; i++) {
        let step = vec2i(i % 5, i / 5);
        let q = clamp(corner + step, vec2i(0), last);
        let edge = select(select(vec2f(1), part, step == vec2i(4)), vec2f(1) - part, step == vec2i(0));
        let weight = edge.x * edge.y;
        if (volume.form.y > 0.0) {
            let there = textureLoad(litAir, q, 0);
            let gap = (there.a - z) / tolerance;
            air += vec4f(there.rgb, 1) * (weight * (exp(-gap * gap) + 0.0001));
        }
        if (sky > 0.0) {
            // Negative alpha marks occluded cells.
            let there = textureLoad(litClouds, q, 0);
            if (there.a >= 0.0) { cloud += weight * there; clouds += weight; }
        }
    }
    cloud *= sky / clouds;
    return vec4f(air.rgb / max(air.a, 0.000001) + cloud.rgb, 1.0 - cloud.a);
}
