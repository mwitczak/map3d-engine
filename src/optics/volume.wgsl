@group(0) @binding(40) var cloudBody: texture_3d<f32>;
@group(0) @binding(41) var cloudErosion: texture_3d<f32>;
@group(0) @binding(44) var transmittanceLut: texture_2d<f32>;
@group(0) @binding(45) var multipleLut: texture_2d<f32>;
@group(0) @binding(46) var skyViewLut: texture_2d<f32>;
@group(0) @binding(47) var aerialLut: texture_3d<f32>;

/// Linear-light calibration to the renderer's incident power scale. The
/// identical factor on finite segments and the sky keeps subtraction valid.
const AIR_RADIANCE = 4.1;
const AIR_HEIGHT = 100000.0;
fn heightCoord(h: f32) -> f32 { return sqrt(clamp(h / AIR_HEIGHT, 0.0, 1.0)); }

fn tangentMu(h: f32) -> f32 {
    return -sqrt(h * (2.0 * wx.planet.x + h)) / (wx.planet.x + h);
}

fn solarTransmission(h: f32, mu: f32) -> vec3f {
    let tangent = tangentMu(h);
    if (mu < tangent) { return vec3f(0); }
    let u = sqrt(max(0.0, (mu-tangent)/(1.0-tangent)));
    return textureSampleLevel(transmittanceLut, smoothly, vec2f(u, heightCoord(h)), 0.0).rgb;
}

fn isotropicReturn(h: f32, mu: f32) -> vec3f {
    return textureSampleLevel(multipleLut, smoothly, vec2f(0.5+0.5*mu, heightCoord(h)), 0.0).rgb;
}

struct AirCoefficients {
    extinction: vec3f,
    scattering: vec3f,
    directed: vec3f,
}

fn airAt(h: f32, cosine: f32) -> AirCoefficients {
    let rayleigh = wx.molecular.rgb * exp(-h / wx.molecular.w);
    let mie = wx.aerosol.rgb * exp(-h / wx.aerosol.w);
    let ozone = wx.absorber.rgb * max(0.0, 1.0-abs(h-25000.0)/15000.0);
    let phase = 0.0596831 * (1.0 + cosine*cosine);
    return AirCoefficients(rayleigh + mie + ozone, rayleigh + mie * wx.planet.z,
        rayleigh * phase + mie * wx.planet.z * opticalPhase(0.76, cosine));
}

fn clearStep(h: f32, mu: f32, cosine: f32, ds: f32) -> vec4f {
    let c = airAt(h, cosine);
    let tr = exp(-ds * c.extinction);
    let source = c.directed * solarTransmission(h, mu) + c.scattering * isotropicReturn(h, mu);
    let weight = select(vec3f(ds), (1.0 - tr) / max(c.extinction, vec3f(1e-12)), c.extinction * ds > vec3f(0.0001));
    return vec4f(AIR_RADIANCE * wx.source.rgb * source * weight, dot(tr, PHOTOPIC));
}

fn clearInterval(p: vec3f, r: vec3f, ds: f32) -> vec4f {
    return clearStep(max(0.0, wx.planet.y + p.z + 0.5*r.z*ds), wx.sun.z, dot(r, wx.sun.xyz), ds);
}

fn clearAir(uv: vec2f, d: f32) -> vec4f {
    let slice = sqrt(clamp(d/aerialRange(), 0.0, 1.0)) * 32.0;
    let i = floor(slice);
    let t = (slice*slice - i*i) / (2.0*i + 1.0);
    let a = textureSampleLevel(aerialLut, smoothly, vec3f(uv, (i+t-0.5)/32.0), 0.0);
    if (i < 1.0) { return mix(vec4f(0,0,0,1), a, t); }
    return a;
}

fn skyElevation() -> f32 {
    return asin(tangentMu(max(wx.eye.z + wx.planet.y, 0.0)));
}

fn skyCosine(r: vec3f) -> f32 {
    let planar = max(1e-12, dot(r.xy,r.xy) * dot(wx.sun.xy,wx.sun.xy));
    return clamp(dot(r.xy,wx.sun.xy) * inverseSqrt(planar), -1.0, 1.0);
}

/// Fold azimuth around the sun and concentrate samples at the apparent limb.
fn skyWithoutDisc(r: vec3f) -> vec3f {
    let horizon = skyElevation();
    let angle = asin(clamp(r.z, -1.0, 1.0)) - horizon;
    let range = max(0.0001, 1.57079633 - sign(angle)*horizon);
    let uv = vec2f(acos(skyCosine(r)) / 3.14159265, 0.5 + 0.5*sign(angle)*sqrt(abs(angle)/range));
    return textureSampleLevel(skyViewLut, smoothly, uv, 0.0).rgb;
}

fn clearSky(r: vec3f) -> vec4f {
    let beam = solarDisc(r) * solarTransmission(max(0.0, wx.eye.z+wx.planet.y), wx.sun.z);
    return vec4f(skyWithoutDisc(r) + beam, saturate(dot(beam, PHOTOPIC) / 6.0));
}

