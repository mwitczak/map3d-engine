@group(1) @binding(0) var<uniform> ocean: OceanData;
@group(1) @binding(1) var travelMap: texture_2d_array<f32>;
@group(1) @binding(2) var waveMap: texture_2d_array<f32>;
@group(1) @binding(3) var seaFloor: texture_2d<f32>;
@group(1) @binding(4) var oceanRepeat: sampler;

override boundedWater: bool = false;

struct SeaPoint {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) anchor: vec2f,
    @location(2) crest: vec2f,
}

fn across(v: vec2f) -> vec2f { return vec2f(-v.y, v.x); }

fn floorCell(p: vec2f) -> vec2f {
    let v = ocean.grid.zw;
    let q = p - ocean.grid.xy;
    return vec2f(dot(q,v), dot(q,across(v)));
}

fn outsideSurvey(p: vec2f) -> bool {
    let cell = floorCell(p);
    return any(cell < vec2f(0)) || any(cell > vec2f(textureDimensions(seaFloor)) - 1.0);
}

fn depthExposure(p: vec2f) -> vec2f {
    let cell = floorCell(p);
    let size = vec2f(textureDimensions(seaFloor));
    let texel = textureSampleLevel(seaFloor, smoothly, (cell + 0.5) / size, 0.0).rg;
    let away = max(-cell, cell - (size - 1.0));
    let deep = smoothstep(0.0, 20.0, max(away.x, away.y));
    return vec2f(mix(texel.x, 200.0, deep), mix(1.0, texel.y, ocean.water.w));
}

fn fieldPosition(anchor: vec2f, depth: f32, sea: WaveField) -> vec2f {
    let u = sea.wind.xy;
    let p = vec2f(dot(anchor,u), dot(anchor,across(u)));
    let lengthM = sea.shape.y;
    let delay = 0.34 * lengthM * exp(-max(0.0, depth) / (0.105 * lengthM));
    let swell = p / lengthM;
    let bend = mottling(swell * vec2f(0.19,0.27));
    let shear = mottling(swell * vec2f(0.79,0.63) + vec2f(12.7,-8.4));
    return p + vec2f(delay, 0) + lengthM * (vec2f(0.91,0.47)*bend + vec2f(-0.08,0.18)*shear);
}

fn travel(anchor: vec2f, depth: f32, index: u32, spacing: f32) -> vec4f {
    let sea = ocean.waves[index];
    if (sea.wind.w == 0.0) { return vec4f(0); }
    let p = fieldPosition(anchor, depth, sea);
    var total = vec4f(0);
    for (var j = 0u; j < 4u; j++) {
        let span = sea.span[j];
        let fade = 1.0 - smoothstep(0.011, 0.043, spacing / span);
        if (fade <= 0.0) { break; }
        let uv = p / span + 0.5 / vec2f(textureDimensions(travelMap));
        total += fade * textureSampleLevel(travelMap, oceanRepeat, uv, 1u + 4u*index + j, 0.0);
    }
    let direction = sea.wind.xy;
    let xy = total.x * direction + total.y * across(direction);
    return vec4f(xy, total.zw);
}

@vertex fn oceanVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) strip: u32) -> SeaPoint {
    let m = ocean.mesh;
    let ring = strip + (vertex & 1u);
    let angle = 6.28318531 * f32((vertex >> 1u) % u32(m.x)) / m.x;
    let coord = f32(ring) * m.w - log2(1.0 + m.y/m.z);
    let gap = m.z * (exp2(abs(coord)) - 1.0);
    let radius = select(max(0.0,m.y + sign(coord)*gap),0.0,ring == 0u);
    let spacing = max(radius * 6.28318531 / m.x, (gap + m.z) * (exp2(m.w) - 1.0));
    let anchor = view.eye.xy + radius * vec2f(cos(angle), sin(angle));
    let bed = depthExposure(anchor);
    let height = mix(ocean.waves[1].wind.w, ocean.waves[0].wind.w, bed.y);
    var wave = vec4f(0);
    if (bed.y > 0.0) { wave += bed.y * travel(anchor, bed.x, 0u, spacing); }
    if (bed.y < 1.0) { wave += (1.0 - bed.y) * travel(anchor, bed.x, 1u, spacing); }
    let reach = max(0.001, height);
    let shoal = max(0.0, bed.x) / reach;
    let envelope = min(1.0, 0.22 + 0.55 * shoal) * smoothstep(-0.42, 0.0, bed.x / reach);
    let clearance = abs(view.eye.z-ocean.surface.x + dot(view.eye.xy,view.eye.xy)*ocean.surface.y);
    let shelter = 1.0 - smoothstep(0.0, max(0.01, height), clearance);
    let lateral = 1.0 - shelter * (1.0-smoothstep(0.0,0.6+height,radius));
    let xy = anchor + wave.xy * (envelope*lateral);
    let mean = ocean.surface.x - dot(xy, xy) * ocean.surface.y;
    let wash = 1.0 - smoothstep(0.06,0.64,abs(bed.x) / reach);
    let reachSand = smoothstep(0.0,0.12,-bed.x / reach);
    let runup = max(0.0, 0.04*wave.z + 0.11*wave.w + (0.094 + 0.149*reachSand)*height);
    var z = mean + mix(wave.z * envelope, min(0.36,runup), wash);
    z = mix(min(z, view.eye.z - 0.16), z, smoothstep(0.0, 0.36 + 0.52*height, radius));
    let p = vec3f(xy, z);
    return SeaPoint(view.vp * vec4f(p, 1), p, anchor, wave.zw / reach);
}

