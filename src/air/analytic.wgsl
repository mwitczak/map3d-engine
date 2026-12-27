// Shared by the fast material path, reflected rays and the local volume.
// Returns the exact mean density of an exponential capped below its base.
fn meanDensity(z0: f32, z1: f32, layer: vec4f) -> f32 {
    let lo = min(z0, z1);
    let hi = max(z0, z1);
    let start = max(lo, layer.x);
    let above = max(0.0, hi - start);
    // Compute the fraction in metres. Subtracting two normalized heights
    // can round a nearly horizontal segment above the bank down to zero.
    var share = 1.0;
    if (lo < layer.x) { share = above / max(hi - lo, 1e-10); }
    let a = (start - layer.x) / layer.y;
    let delta = above / layer.y;
    var upper = exp(-a - 0.5 * delta);
    if (delta > 0.01) { upper = exp(-a) * ((1.0 - exp(-delta)) / delta); }
    return mix(1.0, upper, share * (1.0-layer.w));
}

fn airColumn(layer: vec4f, z0: f32, z1: f32) -> f32 {
    if (layer.z == 0.0) { return 0.0; }
    return layer.z * meanDensity(z0, z1, layer);
}

fn surfaceSun() -> vec3f {
    if (view.grade.w > 0.0) { return view.direct.rgb * clearBeam(); }
    return view.direct.rgb;
}

fn surfaceSky(n: vec3f) -> vec3f {
    if (view.grade.w > 0.0) { return skyIrradiance(n); }
    return mix(vec3f(0.14, 0.11, 0.08), vec3f(0.37, 0.45, 0.54), n.z * 0.5 + 0.5) * view.ambient.xyz;
}

// Reflections start where the ray crosses the plane, never at the virtual eye.
fn airOrigin(p: vec3f) -> vec3f {
    var start = view.eye.xyz;
    if (view.extra.w > 0.0) {
        start += (p - start) * clamp((view.volume.y - start.z) / max(p.z - start.z, 0.0001), 0.0, 1.0);
    }
    return start;
}

fn terrainUV(p: vec2f) -> vec2f { return (p - wx.terrain.xy) / max(0.001, wx.terrain.w) + 0.5; }

fn terrainEdge(uv: vec2f) -> f32 {
    let d = abs(uv - 0.5);
    return 1.0 - smoothstep(0.44, 0.5, max(d.x, d.y));
}

// On the small profile the third slice carries packed bare earth. Missing
// coverage fades only the shallow bank. No field means a uniform test plane.
fn coarseGround(p: vec2f) -> vec2f {
    if (wx.terrain.w == 0.0 || wx.flags.x != 1.0) { return vec2f(0, 1); }
    let uv = terrainUV(p);
    let texel = textureSampleLevel(projectedMap, smoothly, uv, 2, 0.0);
    let h = dot(texel.rg, vec2f(4080.0, 15.9375)) / max(texel.a, 0.0001) - 2048.0;
    return vec2f(wx.terrain.z + h, 2.0 * texel.b * terrainEdge(uv));
}

// Integral of extinction and scattering for this segment. An absorbing
// bank also attenuates the background, but contributes no fog radiance.
fn fastAir(a: vec3f, b: vec3f, sky: bool, ray: vec3f) -> vec4f {
    let mid = (a + b) * 0.5;
    var sigma = vec2f(0);
    if (!sky) {
        let h = max(0.0, mid.z + wx.planet.y);
        let clear = wx.molecular.xyz * exp(-h / wx.molecular.w) + wx.aerosol.xyz * exp(-h / wx.aerosol.w);
        sigma += vec2f(dot(clear, vec3f(0.2126, 0.7152, 0.0722)));
    }
    for (var i = 0u; i < 2u; i++) {
        let l = wx.mist[i];
        if (l.z == 0.0) { continue; }
        var ground = vec2f(0, 1);
        if (wx.scatter[i].z > 0.0) { ground = coarseGround(mid.xy); }
        sigma += vec2f(1.0, wx.scatter[i].x) * (ground.y * airColumn(l, a.z - ground.x, b.z - ground.x));
    }
    let source = mistColor(ray) * (sigma.y / max(1e-12,sigma.x));
    return vec4f(source, exp(-sigma.x * distance(a, b)));
}

fn mistDiffuse(ray: vec3f) -> vec3f {
    let up = skyIrradiance(vec3f(0, 0, 1));
    // The light reaching haze under an opaque roof of stratus has a
    // grazing falloff like that of the diffuse sky above it.
    let clear = up * vec3f(0.92, 0.99, 1.12);
    if (wx.kinds.x == 3.0 && wx.eye.z < wx.layers[0].y) {
        let deck = wx.layers[0];
        let fraction = min(1.0, (deck.y - wx.eye.z) / (deck.y - deck.x));
        let ceiling = up * (0.32 + 0.62*sqrt(max(0.0,ray.z)));
        return mix(ceiling, clear, exp(-deck.w * fraction));
    }
    return clear;
}

fn mistColor(ray: vec3f) -> vec3f {
    let forward = max(0.0, dot(ray, view.sun.xyz));
    return mistDiffuse(ray) + surfaceSun() * wx.mean.w * (0.024 + 0.10 * pow(forward, 8.0));
}

fn thinSky(ray: vec3f) -> vec4f {
    let start = airOrigin(view.eye.xyz + ray * 32000.0);
    let clear = skyRadiance(start, ray);
    if (wx.mist[0].z + wx.mist[1].z <= 0.0) { return clear; }
    var d = 8000.0;
    // The closed ceiling bounds the inversion seen below it.
    if (wx.kinds.x == 3.0 && ray.z > 0.0 && start.z < wx.layers[0].x) {
        let nearer = min(d, (wx.layers[0].x - start.z) / ray.z);
        d = mix(nearer, d, exp(-wx.layers[0].w / ray.z));
    }
    let air = fastAir(start, start + ray * d, true, ray);
    return mix(vec4f(air.rgb, 0), clear, air.w);
}
