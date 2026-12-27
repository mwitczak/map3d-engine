@group(0) @binding(42) var cloudField: texture_2d_array<f32>;
@group(0) @binding(43) var periodic: sampler;

const PHOTOPIC = vec3f(0.2126, 0.7152, 0.0722);

fn opticalPhase(g: f32, cosine: f32) -> f32 {
    let a = max(0.0001, 1.0 + g*g - 2.0*g*cosine);
    return 0.07957747 * (1.0 - g*g) * inverseSqrt(a) / a;
}

/// Ray/slab interval in scene metres, including descents, parallel rays and starts inside.
fn cloudInterval(o: vec3f, r: vec3f, d: f32, i: u32) -> vec2f {
    let band = wx.layers[i];
    if (band.z <= 0.0 || band.w <= 0.0) { return vec2f(0); }
    if (abs(r.z) < 1e-6) {
        if (o.z < band.x || o.z > band.y) { return vec2f(0); }
        return vec2f(0.0, min(d, sqrt(2.0*wx.planet.x*(band.y-band.x))));
    }
    let t = (band.xy - o.z) / r.z;
    let start = max(0.0, min(t.x, t.y));
    let end = min(d, max(t.x, t.y));
    return vec2f(start, min(end, start + sqrt(2.0*wx.planet.x*(band.y-band.x))));
}

/// The generator approximates uniform area ranks. Keep the transition narrow for sparse cover.
fn coverageMask(rank: f32, cover: f32) -> f32 {
    let width = min(0.062, min(cover, 1.0-cover));
    if (width < 0.00001) { return step(0.5, cover); }
    // Offset the transition so T=0.5 at the nominal boundary for tau near six.
    return smoothstep(-0.4*width, 1.6*width, rank - (1.0-cover));
}

fn strandDetail(uv: vec2f, axis: vec2f, lod: f32) -> f32 {
    let aligned = vec2f(dot(axis, uv), dot(vec2f(-axis.y,axis.x), uv));
    return textureSampleLevel(cloudField, periodic, aligned*vec2f(1.0,6.0), 0, lod+3.0).w;
}

fn filteredSheet(xy: vec2f, i: u32, lod: f32) -> f32 {
    let uv = (xy - wx.offsets[i].xy) / 32000.0;
    let field = textureSampleLevel(cloudField, periodic, uv, 0, lod);
    if (wx.kinds[i] == 3.0) { return wx.layers[i].z * (0.95 + 0.1*field.w); }
    let detail = textureSampleLevel(cloudField, periodic, uv*vec2f(4.0, 4.0), 0, lod+2.0).w;
    var rank = field[i];
    if (wx.kinds[i] == 2.0) {
        // A rotating non-integral basis breaks periodicity on offset wraps.
        // Blend its two integer neighbours and fade to isotropy at calm.
        let axis = wx.flags.zw;
        let fraction = fract(axis);
        let t = smoothstep(0.0,1.0,max(fraction.x,fraction.y));
        let strands = mix(strandDetail(uv,floor(axis),lod),strandDetail(uv,ceil(axis),lod),t);
        let fibre = mix(detail,strands,smoothstep(0.0,0.25,length(wx.wind.xy)));
        // A thin veil has a soft edge. A hard threshold would turn a
        // minified strand into isolated bright pixels near the horizon.
        let cover = wx.layers[i].z;
        let width = min(0.21, 0.40*sqrt(cover));
        let occupancy = smoothstep(-width, max(width,0.0001), rank - (1.0-cover) + (fibre-0.5)*0.14);
        return mix(occupancy,1.0,smoothstep(0.86,1.0,cover)) * (0.32 + fibre*1.36) * (0.64+0.72*detail);
    }
    return coverageMask(rank + (detail-0.5)*0.18, wx.layers[i].z) * (0.72+0.56*detail);
}

fn sheetMask(xy: vec2f, i: u32) -> f32 { return filteredSheet(xy,i,-3.0); }