struct WavePixel {
    step: vec2f,
    major: f32,
    minor: f32,
}

fn wavePixel(dx: vec2f, dy: vec2f) -> WavePixel {
    let xx = dot(dx,dx);
    let yy = dot(dy,dy);
    let xy = dot(dx,dy);
    let eigen = 0.5 * (xx + yy + length(vec2f(xx-yy,2.0*xy)));
    let major = max(0.0001,sqrt(eigen));
    let minor = clamp(abs(dx.x*dy.y-dx.y*dy.x)/major,0.0001,major);
    let v = select(vec2f(xy,eigen-xx), vec2f(eigen-yy,xy), xx >= yy);
    let axis = v / max(1e-14,length(v));
    return WavePixel(dx*axis.x + dy*axis.y, major, minor);
}

struct Waves {
    moments: vec4f,
    crest: vec4f,
    fronts: vec4f,
    resolved: f32,
}

fn waveMoments(anchor: vec2f, depth: f32, pixel: WavePixel, index: u32) -> Waves {
    let sea = ocean.waves[index];
    if (sea.wind.w == 0.0) { return Waves(vec4f(0),vec4f(0),vec4f(0),0.0); }
    let p = fieldPosition(anchor, depth, sea);
    let u = sea.wind.xy;
    let base = slopeBase(index);
    let size = f32(textureDimensions(waveMap).x);
    let extent = pixel.major;
    // Let the mip chain carry unresolved slope variance on small inland
    // waves. Keep both spectra through the transition into sheltered water.
    let lake = boundedWater && compactShading() && sea.wind.w <= 0.2;
    let count = select(select(3u,5u,ocean.surface.z > 0.0),1u,lake);
    let stretch = (1.0-smoothstep(0.44,0.84,pixel.minor/extent))
        * smoothstep(1.0,2.0,extent*size/sea.span.y);
    let width = mix(extent, max(pixel.minor,extent/f32(count)), stretch);
    let levels = log2(vec2f(width*size)/sea.span.xy);
    let taps = select(count,1u,stretch == 0.0 || width >= sea.span.x);
    let step = vec2f(dot(pixel.step,u),dot(pixel.step,across(u))) * (stretch/f32(count));
    let resolved = (1.0-smoothstep(1.0,3.0,extent*size/sea.span.x))
        * select(1.0,1.0-smoothstep(0.03,0.12,extent),lake);
    var ripples = vec4f(0);
    for (var j = 2u; j < 4u; j++) {
        let span = sea.span[j];
        let uv = p / span + 0.5 / size;
        let level = log2(extent * size / span);
        let s = textureSampleLevel(waveMap,oceanRepeat,uv,base+j,level);
        ripples += vec4f(s.xy, max(0.0, s.z - dot(s.xy, s.xy)), s.w*resolved);
    }
    var swell = vec4f(0);
    var chop = vec4f(0);
    var peaks = vec4f(0);
    var fronts = vec3f(0);
    for (var k = 0u; k < taps; k++) {
        let at = p + (f32(k) - 0.5*f32(taps-1u))*step;
        let uv = at / sea.span.x + 0.5/size;
        let shortUV = at / sea.span.y + 0.5/size;
        let band = textureSampleLevel(waveMap,oceanRepeat,shortUV,base+1u,levels.y);
        let crest = textureSampleLevel(waveMap,oceanRepeat,uv,base+4u,levels.x);
        let longBand = textureSampleLevel(waveMap,oceanRepeat,uv,base,levels.x);
        var detail = vec3f(0);
        if (resolved > 0.0) {
            detail = textureSampleLevel(waveMap,oceanRepeat,shortUV,base+5u,levels.y).xyz;
            let compression = longBand.w + detail.z + ripples.w;
            fronts += crestFoam(crest.xy + detail.xy, compression, sea.wind.z);
        }
        swell += longBand;
        chop += vec4f(band.xyz,detail.z*resolved);
        peaks += vec4f(crest.xy + detail.xy*resolved,crest.z*band.w,crest.w);
    }
    let weight = 1.0/f32(taps);
    swell *= weight;
    chop *= weight;
    peaks *= weight;
    var frontArea = 0.0;
    if (resolved > 0.0) {
        frontArea = textureLoad(waveMap,vec2i(0),base+5u,i32(textureNumLevels(waveMap))-1).w;
    }
    let spread = max(0.0,swell.z-dot(swell.xy,swell.xy)) + max(0.0,chop.z-dot(chop.xy,chop.xy));
    var sum = vec4f(swell.xy+chop.xy, spread + 0.22*sea.shape.w, swell.w+chop.w) + ripples;
    if (sea.shape.w > 0.0) {
        let strength = sqrt(sea.shape.w) * (1.13 + 1.50*smoothstep(-0.15,0.14,sum.x));
        let span = ocean.loss.w;
        var micro = vec3f(0,0,1);
        if (extent < 0.5*span) {
            let uv = p/span + 0.5/size + vec2f(0.13,-0.05)*peaks.x*sea.wind.w;
            let level = log2(extent * size / span);
            micro = textureSampleLevel(waveMap, oceanRepeat, uv, 0, level).xyz;
            if (level < 2.0 && !lake) {
                let offset = vec2f(2.0*uv.x+uv.y,2.0*uv.y-uv.x);
                let small = textureSampleLevel(waveMap, oceanRepeat, offset, 0, level+1.16);
                let detail = 0.68 * (1.0-smoothstep(-0.75,2.0,level));
                let combined = micro.xy + detail * vec2f(0.894*small.x-0.447*small.y,0.447*small.x+0.894*small.y);
                let residual = micro.z - dot(micro.xy,micro.xy) + detail*detail*(small.z-dot(small.xy,small.xy));
                micro = vec3f(combined, residual + dot(combined,combined));
            }
        }
        sum.x += strength*micro.x;
        sum.y += strength*micro.y;
        sum.z += strength*strength*max(0.0,micro.z-dot(micro.xy,micro.xy));
    }
    return Waves(vec4f(sum.x * u + sum.y * across(u), sum.zw), peaks, vec4f(fronts*weight,frontArea), resolved);
}