fn sheetOptics(o: vec3f, r: vec3f, d: f32, i: u32) -> vec4f {
    let hit = cloudInterval(o, r, d, i);
    if (hit.y <= hit.x) { return vec4f(0,0,0,1); }
    let p = o + r * (0.5*(hit.x+hit.y));
    // The compressed footprint at grazing angles can cross many cells.
    // Filter the field before thresholding, including the finer strand axes.
    let footprint = wx.planet.w*(hit.x+hit.y) / sqrt(max(abs(r.z),0.025));
    let mask = filteredSheet(p.xy, i, log2(max(footprint,0.01)/62.5));
    let band = wx.layers[i];
    let t = exp(-mask * band.w * (hit.y-hit.x)/(band.y-band.x));
    let above = select(1.0, wx.mean.z, i < 2u) * select(1.0, wx.mean.y, i == 0u);
    let beam = solarTransmission(max(0.0, p.z + wx.planet.y), wx.sun.z) * wx.source.rgb * above;
    return vec4f(sheetSource(r,i,mask,beam)*(1.0-t), t);
}

/// Common un-eroded profile for the visible low cloud, self-shadow and projected shade.
fn coarseCloud(p: vec3f, stepM: f32) -> f32 {
    let band = wx.layers[0];
    let depth = band.y-band.x;
    let xy = p.xy - wx.offsets[0].xy;
    let lod = max(0.0, log2(max(stepM, 1.0) / 62.5));
    let weather = textureSampleLevel(cloudField, periodic, xy / 32000.0, 0, lod);
    let local = textureSampleLevel(cloudField, periodic, xy / 32000.0, 1, lod);
    let base = 0.11 * local.x;
    let altitude = (p.z-band.x)/depth - base;
    let surplus = weather.r - (1.0-band.z);
    if (altitude <= 0.0 || surplus < -0.49) { return 0.0; }
    // A broad rising core and smaller, lower lobes share one condensation
    // level. Taper toward the dry edges instead of extruding a 2D outline.
    let bodyUV = vec3f(xy + (local.ww-local.xy)*175.0, p.z) / 3200.0;
    let body = textureSampleLevel(cloudBody, periodic, bodyUV, max(0.0, log2(max(stepM,1.0)/25.0)));
    // Leave enough energy in the 100 and 200 m lobes for slant views of
    // the underside. The common mips suppress them on long intervals.
    let relief = dot(body, vec4f(0.35,0.18,0.23,0.24)) - 0.5;
    let energy = smoothstep(-0.15,0.44,surplus + 0.45*relief);
    let thickness = min(1.0-base, 0.32 + 0.48*energy + 0.16*local.y + 0.32*relief);
    let h = (altitude + 0.12*(body.w-0.5)*smoothstep(0.0,0.08,altitude))/thickness;
    if (h>=1.0) { return 0.0; }
    let edge = (h-0.31)*(h-0.31);
    let rank = weather.r + relief * 0.82 - edge * 0.37;
    // Filter the threshold as well as its input. Wide intervals cross
    // mixed cells, especially on the penumbra of a distant billow.
    let width = min(0.17, 0.046 + stepM*0.00072);
    var mask = smoothstep(-0.45*width,1.55*width,rank+band.z-1.0);
    if (band.z > 0.94) { mask = mix(mask,1.0,smoothstep(0.94,1.0,band.z)); }
    // Normalize the vertical integral of both smooth ramps.
    let profile = smoothstep(0.0,0.16,h) * (1.0-smoothstep(0.42,1.0,h)) / (0.63*thickness);
    return mask * profile * (0.62+0.45*local.z+0.21*energy) * band.w / depth;
}

fn cloudDensity(p: vec3f, stepM: f32) -> f32 {
    let coarse = coarseCloud(p, 0.40*stepM);
    if (coarse <= 0.0) { return 0.0; }
    let uv = vec3f(p.xy-wx.offsets[0].xy, p.z) / 180.0;
    let noise = textureSampleLevel(cloudErosion, periodic, uv, log2(max(0.34*stepM, 5.625)/5.625));
    // Remove wisps preferentially at partially filled boundaries. The
    // un-eroded profile remains an upper bound for projected shadows.
    let erosion = max(0.0, 0.58 - dot(noise.xyz, vec3f(0.50,0.32,0.18)));
    let band = wx.layers[0];
    return max(0.0, coarse - 3.2 * erosion * wx.offsets[0].z * band.w / (band.y-band.x));
}

fn cloudLight(p: vec3f, r: vec3f, samples: u32) -> vec3f {
    let band = wx.layers[0];
    let height = clamp((p.z-band.x)/(band.y-band.x), 0.0, 1.0);
    let ds = min(5000.0, max(0.0, band.y-p.z) / max(wx.sun.z,0.05)) / f32(max(samples,1u));
    var depth = 0.0;
    for (var k = 0u; k < samples; k++) {
        depth += ds * coarseCloud(p + wx.sun.xyz * ((0.5+f32(k))*ds), ds*0.35);
    }
    let h = max(0.0, p.z + wx.planet.y);
    let mu = dot(r, wx.sun.xyz);
    let phase = 0.85*opticalPhase(wx.offsets[0].w, mu) + 0.15*opticalPhase(-0.20, mu);
    let sun = solarTransmission(h, wx.sun.z) * (wx.mean.y * wx.mean.z);
    let direct = sun * (0.72*phase*exp(-depth) + 0.28*opticalPhase(0.32,mu)*exp(-0.22*depth));
    let diffuse = isotropicReturn(h, wx.sun.z) + vec3f(0.064,0.079,0.098) * (0.42 + 1.15*height)
        + vec3f(wx.absorber.w * 0.12 * (1.0-height));
    // High-albedo droplets also return broad multiple-scattered light
    // near the illuminated rim. Keep that term out of the night source.
    let rim = sun * (0.12 * exp(-0.41*depth));
    return wx.source.rgb * ((direct + rim)*wx.wind.w + diffuse*wx.wind.z) + vec3f(0.012*wx.kinds.w);
}
