@group(1) @binding(0) var<uniform> ocean: OceanData;
@group(1) @binding(1) var travelMap: texture_2d_array<f32>;
@group(1) @binding(2) var waveMap: texture_2d_array<f32>;
@group(1) @binding(3) var seaFloor: texture_2d<f32>;
@group(1) @binding(4) var oceanRepeat: sampler;

struct SeaPoint {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) anchor: vec2f,
    // Heights of this crest and its predecessor relative to significant height.
    @location(2) crest: vec2f,
}

fn across(v: vec2f) -> vec2f { return vec2f(-v.y, v.x); }

fn depthExposure(p: vec2f) -> vec2f {
    let v = ocean.grid.zw;
    let q = p - ocean.grid.xy;
    let cell = vec2f(dot(q,v), dot(q,across(v)));
    let size = vec2f(textureDimensions(seaFloor));
    let texel = textureSampleLevel(seaFloor, smoothly, (cell + 0.5) / size, 0.0).rg;
    // Keep the boundary wind regime beyond the map but let the seabed fall
    // away. The shore must not extend as a sand-coloured stripe to infinity.
    let away = max(-cell, cell - (size - 1.0));
    let deep = smoothstep(0.0, 20.0, max(away.x, away.y));
    return vec2f(mix(texel.x, 200.0, deep), mix(1.0, texel.y, ocean.water.w));
}

fn fieldPosition(anchor: vec2f, depth: f32, sea: WaveField) -> vec2f {
    let u = sea.wind.xy;
    let p = vec2f(dot(anchor,u), dot(anchor,across(u)));
    // A fixed phase offset, increasing on a shoal, compresses the fronts
    // towards the beach without changing their frequency or shearing in time.
    let lengthM = sea.shape.y;
    let delay = 0.34 * lengthM * exp(-max(0.0, depth) / (0.105 * lengthM));
    return p + vec2f(delay, 0);
}