fn waterFresnel(cosine: f32, sigma: f32) -> f32 {
    let tail = pow(1.0 - saturate(cosine), 5.0 * exp(-2.69 * sigma));
    return 0.0204 + 0.9796 * tail / (1.0 + 22.7 * pow(sigma, 1.5));
}

fn sunGlitter(v: vec3f, n: vec3f, wind: vec2f, variance: f32) -> f32 {
    let l = view.sun.xyz;
    let nv = dot(n, v);
    let nl = dot(n, l);
    if (nl <= 0.0 || nv <= 0.0 || l.z <= 0.0) { return 0.0; }
    let h = normalize(l+v);
    let nh = max(0.001, dot(n,h));
    let t = normalize(cross(vec3f(across(wind), 0), n));
    let slopes = vec2f(dot(h,t), dot(h,cross(n,t))) / nh;
    let widths = variance * vec2f(1.15, 0.85);
    let exponent = -0.5 * dot(slopes/widths, slopes);
    let density = exp(exponent) / (6.28318531 * sqrt(widths.x * widths.y) * nh*nh*nh*nh);
    let k = sqrt(variance * 0.5);
    let masking = visibility(nv,k) * visibility(nl,k);
    return min(40.0, waterFresnel(dot(h,v), 0.0) * density * masking / max(0.01, 4.0*nv));
}

fn inMirror(uv: vec2f) -> f32 {
    let over = (abs(uv - 0.5) - 0.5) * vec2f(textureDimensions(mirrored));
    return 1.0 - smoothstep(0.0, 2.0, max(over.x, over.y));
}

fn hasOceanMirror() -> bool {
    return view.volume.x > 0.0 && abs(view.volume.y - ocean.surface.x) <= 0.25;
}