fn sheetSource(r: vec3f, i: u32, mask: f32, beam: vec3f) -> vec3f {
    let tau = wx.layers[i].w * mask;
    let up = clamp(r.z, 0.0, 1.0);
    let diffuse = vec3f(0.83,0.94,1.12) * (dot(wx.source.rgb, PHOTOPIC)*0.20 + 0.019*wx.kinds.w);
    if (wx.kinds[i] == 3.0) {
        // Broad illumination under stratus with grazing darkening and a brighter sunlit top.
        let dome = 0.48 + 1.37*sqrt(up);
        let underside = dome * (1.07 - 0.043*min(tau, 12.0));
        return diffuse * mix(underside, 1.15, smoothstep(0.0,0.16,-r.z));
    }
    let phase = min(1.6, opticalPhase(wx.offsets[i].w, dot(r, wx.sun.xyz)));
    return diffuse * 0.60 + beam * (wx.wind.w * (phase + 0.072) * exp(-0.09*tau));
}

/// The fast tier uses a plane-parallel air mass with a finite grazing limit.
fn opticalColumn(h: f32, mu: f32) -> vec3f {
    let molecular = wx.molecular.rgb * wx.molecular.w * exp(-h/wx.molecular.w);
    let haze = wx.aerosol.rgb * wx.aerosol.w * exp(-h/wx.aerosol.w);
    return (molecular + haze + wx.absorber.rgb*15000.0) / sqrt(mu*mu+0.0016);
}

fn fastBeam() -> vec3f {
    return exp(-opticalColumn(max(0.0,wx.planet.y),wx.sun.z));
}

fn fastSky(r: vec3f, beam: vec3f) -> vec3f {
    let mu = dot(r,wx.sun.xyz);
    let tr = exp(-opticalColumn(max(0.0,wx.eye.z+wx.planet.y),r.z));
    let diffuse = 0.08 + 0.058*mu*mu + 0.055*opticalPhase(0.68,mu);
    let ground = wx.absorber.w * (max(0.0,wx.sun.z)*0.31831*beam + 0.05);
    // Approximate the directional integral of the volume path in one tap.
    let scatter = diffuse * (1.0-tr) * (0.8+0.65*beam) * vec3f(2.12,2.44,3.27);
    return wx.source.rgb * mix(ground,scatter,smoothstep(-0.15,0.0,r.z)) + vec3f(0.006,0.012,0.039)*wx.kinds.w;
}

// A few sections through the coverage field give the fast sky rounded tops
// and dark bases. Reuse the same column at the solar intercept for shadows.
// Integer octave transforms preserve the field's wrap as clouds travel.
fn brokenCloud(color: vec3f, origin: vec3f, r: vec3f, hit: vec2f, beam: vec3f, pixel: f32) -> vec3f {
    let band = wx.layers[0];
    let visible = 1.0 - smoothstep(4100.0, 21000.0, hit.x);
    if (visible <= 0.0) { return color; }
    let footprint = max(0.0, pixel * (hit.x + hit.y) / r.z);
    let towards = wx.sun.xy / max(wx.sun.z, 0.22) / 32000.0;
    let phase = min(1.7, opticalPhase(wx.offsets[0].w, dot(r, wx.sun.xyz)));
    let direct = beam * (wx.mean.y * wx.mean.z * wx.wind.w * (0.32 + 0.83*phase));
    let diffuse = wx.source.rgb * wx.wind.z * vec3f(0.073, 0.100, 0.139) + vec3f(0.008*wx.kinds.w);
    let thickness = band.y - band.x;
    let drift = wx.offsets[0].xy;
    let strength = wx.offsets[0].z;
    var radiance = vec3f(0);
    var clear = 1.0;
    for (var k = 0u; k < 4u; k++) {
        let u = (f32(k) + 0.5) * 0.25;
        let depth = mix(hit.x, hit.y, u);
        let uv = (origin.xy + r.xy*depth - drift) / 32000.0;
        let field = textureSampleLevel(cloudField, periodic, uv, 0, 0.0);
        // A broad modulation leaves clear blue lanes between cloud banks.
        // The slow pattern repeats in 96 km, one third of the drift wrap.
        let group = textureSampleLevel(cloudField, periodic, uv/3.0, 0, 0.0).z;
        let border = field.x + band.z - 1.0 + (group-0.53)*0.46;
        if (border < -0.40) { continue; }
        let n = textureSampleLevel(cloudField, periodic, uv*5.0 + u*0.017, 0, 0.0);
        let q = vec2f(uv.x-uv.y,uv.x+uv.y);
        let rough = textureSampleLevel(cloudField, periodic, q*13.0 + n.yz*0.012, 0, 0.0).w - 0.5;
        let erosion = (n.w-0.5)*0.43 + rough*0.32*(1.0 - smoothstep(12.0,78.0,footprint));
        let shape = border + strength * erosion + 0.060 - 0.27*u*u;
        let fill = smoothstep(-0.15, 0.21, shape);
        if (fill <= 0.0) { continue; }
        let opacity = 1.0 - exp(-0.25*band.w*fill*fill / max(0.12,r.z));
        let delta = towards * (thickness * (1.0-u));
        let shoulder = textureSampleLevel(cloudField, periodic, uv+0.32*delta, 0, 0.0).x;
        let cap = textureSampleLevel(cloudField, periodic, uv+0.81*delta, 0, 0.0).x;
        let shade = smoothstep(-0.16, 0.26, 0.67*shoulder + 0.33*cap + band.z - 1.08);
        let tau = band.w * (1.0-u) * (0.16*fill + 0.47*shade) / max(0.18, wx.sun.z);
        let lit = direct * (0.075 + exp(-0.8*tau));
        let ambient = diffuse * (1.15 - 0.55*fill + 0.46*u + 0.15*(n.w-0.5));
        radiance += clear * opacity * (lit + ambient);
        clear *= 1.0-opacity;
        if (clear < 0.015) { break; }
    }
    let haze = exp(-0.000113 * hit.x);
    return mix(color, radiance + clear*color, visible * haze);
}

