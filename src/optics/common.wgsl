struct OpticalState {
    eye: vec4f,
    sun: vec4f,
    source: vec4f,
    flags: vec4f,
    wind: vec4f,
    terrain: vec4f,
    mist: array<vec4f, 2>,
    scatter: array<vec4f, 2>,
    layers: array<vec4f, 3>,
    offsets: array<vec4f, 3>,
    kinds: vec4f,
    molecular: vec4f,
    aerosol: vec4f,
    absorber: vec4f,
    planet: vec4f,
    rays: array<vec4f, 3>,
    mean: vec4f,
    maps: array<vec4f, 4>,
    motion: array<vec4f, 4>,
    high: array<vec4f, 4>,
    blend: vec4f,
    fieldSeed: vec4u,
}
struct Hemisphere {
    up: vec4f,
    side: vec4f,
    down: vec4f,
    beam: vec4f,
}
@group(0) @binding(12) var projectedMap: texture_2d_array<f32>;
@group(0) @binding(19) var environmentMap: texture_2d_array<f32>;
@group(0) @binding(37) var longitudeWrap: sampler;
@group(0) @binding(38) var<uniform> wx: OpticalState;
@group(0) @binding(39) var<uniform> irradiance: Hemisphere;

fn clearBeam() -> vec3f { return irradiance.beam.rgb; }
fn aerialRange() -> f32 { return select(32000.0, 64000.0, wx.fieldSeed.z != 0u); }

fn skyIrradiance(n: vec3f) -> vec3f {
    return mix(irradiance.side.rgb, select(irradiance.down.rgb, irradiance.up.rgb, n.z > 0.0), abs(n.z));
}

fn skyEnvironment(r: vec3f, lod: f32) -> vec3f {
    let uv = vec2f(atan2(r.y, r.x) * 0.15915494 + 0.5, 0.5 - asin(clamp(r.z, -1.0, 1.0)) * 0.31830989);
    let slice = i32(wx.blend.z);
    let now = textureSampleLevel(environmentMap, longitudeWrap, uv, slice, lod).rgb;
    if (wx.blend.w >= 1.0) { return now; }
    return mix(textureSampleLevel(environmentMap, longitudeWrap, uv, 1-slice, lod).rgb, now, wx.blend.w);
}

fn solarDisc(r: vec3f) -> vec3f {
    let halfPixel = wx.planet.w;
    let disc = 1.0 - smoothstep(0.00465 - halfPixel, 0.00465 + halfPixel, length(r - wx.sun.xyz));
    return (disc * 8.0 * wx.wind.w) * wx.source.rgb;
}

fn meanTransmission(z: f32) -> f32 {
    if (z <= wx.layers[0].x || wx.mean.w >= 1.0) { return wx.mean.w; }
    let base = vec3f(wx.layers[0].x, wx.layers[1].x, wx.layers[2].x);
    let top = vec3f(wx.layers[0].y, wx.layers[1].y, wx.layers[2].y);
    let t = pow(max(wx.mean.rgb, vec3f(0.00001)), clamp((top-z)/(top-base), vec3f(0), vec3f(1)));
    return t.x * t.y * t.z;
}

fn skyRadiance(origin: vec3f, r: vec3f) -> vec4f {
    var sky: vec3f;
    if (wx.flags.x == 1.0) {
        sky = thinCover(origin,r,clearBeam(),wx.planet.w);
    } else {
        sky = skyEnvironment(r, 0.0);
    }
    let disc = solarDisc(r);
    if (!any(disc > vec3f(0))) { return vec4f(sky, 0); }
    let beam = disc * clearBeam();
    let t = projectedSun(origin);
    return vec4f(sky + beam * t, saturate(dot(beam, vec3f(0.2126,0.7152,0.0722)) / 6.0) * t);
}

fn columnAt(q: vec2f, z: f32, index: u32) -> f32 {
    let map = wx.maps[index];
    let drift = wx.motion[index];
    let upper = wx.high[index];
    let uv = (q - map.xy) * map.z + 0.5;
    let a = textureSampleLevel(projectedMap, smoothly, uv - drift.xy * map.z, i32(map.w), 0.0);
    if (z <= wx.layers[0].x && upper.z > 0.0) { return a.a; }
    var t = a.rgb;
    if (upper.z == 0.0) {
        t.y = textureSampleLevel(projectedMap, smoothly, uv - drift.zw * map.z, i32(map.w), 0.0).g;
        t.z = textureSampleLevel(projectedMap, smoothly, uv - upper.xy * map.z, i32(map.w), 0.0).b;
    }
    if (z > wx.layers[0].x) {
        let base = vec3f(wx.layers[0].x, wx.layers[1].x, wx.layers[2].x);
        let top = vec3f(wx.layers[0].y, wx.layers[1].y, wx.layers[2].y);
        let left = clamp((top - z) / (top - base), vec3f(0), vec3f(1));
        t = pow(max(t, vec3f(0.00001)), left);
    }
    return t.x * t.y * t.z;
}

fn columnBlend(q: vec2f, z: f32, index: u32, weight: f32) -> f32 {
    let t = columnAt(q, z, index);
    if (weight >= 1.0) { return t; }
    return mix(columnAt(q, z, index+1u), t, weight);
}

fn mapEdge(q: vec2f, index: u32) -> f32 {
    let pos = abs(q - wx.maps[index].xy) * wx.maps[index].z;
    return smoothstep(0.425, 0.5, max(pos.x, pos.y));
}

fn projectedSun(p: vec3f) -> f32 {
    if (wx.mean.w >= 1.0 || wx.sun.z <= 0.0) { return 1.0; }
    let average = meanTransmission(p.z);
    if (wx.maps[0].z == 0.0 || wx.sun.z < 0.025) { return average; }
    let q = p.xy - p.z * wx.sun.xy / wx.sun.z;
    let edge = mapEdge(q, 0u);
    var result = average;
    let last = select(0, 1, edge >= 1.0);
    let first = select(0, 1, edge > 0.0 && wx.flags.x > 1.0);
    for (var i = first; i >= last; i--) {
        let index = 2u * u32(i);
        let t = columnBlend(q, p.z, index, wx.blend[i]);
        if (i == 0) { result = mix(t, result, edge); }
        else { result = mix(t, result, mapEdge(q, index)); }
    }
    return mix(average, result, smoothstep(0.025, 0.10, wx.sun.z));
}