fn travel(anchor: vec2f, depth: f32, index: u32, spacing: f32) -> vec4f {
    let sea = ocean.waves[index];
    if (sea.wind.w == 0.0) { return vec4f(0); }
    let p = fieldPosition(anchor, depth, sea);
    var total = vec4f(0);
    for (var j = 0u; j < 4u; j++) {
        // Fade unresolved displacement well before the mesh can alias it.
        // Those waves are still present in the filtered normal.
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
    // Shared endpoints use identical integer indices, including the last
    // sector, which closes the ring. No tile boundaries cross the waves.
    let m = ocean.mesh;
    let ring = strip + (vertex & 1u);
    let angle = 6.28318531 * f32((vertex >> 1u) % u32(m.x)) / m.x;
    // The tightest rings follow the optical axis on a long lens. The
    // signed logarithm still reaches both the eye and the horizon.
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
    // At the shoreline a bore runs up the beach, then drains away.
    // Its position comes from the same delayed wave as the foam on it.
    let wash = 1.0 - smoothstep(0.06,0.64,abs(bed.x) / reach);
    // Cover the end of the run-up even where a distant triangle spans
    // several metres of sand. Resolve the wash within it per pixel.
    let reachSand = smoothstep(0.0,0.12,-bed.x / reach);
    let runup = max(0.0, 0.04*wave.z + 0.11*wave.w + (0.094 + 0.149*reachSand)*height);
    var z = mean + mix(wave.z * envelope, min(0.36,runup), wash);
    // A lens at the waterline can meet a crest. Open only a small pocket
    // around the near plane and leave the occlusion by approaching waves.
    z = mix(min(z, view.eye.z - 0.16), z, smoothstep(0.0, 0.36 + 0.52*height, radius));
    let p = vec3f(xy, z);
    return SeaPoint(view.vp * vec4f(p, 1), p, anchor, wave.zw / reach);
}

// xy is the slope in world axes. z holds variance lost to the filter and w
// the reduction of horizontal area. Narrow footprints retain detail across
// the view, even where one pixel spans several metres along the view.
struct Waves {
    moments: vec4f,
    crest: vec2f,
}

fn waveMoments(anchor: vec2f, depth: f32, dx: vec2f, dy: vec2f, index: u32) -> Waves {
    let sea = ocean.waves[index];
    if (sea.wind.w == 0.0) { return Waves(vec4f(0),vec2f(0)); }
    let p = fieldPosition(anchor, depth, sea);
    let u = sea.wind.xy;
    let wide = select(dy, dx, dot(dx,dx) > dot(dy,dy));
    let minor = min(length(dx), length(dy));
    let major = length(wide);
    let stretch = ocean.surface.z > 0.0 && major > 1.9 * minor;
    let extent = max(0.0001, max(minor, select(1.1, 0.40, stretch) * major));
    let shift = vec2f(dot(wide,u), dot(wide,across(u))) * 0.32;
    let size = f32(textureDimensions(waveMap).x);
    var sum = vec4f(0,0,0.22 * sea.shape.w,0);
    var peaks = vec2f(0);
    for (var j = 0u; j < 4u; j++) {
        let span = sea.span[j];
        let uv = p / span + 0.5 / size;
        let level = log2(extent * size / span);
        let layer = 1u + 4u * index + j;
        // Crests must stay visible after displacement has faded out of
        // the mesh. Only the two long bands carry appreciable height.
        if (j < 2u && level < 3.5 && sea.wind.z > 3.0) {
            let pair = textureSampleLevel(travelMap, oceanRepeat, uv, layer, 0.0).zw;
            peaks += pair * (1.0 - smoothstep(0.2, 3.5, level));
        }
        var s = textureSampleLevel(waveMap, oceanRepeat, uv, layer, level);
        if (stretch && level > -1.0 && level < 6.5) {
            let d = shift / span;
            s += textureSampleLevel(waveMap, oceanRepeat, uv - d, layer, level);
            s += textureSampleLevel(waveMap, oceanRepeat, uv + d, layer, level);
            s *= 1.0/3.0;
        }
        sum += vec4f(s.xy, max(0.0, s.z - dot(s.xy, s.xy)), s.w);
    }
    // Tiny capillary ripples catch the wind on the rising face and are
    // sheltered on the back of a swell. Keep their unresolved energy in
    // the lobe even when the pixel is wider than the whole ripple tile.
    if (sea.shape.w > 0.0) {
        let strength = sqrt(sea.shape.w) * (1.13 + 1.50*smoothstep(-0.15,0.14,sum.x));
        let span = ocean.loss.w;
        var micro = vec3f(0,0,1);
        if (extent < 0.5*span) {
            let uv = p/span + 0.5/size + vec2f(0.13,-0.05)*peaks.x;
            let level = log2(extent * size / span);
            micro = textureSampleLevel(waveMap, oceanRepeat, uv, 0, level).xyz;
            if (level < 2.0) {
                // A second, oblique train shortens the visible capillary
                // length at the lens, without repeating the same lattice.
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
    return Waves(vec4f(sum.x * u + sum.y * across(u), sum.zw), peaks / sea.wind.w);
}

fn waterFresnel(cosine: f32, sigma: f32) -> f32 {
    // Mean Fresnel term for a rough dielectric, n = 1.333.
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
    let edge = abs(uv - 0.5);
    return 1.0 - smoothstep(0.47,0.5,max(edge.x,edge.y));
}

// RGB radiance, plus the share occluded by an object close to the water.
fn oceanReflection(s: SeaPoint, eye: vec3f, n: vec3f, sigma: f32, still: bool) -> vec4f {
    let r = reflect(-eye,n);
    // A downward reflected ray meets the back of another wave.
    let ray = normalize(vec3f(r.xy, abs(r.z) + 0.25*sigma));
    var sky = vec3f(0);
    if (still && view.grade.w == 1.0) {
        // A calm sea can resolve the interior of a single texel in the
        // environment map. Evaluate the same sky as on the primary ray.
        sky = thinCover(s.p, ray, clearBeam(), wx.planet.w);
        let horizon = 1.0 - smoothstep(0.015,0.18,ray.z);
        sky = mix(sky, fastSky(ray,clearBeam()), 0.88*horizon);
    } else if (view.grade.w > 0.0) {
        sky = skyEnvironment(ray, log2(1.0 + 42.0 * sigma));
    } else {
        sky = skyLight(ray, s.p.z, 6, grain(s.clip.xy)).rgb;
    }
    if (view.volume.x == 0.0 || abs(view.volume.y - ocean.surface.x) > 0.25) { return vec4f(sky,0); }
    // A planar mirror is useful at quays. It cannot follow a curved horizon.
    let range = distance(s.p, view.eye.xyz);
    let trust = (1.0 - smoothstep(175.0, 820.0, range))
        * (1.0 - smoothstep(0.05, 0.28, sigma));
    if (trust <= 0.0) { return vec4f(sky,0); }
    // At a mooring the foot of the reflection touches the hull. Estimate
    // how far the ray travels *after* leaving the water, then project its
    // endpoint reflected in the mean plane. Only distant hits shift far.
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
        // A steep facet can pick up the spill of a quay light where the
        // flat mirror still saw sky. Sample both sides of the reflected lamp.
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

// Estimate the horizon facing a low sun. The peak band gives the
// obstruction in metres at two distances along the light ray.
fn seaShadow(p: vec2f, depth: f32, index: u32, spread: f32) -> f32 {
    let sun = view.sun.xyz;
    let sea = ocean.waves[index];
    if (sun.z <= 0.0 || sun.z >= 0.41 || sea.wind.w < 0.04) { return 1.0; }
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

// Residual foam outlives the break. Look up two older generations of the
// peak wave at its phase speed, including the displacement of surface
// bubbles by wind. This history is a function of phase, not of frame rate.
fn residualFoam(p: vec2f, bed: f32, index: u32, q: vec2f, pixel: f32, gale: f32) -> f32 {
    let sea = ocean.waves[index];
    if (sea.wind.w < 0.01 || sea.wind.z < 6.0) { return 0.0; }
    let wavelength = sea.shape.y;
    let age = 1.0 - 0.039 * sea.wind.z * 6.28318531 / (sea.shape.x * wavelength);
    let layer = 1u + 4u*index;
    let uv = fieldPosition(p, bed, sea)/sea.span.x + 0.5/vec2f(textureDimensions(travelMap));
    let offset = vec2f(age*wavelength/sea.span.x,0);
    let a = textureSampleLevel(travelMap,oceanRepeat,uv+offset*0.095,layer,0.0).zw / sea.wind.w;
    let b = textureSampleLevel(travelMap,oceanRepeat,uv+offset*0.37,layer,0.0).zw / sea.wind.w;
    let pattern = mottling(q * vec2f(0.026,0.054));
    // Break the older sheet up first. The same shear that stretches
    // a filament sideways leaves gaps where the bubbles have dispersed.
    let eddy = mottling(q*0.088 + 1.7*pattern);
    let life = smoothstep(-0.31,0.20,eddy - 0.55*pattern + b.y*0.32);
    let old = max(max(0.87*a.x,a.y),max(b.x,b.y)*(0.48+0.52*life));
    let strength = smoothstep(0.39-0.42*gale,0.73-0.50*gale,old+pattern*0.28);
    let shear = vec2f(pattern + eddy*0.83,1.9*pattern + 1.1*eddy + a.x + b.y);
    let torn = mottling(q * vec2f(0.046,0.21) + shear);
    let foam = strength * (0.12 + 0.87*smoothstep(-0.34,0.44,torn+0.69*pattern+eddy*0.58)) * (0.6+0.44*life);
    let distant = 1.0-smoothstep(0.08,0.48,pixel/wavelength);
    return (0.37+0.41*gale) * foam * distant * smoothstep(6.0,12.0,sea.wind.z);
}

// A thinning film shows the green water inside each opening and a
// brighter rim where the bubbles are packed together. Filter the circles
// analytically and retire the whole octave before it can sparkle.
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

// A crest starts to break when the horizontal displacement compresses it.
// The older field leaves bubbles on its lee side. In the surf the limiting
// height follows water depth and the leading edge washes up on the beach.
fn breakers(p: vec2f, bed: f32, crest: vec2f, compression: f32, height: f32,
            wind: vec2f, speed: f32, pixel: f32, extent: f32, index: u32) -> f32 {
    if (height < 0.001) { return 0.0; }
    let depth = bed / height;
    let breeze = smoothstep(3.5, 12.5, speed);
    let gale = smoothstep(11.0, 35.0, speed);
    let shallow = (1.0-smoothstep(0.9, 2.4, depth)) * smoothstep(-0.08, 0.22, depth);
    let peak = 0.74 * compression + 0.71 * crest.x + 0.20 * crest.y;
    let threshold = 0.80 - 0.42*breeze - 0.18*gale;
    let cap = smoothstep(threshold, threshold+0.28, peak) * smoothstep(3.0, 7.0, speed);
    let train = smoothstep(threshold-0.18,threshold+0.15,0.25*compression+0.88*crest.y+0.15*crest.x);
    let foam = smoothstep(0.18, 0.61, peak + 0.38 * crest.y);
    let splash = smoothstep(-0.13,0.32,crest.y);
    let tongue = 0.21 + 0.84*splash + 0.62*mottling(p*0.094 - wind*ocean.surface.w*0.024);
    let wash = (1.0 - smoothstep(0.01,0.11+0.28*splash,abs(depth))) * saturate(tongue);
    let surf = max(shallow * foam, wash) * smoothstep(0.05,0.75,height);
    let amount = max(max(cap, surf), train * (0.54*breeze+0.32*gale));
    let distant = (0.027*breeze + 0.22*gale) * smoothstep(0.28,1.25,pixel / height);
    let q = vec2f(dot(p, wind) - 0.039 * speed * ocean.surface.w, dot(p, across(wind)));
    let faded = residualFoam(p,bed,index,q,extent,gale);
    if (amount+faded < 0.008 && gale < 0.02) { return distant; }
    let coarse = mottling(q * vec2f(0.31,0.58));
    let stretched = vec2f(0.82*q.x+0.57*q.y,0.82*q.y-0.57*q.x);
    let pocket = mottling(stretched*1.39 + 0.78*coarse);
    let fine = (1.0-smoothstep(0.055,0.40,pixel)) * mottling(q * 4.85 + 2.2*pocket);
    let lace = (1.0-smoothstep(0.014,0.125,pixel)) * abs(mottling(stretched * 16.0 + 2.6*fine));
    let bubbles = saturate(0.57 + coarse*0.77 + pocket*1.23 + fine*1.03 - 0.90*lace + amount*0.41);
    // Wind tears the bubbles left by older crests into long white streaks.
    var blown = 0.0;
    if (gale > 0.0) {
        let eddy = mottling(q * vec2f(0.043,0.082)) + 0.89*crest.y;
        let curl = mottling(stretched * 0.134 + eddy);
        let trails = mottling(q * vec2f(0.126,0.52) + vec2f(0.6*coarse + eddy, 2.8*eddy + 1.5*curl));
        let froth = smoothstep(0.0,0.60,trails + 0.81*pocket + 0.70*fine + 0.46*coarse);
        let source = smoothstep(-0.36,0.73,eddy + train + 0.52*crest.y + 0.88*curl);
        blown = gale * (1.0-smoothstep(0.28,1.4,pixel)) * froth * source;
    }
    let remnants = faded * saturate(0.61 + 0.58*coarse + 0.89*pocket + 0.65*fine);
    let fresh = saturate(amount*bubbles + 0.58*blown);
    let total = distant + (1.0-distant) * (fresh + remnants*(1.0-fresh));
    return foamFilm(q,max(pixel,0.00016*speed),total,vec2f(coarse+pocket,fine+lace));
}

fn oceanLight(s: SeaPoint) -> vec4f {
    let dx = dpdx(s.anchor);
    let dy = dpdy(s.anchor);
    let pixel = max(0.0001, sqrt(length(dx) * length(dy)));
    let extent = max(length(dx),length(dy));
    let bed = depthExposure(s.anchor);
    let open = ocean.waves[0].wind;
    let lee = ocean.waves[1].wind;
    let h = mix(lee.w, open.w, bed.y);
    let speed = mix(lee.z, open.z, bed.y);
    let wind = select(lee.xy, open.xy, bed.y >= 0.5);
    let field = select(1u,0u,bed.y>=0.5);
    var waves = Waves(vec4f(0),vec2f(0));
    if (bed.y > 0.0) { waves = waveMoments(s.anchor, bed.x, dx, dy, 0u); }
    if (bed.y < 1.0) {
        let leeWaves = waveMoments(s.anchor, bed.x, dx, dy, 1u);
        waves = Waves(mix(leeWaves.moments, waves.moments, bed.y), mix(leeWaves.crest, waves.crest, bed.y));
    }
    let moments = waves.moments;
    let peaks = mix(s.crest,waves.crest,smoothstep(3.0,6.0,speed));
    let gust = mottling(s.p.xy * 0.006 - wind * (0.002 * speed * ocean.surface.w));
    let shoal = mix(0.35, 1.0, smoothstep(-0.05, max(0.08, h), bed.x));
    let curvature = s.p.xy * (2.0 * ocean.surface.y);
    let up = normalize(vec3f(curvature, 1));
    let eye = normalize(view.eye.xyz - s.p);
    let horizon = (1.0-smoothstep(0.0,0.12,abs(dot(eye,up)))) * smoothstep(0.06,1.8,pixel);
    let slope = moments.xy * ((1.0 + 0.56 * gust) * shoal * (1.0-0.69*horizon));
    let n = normalize(vec3f(curvature - slope, 1));
    var variance = 0.5 * (moments.z + horizon * dot(moments.xy,moments.xy));
    if (speed < 6.0 && h > 0.0) {
        let q = vec2f(dot(s.p.xy,wind)-0.25*speed*ocean.surface.w,dot(s.p.xy,across(wind)));
        let variability = mottling(q*vec2f(0.009,0.024)+gust) + 0.38*mottling(q*vec2f(0.05,0.29));
        variance *= 1.0 + 1.27*variability;
    }
    variance = max(0.000035, variance);
    let sigma = sqrt(variance);
    let facing = dot(n,eye);
    let reflection = waterFresnel(max(0.04, facing), sigma);
    let mirror = oceanReflection(s, eye, n, sigma, h < 0.05);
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
        // Snell's law limits the underwater path even at grazing angles.
        let cosine = saturate(dot(n, eye));
        let path = depth * (1.0 + inverseSqrt(0.4375 + 0.5625*cosine*cosine));
        let refraction = refract(-eye,n,0.7502);
        let bottom = s.p.xy + refraction.xy * depth / max(0.4,-refraction.z);
        let sand = mottling(bottom * 0.11) + 0.55 * mottling(bottom * 0.41);
        let meadow = smoothstep(0.03,0.28,mottling(bottom * 0.037) + sand * 0.4) * (1.0-bed.y);
        let floorColor = mix(vec3f(0.42,0.338,0.214), vec3f(0.032,0.076,0.044), meadow);
        let lightNet = (1.0 + 0.24 * sand) * (1.0 + 0.38*smoothstep(0.18,0.70,moments.w));
        color = mix(color, floorColor * lightNet, exp(-ocean.loss.rgb * path));
    }
    let build = smoothstep(0.03,1.0,h);
    let transmission = vec3f(0.012,0.17,0.143) * crest * (0.10+0.90*forward) * build;
    let scatter = color * light * (0.90 + 0.19*dot(view.sun.xyz,n)) + beam * transmission;
    let grazing = (1.0-smoothstep(0.0,0.39,abs(dot(eye,up))))*build;
    let scattered = scatter * (1.0-0.56*mirror.a) + grazing * (0.16+crest) * vec3f(0.0,0.038,0.032) * light;
    var foam = breakers(s.anchor, bed.x, peaks, moments.w, h, wind, speed, pixel, extent, field);
    var wet = 1.0;
    var coverage = 1.0;
    if (bed.x < 0.45 && h > 0.05) {
        // The last centimetres of water over damp sand. A thin film
        // drains between surges and strands a scalloped fringe of foam.
        let edge = min(0.32,h*0.18);
        let cusp = mottling(s.p.xy*0.073 + peaks.y*0.36);
        let ripple = mottling(s.p.xy*0.47 + peaks.y) + 0.5*mottling(s.p.xy*1.95);
        let surge = smoothstep(-0.22,0.46,peaks.y + 0.54*peaks.x + 0.72*cusp);
        let front = bed.x + edge*(-0.41 + 1.45*surge + 0.27*ripple);
        wet = smoothstep(-0.23*edge,0.41*edge,front);
        let leading = (1.0-smoothstep(0.03,0.42,abs(front/edge - 0.13))) * surge;
        let rim = leading * saturate(0.69 + 1.24*ripple) * smoothstep(0.05,0.65,h);
        foam = max(foam * smoothstep(-0.02*edge,0.37*edge,front), rim);
        // Only a film remains on the sand between successive bores. Its
        // upper limit varies with the beach cusps, even at low resolution.
        let inland = max(0.0,-bed.x/edge);
        let damp = 1.0-smoothstep(0.0,0.54+0.57*cusp+0.23*ripple,inland);
        coverage = max(damp,wet) * (1.0-smoothstep(0.72,1.08,inland));
    }
    let white = (ambient + beam * max(0.0, dot(view.sun.xyz,n))) * vec3f(0.79,0.84,0.84);
    // Facets hidden behind a steeper wave reflect its dark, submerged
    // face. Use the unresolved slope spread to soften the boundary.
    let occlusion = smoothstep(-sigma, 0.13+sigma, reflect(-eye,n).z);
    let reflected = mix(scattered, sky, (0.18 + 0.82*occlusion) * (1.0-0.31*grazing));
    var result = mix(mix(scattered, reflected, reflection) + sun * glint, white, foam);
    if (wet < 1.0) {
        let sand = vec3f(0.236,0.152,0.087) * (1.0 + 0.28*mottling(s.p.xy*0.83));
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
    // Transmission and the reflected sky already include indirect light.
    let c = oceanLight(s);
    return Split(c, vec4f(0,0,0,c.a));
}