fn cloudSheet(color: vec3f, origin: vec3f, r: vec3f, i: u32, beam: vec3f, pixel: f32) -> vec3f {
    let hit = cloudInterval(origin,r,120000.0,i);
    if (hit.y <= hit.x) { return color; }
    if (wx.fieldSeed.w != 0u && i == 0u && wx.kinds.x == 0.0 && origin.z < wx.layers[0].x) {
        return brokenCloud(color, origin, r, hit, beam, pixel);
    }
    let p = origin + r*(0.5*(hit.x+hit.y));
    let band = wx.layers[i];
    let mask = sheetMask(p.xy,i);
    var t = exp(-mask*band.w*(hit.y-hit.x)/(band.y-band.x));
    let broken = wx.flags.x == 1.0 && wx.kinds[i] == 0.0;
    if (broken) {
        // A broken edge covers only a fraction of the footprint. Slant
        // depth through that fraction cannot make the empty part opaque.
        t = mix(1.0,t,smoothstep(0.0,0.68,mask));
    }
    if (pixel > 0.0 && wx.kinds[i] != 3.0) {
        // A grazing screen pixel can subtend many cells in the sheet.
        // Fade unresolved structure to the mean transmission of the band.
        let footprint = pixel * (hit.x+hit.y) / max(0.01,abs(r.z));
        let mean = mix(1.0, exp(-band.w*(hit.y-hit.x)/(band.y-band.x)),band.z);
        t = mix(t,mean,smoothstep(90.0,320.0,footprint));
    }
    let above = select(1.0,wx.mean.z,i<2u) * select(1.0,wx.mean.y,i==0u);
    if (broken) {
        // One displaced coverage tap estimates the slant column above
        // the lit shoulder. The fast path never samples a 3D field.
        let depthM = (band.y-band.x) * 0.32;
        let towards = wx.sun.xy / max(wx.sun.z,0.15);
        let uv = (p.xy + towards*depthM - wx.offsets[i].xy)/32000.0;
        let rank = textureSampleLevel(cloudField,periodic,uv,0,0.0).x;
        let over = smoothstep(-0.20,0.24,rank+band.z-1.0);
        let tau = band.w * (0.18*mask + 0.32*over) / max(wx.sun.z,0.15);
        let phase = min(1.6,opticalPhase(wx.offsets[i].w,dot(r,wx.sun.xyz)));
        let direct = beam * (above*wx.wind.w*(0.23 + 0.70*phase)*exp(-0.42*tau));
        let ambient = wx.source.rgb * wx.wind.z * vec3f(0.059,0.080,0.110);
        return mix(ambient + direct + vec3f(0.012*wx.kinds.w),color,t);
    }
    return mix(sheetSource(r,i,mask,beam*above),color,t);
}

fn thinCover(origin: vec3f, r: vec3f, beam: vec3f, pixel: f32) -> vec3f {
    var color = fastSky(r,beam);
    for (var j=0u; j<3u; j++) {
        let i = select(j,2u-j,r.z>0.0);
        color = cloudSheet(color,origin,r,i,beam*wx.source.rgb,pixel);
    }
    return color;
}