fn oceanReflection(s: SeaPoint, eye: vec3f, n: vec3f, sigma: f32, still: bool) -> vec4f {
    let r = reflect(-eye,n);
    let ray = normalize(vec3f(r.xy, abs(r.z) + 0.25*sigma));
    var sky = vec3f(0);
    if (still && view.grade.w == 1.0) {
        sky = thinCover(s.p, ray, clearBeam(), wx.planet.w);
        let horizon = 1.0 - smoothstep(0.015,0.18,ray.z);
        sky = mix(sky, fastSky(ray,clearBeam()), 0.88*horizon);
    } else if (view.grade.w > 0.0) {
        sky = skyEnvironment(ray, log2(1.0 + 42.0 * sigma));
    } else {
        sky = skyLight(ray, s.p.z, 6, grain(s.clip.xy)).rgb;
    }
    if (!hasOceanMirror()) { return vec4f(sky,0); }
    let range = distance(s.p, view.eye.xyz);
    let trust = (1.0 - smoothstep(175.0, 820.0, range))
        * (1.0 - smoothstep(0.05, 0.28, sigma));
    if (trust <= 0.0) { return vec4f(sky,0); }
    let at = s.clip.xy * (0.5 * view.weather.drift.xy);
    let size = vec2i(textureDimensions(mirrored));
    let center = min(vec2i(at*vec2f(size)),size-1);
    let km = textureLoad(mirrored,center,0,0).a;
    let leg = max(0.0,1000.0*km-range);
    let reach = select(0.12*range,leg,km > 0.0);
    let hit = s.p + r*reach;
    let clip = view.vp * vec4f(hit.xy,2.0*view.volume.y-hit.z,1);
    if (clip.w <= 0.0) { return vec4f(sky,0); }
    let uv = mapPlace(clip.xy/clip.w);
    let tap = textureSampleLevel(mirrored,smoothly,uv,0,0.0);
    let close = 1.0 - smoothstep(0.9,8.0,leg);
    let contact = select(0.0,close,km > 0.0) * inMirror(uv);
    let offset = (uv-at)*0.43;
    let second = textureSampleLevel(mirrored,smoothly,uv-offset,0,0.0);
    let scene = mix(tap.rgb,second.rgb,0.35);
    let hitScene = select(0.0,1.0,tap.a > 0.0 || second.a > 0.0);
    var radiance = mix(sky,scene,inMirror(uv)*hitScene);
    if (view.direct.w > 0.01) {
        let horizontal = normalize(vec3f(view.vp[0].x,view.vp[1].x,view.vp[2].x));
        let shift = vec2f(dot(n,horizontal)*0.10,abs(dot(n.xy,eye.xy))*0.57)*view.eye.w*view.weather.drift.xy;
        let high = at-shift;
        let low = at+shift*0.68;
        let a = textureSampleLevel(mirrored,smoothly,high,0,0.0).rgb;
        let b = textureSampleLevel(mirrored,smoothly,low,0,0.0).rgb;
        let light = inMirror(high)*max(vec3f(0),a-0.068)+inMirror(low)*max(vec3f(0),b-0.068);
        radiance += 0.55 * view.direct.w * light;
    }
    return vec4f(mix(sky,radiance,trust),contact*trust);
}

fn seaShadow(p: vec2f, depth: f32, index: u32, spread: f32) -> f32 {
    let sun = view.sun.xyz;
    let sea = ocean.waves[index];
    if (sun.z <= 0.0 || sun.z >= 0.41 || sea.wind.w < 0.04 || spread >= 0.12*sea.shape.y) { return 1.0; }
    let band = 1u + 4u*index;
    let axis = vec2f(dot(sun.xy,sea.wind.xy),dot(sun.xy,across(sea.wind.xy)));
    let uv = fieldPosition(p,depth,sea)/sea.span.x + 0.5/vec2f(textureDimensions(travelMap));
    let level = textureSampleLevel(travelMap,oceanRepeat,uv,band,0.0).z;
    let step = sea.shape.y * vec2f(0.11,0.30);
    let a = textureSampleLevel(travelMap,oceanRepeat,uv + axis*step.x/sea.span.x,band,0.0).z;
    let b = textureSampleLevel(travelMap,oceanRepeat,uv + axis*step.y/sea.span.x,band,0.0).z;
    let slope = (vec2f(a,b) - level)/step;
    let blocked = smoothstep(-0.055,0.046, max(slope.x,slope.y) - sun.z + 0.048);
    return 1.0 - 0.89*blocked*(1.0-smoothstep(0.16,0.41,sun.z))*(1.0-smoothstep(0.02,0.12,spread/sea.shape.y));
}

fn seaNoise(p: vec2f, cells: f32) -> f32 {
    if (cells >= 1.0) { return 0.0; }
    return mottling(p) * (1.0-smoothstep(0.32,1.0,cells));
}

fn windGust(q: vec2f, wind: vec2f, area: WavePixel) -> f32 {
    let reach = abs(vec2f(dot(area.step,wind),dot(area.step,across(wind)))) + area.minor;
    let bank = seaNoise(q*vec2f(0.00043,0.00113),length(reach*vec2f(0.00043,0.00113)));
    let rows = seaNoise(q*vec2f(0.0026,0.0071) + bank,length(reach*vec2f(0.0026,0.0071)));
    return 0.67*bank + 0.79*rows + 0.45*seaNoise(q*vec2f(0.009,0.023)+rows,0.023*area.major);
}

fn shoreStep(a: f32, b: f32, depth: f32, width: f32) -> f32 {
    if (width < 0.002*(b-a)) { return smoothstep(a,b,depth); }
    let ends = depth + vec2f(-0.5,0.5)*width;
    if (ends.x >= b) { return 1.0; }
    if (ends.y <= a) { return 0.0; }
    let t = saturate((ends-a)/(b-a));
    let integral = (b-a)*t*t*t*(1.0-0.5*t) + max(ends-b,vec2f(0));
    return saturate((integral.y-integral.x)/width);
}

fn foamOpening(p: vec2f, pixel: f32) -> f32 {
    if (pixel >= 0.66) { return 0.0; }
    let c = bitcast<vec2u>(vec2i(floor(p)));
    let seed = scrambled((c.x * 0x5d2739fbu) ^ (c.y * 0x739c5015u));
    let radius = 0.046+0.34*jitter(seed+2u);
    let center = vec2f(0.5) + (0.9-2.0*radius)*(vec2f(jitter(seed),jitter(seed+1u))-0.5);
    let d = distance(fract(p),center)-radius;
    let edge = 0.032+pixel*0.52;
    let hole = 1.0-smoothstep(-edge,edge,d);
    let rim = 1.0-smoothstep(0.01,0.085+edge,abs(d-0.037));
    return (hole-0.58*rim)*(1.0-smoothstep(0.16,0.66,pixel));
}

fn foamDetail(amount: f32, variation: f32) -> f32 {
    return amount + min(amount,1.0-amount)*clamp(variation,-1.0,1.0);
}

fn foamFilm(q: vec2f, pixel: f32, amount: f32, bend: vec2f) -> f32 {
    if (amount < 0.01 || pixel >= 0.14) { return amount; }
    let p = vec2f(0.6*q.x-0.8*q.y,0.8*q.x+0.6*q.y);
    let veins = mottling(p*9.3 + bend);
    let fold = mottling(q*22.2 + vec2f(1.7*veins,bend.y));
    let spatter = mottling(p*58.3 + vec2f(fold,veins)*1.78) * (1.0-smoothstep(0.008,0.036,pixel));
    let lace = smoothstep(-0.07,0.31,veins - 0.57*abs(bend.x) + 0.74*fold + 0.56*spatter);
    let warped = q*22.0 + vec2f(1.34*veins-0.8*spatter,0.66*spatter-1.11*fold) + bend;
    let open = smoothstep(-0.26,0.26,fold+0.61*spatter-0.52*veins);
    let fine = foamOpening(3.66*vec2f(warped.x+warped.y,warped.y-warped.x),114.0*pixel);
    let pores = 0.62*open*foamOpening(warped,22.0*pixel) + 0.69*fine;
    let openness = 0.051 + 0.49*lace + 0.44*pores + 0.14*fold + 0.22*spatter;
    return saturate(amount * (1.0 - openness*(1.0-smoothstep(0.014,0.14,pixel))));
}

fn foamNoise(p: vec2f, cells: f32) -> f32 {
    if (cells >= 2.0) { return 0.0; }
    return mottling(p) * (1.0-smoothstep(1.0,2.0,cells));
}

fn residualFoam(p: vec2f, bed: f32, index: u32, q: vec2f, pixel: f32, gale: f32) -> f32 {
    let sea = ocean.waves[index];
    if (sea.wind.w < 0.01 || sea.wind.z < 6.0) { return 0.0; }
    let wavelength = sea.shape.y;
    let age = 1.0 - 0.039 * sea.wind.z * 6.28318531 / (sea.shape.x * wavelength);
    let layer = slopeBase(index) + 4u;
    let size = f32(textureDimensions(waveMap).x);
    let uv = fieldPosition(p, bed, sea)/sea.span.x + 0.5/size;
    let offset = vec2f(age*wavelength/sea.span.x,0);
    let level = log2(pixel*size/sea.span.x);
    let a = textureSampleLevel(waveMap,oceanRepeat,uv+offset*0.095,layer,level).xy;
    let b = textureSampleLevel(waveMap,oceanRepeat,uv+offset*0.37,layer,level).xy;
    let pattern = foamNoise(q * vec2f(0.026,0.054),0.054*pixel);
    let eddy = foamNoise(q*0.088 + 1.7*pattern,0.088*pixel);
    let life = smoothstep(-0.31,0.20,eddy - 0.55*pattern + b.y*0.32);
    let old = max(max(0.87*a.x,a.y),max(b.x,b.y)*(0.48+0.52*life));
    let strength = smoothstep(0.39-0.42*gale,0.73-0.50*gale,old+pattern*0.28);
    let shear = vec2f(pattern + eddy*0.83,1.9*pattern + 1.1*eddy + a.x + b.y);
    let torn = foamNoise(q * vec2f(0.046,0.21) + shear,0.21*pixel);
    let foam = strength * (0.12 + 0.87*smoothstep(-0.34,0.44,torn+0.69*pattern+eddy*0.58)) * (0.6+0.44*life);
    let distant = 1.0-smoothstep(0.08,0.48,pixel/wavelength);
    return (0.37+0.41*gale) * foam * distant * smoothstep(6.0,12.0,sea.wind.z);
}

fn foamSample(q: vec2f, pixel: f32, crest: vec2f, train: f32, amount: f32,
              share: f32, faded: f32, gale: f32, speed: f32) -> f32 {
    let coarse = foamNoise(q * vec2f(0.31,0.58),0.58*pixel);
    let stretched = vec2f(0.82*q.x+0.57*q.y,0.82*q.y-0.57*q.x);
    let pocket = foamNoise(stretched*1.39 + 0.78*coarse,1.39*pixel);
    let fine = (1.0-smoothstep(0.055,0.40,pixel)) * mottling(q * 4.85 + 2.2*pocket);
    let lace = (1.0-smoothstep(0.014,0.125,pixel)) * abs(mottling(stretched * 16.0 + 2.6*fine));
    let bubbles = saturate(0.57 + coarse*0.77 + pocket*1.23 + fine*1.03 - 0.90*lace + amount*0.41);
    var blown = 0.0;
    if (gale > 0.0 && pixel < 1.4) {
        let eddy = mottling(q * vec2f(0.043,0.082)) + 0.89*crest.y;
        let curl = mottling(stretched * 0.134 + eddy);
        let trails = mottling(q * vec2f(0.126,0.52) + vec2f(0.6*coarse + eddy, 2.8*eddy + 1.5*curl));
        let froth = smoothstep(0.0,0.60,trails + 0.81*pocket + 0.70*fine + 0.46*coarse);
        let source = smoothstep(-0.36,0.73,eddy + train + 0.52*crest.y + 0.88*curl);
        blown = gale * (1.0-smoothstep(0.28,1.4,pixel)) * froth * source;
    }
    let remnants = faded * saturate(0.61 + 0.58*coarse + 0.89*pocket + 0.65*fine);
    let fresh = share * saturate(amount*bubbles + 0.58*blown);
    let total = fresh + remnants*(1.0-fresh);
    return foamFilm(q,max(pixel,0.00016*speed),total,vec2f(coarse+pocket,fine+lace));
}

fn breakingShare(q: vec2f, pixel: f32, fraction: f32) -> f32 {
    let cells = 0.17*pixel;
    if (fraction <= 0.0 || fraction >= 1.0 || cells >= 2.0) { return fraction; }
    let rank = smoothstep(-0.48,0.48,mottling(q*vec2f(0.17,0.073)+vec2f(7.5,-19.3)));
    let edge = min(0.15,min(fraction,1.0-fraction));
    let live = 1.0-smoothstep(fraction-edge,fraction+edge,rank);
    return mix(live,fraction,smoothstep(1.0,2.0,cells));
}

fn breakers(p: vec2f, bed: f32, bedWidth: f32, waves: Waves, height: f32,
            wind: vec2f, speed: f32, area: WavePixel, gust: f32, index: u32) -> f32 {
    if (height < 0.001) { return 0.0; }
    let extent = area.major;
    let depth = bed / height;
    let width = bedWidth / height;
    let crest = waves.crest;
    let q = vec2f(dot(p,wind)-0.039*speed*ocean.surface.w,dot(p,across(wind)));
    let gale = smoothstep(11.0,35.0,speed);
    var filtered = foamDetail(saturate(crest.z),2.1*gust);
    // Offshore, the filtered foam fraction already includes the crests.
    // Keep the moving wash and the resolved foam close to the camera.
    if (boundedWater && compactShading() && height <= 0.2 && waves.resolved == 0.0 && depth - 0.5*width >= 2.4) {
        return filtered;
    }
    var surf = 0.0;
    if (depth - 0.5*width < 2.4 && depth + 0.5*width > -0.39) {
        let shallow = shoreStep(-0.08,0.22,depth,width) - shoreStep(0.9,2.4,depth,width);
        let wash = shoreStep(-0.18,-0.02,depth,width) - shoreStep(0.05,0.31,depth,width);
        let drift = p*0.094 - wind*ocean.surface.w*0.024;
        let splash = smoothstep(-0.13,0.32,crest.y);
        let surge = saturate(0.36 + 0.66*splash + 0.8*seaNoise(drift,0.094*extent) + gust);
        let build = smoothstep(0.05,0.75,height);
        filtered = max(filtered,max(shallow*crest.w, wash*surge)*build);
        let tongue = 0.21 + 0.84*splash + 0.62*foamNoise(drift,0.094*extent);
        let limit = 0.11+0.28*splash;
        let bore = shoreStep(-limit,-0.01,depth,width) - shoreStep(0.01,limit,depth,width);
        surf = max(shallow*waves.fronts.z, bore*saturate(tongue))*build;
    }
    if (waves.resolved < 1.0) {
        let eddy = seaNoise(q*vec2f(0.033,0.081),0.081*extent);
        let trails = seaNoise(q*vec2f(0.069,0.42) + vec2f(eddy,1.8*eddy),0.42*extent);
        filtered = foamDetail(filtered, (0.88+1.15*gale)*eddy + (0.83+1.8*gale)*trails);
        if (waves.resolved <= 0.0) { return filtered; }
    }
    let fraction = ocean.waves[index].foam.w;
    let activeFraction = saturate(fraction/max(0.0001,waves.fronts.w));
    let amount = max(surf,waves.fronts.x);
    let faded = residualFoam(p,bed,index,q,extent,gale);
    var local = 0.0;
    if (amount+faded >= 0.008 || gale >= 0.02) {
        let stretch = smoothstep(1.0,2.0,extent*1.39)*(1.0-smoothstep(0.44,0.84,area.minor/extent));
        let taps = select(1u,3u,stretch > 0.0 && 0.17*area.minor < 2.0);
        let step = vec2f(dot(area.step,wind),dot(area.step,across(wind))) * (stretch/3.0);
        let pixel = mix(sqrt(extent*area.minor),max(area.minor,extent/3.0),stretch);
        let wash = surf/max(0.0001,amount);
        for (var k = 0u; k < taps; k++) {
            let at = q + (f32(k)-0.5*f32(taps-1u))*step;
            let share = mix(breakingShare(at,pixel,activeFraction),1.0,wash);
            if (share == 0.0 && faded == 0.0) { continue; }
            local += foamSample(at,pixel,crest.xy,waves.fronts.y,amount,share,faded,gale,speed);
        }
        local /= f32(taps);
    }
    let remaining = saturate((fraction-waves.fronts.w)/max(0.0001,fraction*(1.0-waves.fronts.w)));
    local += (1.0-local)*remaining*crest.z;
    return mix(local,filtered,1.0-waves.resolved);
}

fn oceanLight(s: SeaPoint) -> vec4f {
    let area = wavePixel(dpdx(s.anchor),dpdy(s.anchor));
    let extent = area.major;
    let bed = depthExposure(s.anchor);
    let bedWidth = fwidth(bed.x);
    // WGSL derivatives require uniform control flow before a divergent discard.
    if (boundedWater && outsideSurvey(s.p.xy)) { discard; }
    if (boundedWater && compactShading() && bed.x < -1.0 - bedWidth) { discard; }
    let open = ocean.waves[0].wind;
    let lee = ocean.waves[1].wind;
    let h = mix(lee.w, open.w, bed.y);
    let speed = mix(lee.z, open.z, bed.y);
    let wind = select(lee.xy, open.xy, bed.y >= 0.5);
    let field = select(1u,0u,bed.y>=0.5);
    var waves = Waves(vec4f(0),vec4f(0),vec4f(0),0.0);
    if (bed.y > 0.0) { waves = waveMoments(s.anchor, bed.x, area, 0u); }
    if (bed.y < 1.0) {
        let leeWaves = waveMoments(s.anchor, bed.x, area, 1u);
        waves = Waves(mix(leeWaves.moments, waves.moments, bed.y), mix(leeWaves.crest, waves.crest, bed.y),
            mix(leeWaves.fronts, waves.fronts, bed.y),mix(leeWaves.resolved,waves.resolved,bed.y));
    }
    let moments = waves.moments;
    let peaks = mix(s.crest,waves.crest.xy,smoothstep(3.0,6.0,speed));
    let q = vec2f(dot(s.anchor,wind)-0.41*speed*ocean.surface.w,dot(s.anchor,across(wind)));
    let gust = windGust(q,wind,area);
    let shoal = mix(0.35, 1.0, smoothstep(-0.05, max(0.08, h), bed.x));
    let curvature = s.p.xy * (2.0 * ocean.surface.y);
    let up = normalize(vec3f(curvature, 1));
    let eye = normalize(view.eye.xyz - s.p);
    let horizon = (1.0-smoothstep(0.0,0.12,abs(dot(eye,up)))) * smoothstep(0.06,1.8,sqrt(extent*area.minor));
    let calm = select(0.0, 1.0 - smoothstep(0.01, 0.04, h), ocean.surface.y == 0.0 && view.grade.w < 2.0);
    let slope = moments.xy * ((1.0 + 0.56 * gust) * shoal);
    let bend = mix(1.0, inverseSqrt(1.0 + dot(slope, slope) / (0.006 * 0.006)), calm);
    let n = normalize(vec3f(curvature - slope * bend, 1));
    var variance = 0.5 * moments.z;
    if (speed < 6.0 && h > 0.0) {
        let variability = seaNoise(q*vec2f(0.009,0.024)+gust,0.024*extent)
            + 0.38*seaNoise(q*vec2f(0.05,0.29),0.29*extent);
        variance *= 1.0 + 1.27*variability;
    }
    variance = max(0.000035, variance);
    let sigma = sqrt(variance);
    let facing = dot(n,eye);
    let rough = 1.0 - calm;
    let reflection = waterFresnel(max(0.04 * rough, facing), sigma * rough);
    let soft = select(0.0, calm, hasOceanMirror() && any(eye.xy != vec2f(0)));
    var mirror = vec4f(0);
    if (soft < 1.0) { mirror = oceanReflection(s, eye, n, sigma, h < 0.05); }
    if (soft > 0.0) {
        mirror = mix(mirror, vec4f(mirrorLight(s.clip.xy, s.p, n), 0.0), soft);
    }
    let sky = mirror.rgb;
    let waveShadow = seaShadow(s.anchor,bed.x,field,extent);
    let sun = surfaceSun() * (sunlight(s.p,up,up,false) * cloudShade(s.p) * waveShadow);
    let glint = sunGlitter(eye,n,wind,variance) * mix(1.0,0.58,horizon);
    let ambient = surfaceSky(up);
    let beam = sun * 0.31830989;
    let light = ambient + beam * max(0.0,dot(up, view.sun.xyz));
    let crest = smoothstep(0.06, 0.75, peaks.x);
    let forward = pow(saturate(-dot(view.sun.xyz, eye)), 3.0);
    var color = ocean.water.rgb * (1.0 + 0.33*gust + 0.24*crest);
    let depth = max(0.0, bed.x + s.p.z - ocean.surface.x + dot(s.p.xy,s.p.xy)*ocean.surface.y);
    if (depth < 25.0) {
        let cosine = saturate(dot(n, eye));
        let path = depth * (1.0 + inverseSqrt(0.4375 + 0.5625*cosine*cosine));
        let refraction = refract(-eye,n,0.7502);
        let bottom = s.p.xy + refraction.xy * depth / max(0.4,-refraction.z);
        let sand = seaNoise(bottom*0.11,extent*0.11) + 0.55*seaNoise(bottom*0.41,extent*0.41);
        var meadow = 0.0;
        if (bed.y < 1.0) {
            meadow = smoothstep(0.03,0.28,seaNoise(bottom*0.037,extent*0.037) + sand*0.4) * (1.0-bed.y);
        }
        let floorColor = mix(vec3f(0.42,0.338,0.214), vec3f(0.032,0.076,0.044), meadow);
        let lightNet = (1.0 + 0.24 * sand) * (1.0 + 0.38*smoothstep(0.18,0.70,moments.w));
        color = mix(color, floorColor * lightNet, exp(-ocean.loss.rgb * path));
    }
    let build = smoothstep(0.03,1.0,h);
    let transmission = vec3f(0.012,0.17,0.143) * crest * (0.10+0.90*forward) * build;
    let scatter = color * light * (0.90 + 0.19*dot(view.sun.xyz,n)) + beam * transmission;
    let grazing = (1.0-smoothstep(0.0,0.39,abs(dot(eye,up))))*build;
    let scattered = scatter * (1.0-0.56*mirror.a) + grazing * (0.16+crest) * vec3f(0.0,0.038,0.032) * light;
    var foam = breakers(s.anchor, bed.x, bedWidth, waves, h, wind, speed, area, gust, field);
    var wet = 1.0;
    var coverage = 1.0;
    if (bed.x < 0.45 && h > 0.05) {
        let edge = min(0.32,h*0.18);
        let pixel = sqrt(extent*area.minor);
        let cusp = foamNoise(s.p.xy*0.073 + peaks.y*0.36,0.073*pixel);
        let ripple = foamNoise(s.p.xy*0.47 + peaks.y,0.47*pixel) + 0.5*foamNoise(s.p.xy*1.95,1.95*pixel);
        let surge = smoothstep(-0.22,0.46,peaks.y + 0.54*peaks.x + 0.72*cusp);
        let front = bed.x + edge*(-0.41 + 1.45*surge + 0.27*ripple);
        wet = shoreStep(-0.23*edge,0.41*edge,front,bedWidth);
        let leading = (1.0-smoothstep(0.03,0.42,abs(front/edge - 0.13))) * surge;
        let rim = leading * saturate(0.69 + 1.24*ripple) * smoothstep(0.05,0.65,h);
        foam = max(foam * shoreStep(-0.02*edge,0.37*edge,front,bedWidth), rim);
        let inland = max(0.0,-bed.x/edge);
        let damp = 1.0-smoothstep(0.0,0.54+0.57*cusp+0.23*ripple,inland);
        coverage = max(damp,wet) * (1.0-smoothstep(0.72,1.08,inland));
    }
    let white = (ambient + beam * max(0.0, dot(view.sun.xyz,n))) * vec3f(0.79,0.84,0.84);
    let occlusion = mix(smoothstep(-sigma, 0.13+sigma, reflect(-eye,n).z), 1.0, calm);
    let reflected = mix(scattered, sky, (0.18 + 0.82*occlusion) * (1.0-0.31*grazing));
    var result = mix(mix(scattered, reflected, reflection) + sun * glint, white, foam);
    if (wet < 1.0) {
        let sand = vec3f(0.236,0.152,0.087) * (1.0 + 0.28*seaNoise(s.p.xy*0.83,0.83*extent));
        result = mix(sand * light + sky * 0.025, result, wet);
    }
    if (view.ambient.w > 0.0) {
        let material = Surface(s.clip, s.p, up, color, vec2f(0.12,0), vec4u(0), vec2f(0));
        result += localLight(material,n,1.0,0.0);
    }
    let air = cameraAir(s.p, -eye);
    return vec4f(mix(air.rgb, result, air.w), coverage);
}

@fragment fn oceanColor(s: SeaPoint) -> @location(0) vec4f {
    return oceanLight(s);
}

@fragment fn oceanSplit(s: SeaPoint) -> Split {
    let c = oceanLight(s);
    return Split(c, vec4f(0,0,0,c.a));
}
