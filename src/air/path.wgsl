// Bindings local to the atmospheric passes. All radiance is linear, all path
// lengths are metres except the half-float distances stored in kilometres.
struct Flight {
    previousVP: mat4x4f,
    previousEye: vec4f,
    drift: vec4f, // displacement since previous sample EN, jitter, motion
    wind: vec4f, // valley displacement EN (metres), contact enabled, reserved
    phase: vec4u, // checkerboard phase, reset, photo samples, independent sample
    size: vec4u, // image and half-resolution dimensions
}
@group(0) @binding(48) var<uniform> flight: Flight;
@group(0) @binding(49) var hitDepth: texture_depth_2d;
@group(0) @binding(50) var intervals: texture_2d<f32>;
@group(0) @binding(51) var bareEarth: texture_2d<f32>;
@group(0) @binding(52) var airOutput: texture_storage_3d<rgba16float, write>;
@group(0) @binding(53) var localAir: texture_3d<f32>;
@group(0) @binding(54) var samplesNow: texture_2d<f32>;
@group(0) @binding(55) var measuresNow: texture_2d<f32>;
@group(0) @binding(56) var cloudImage: texture_2d<f32>;
@group(0) @binding(57) var cloudMeasure: texture_2d<f32>;
@group(0) @binding(58) var colorOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(59) var measureOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(68) var litImage: texture_2d<f32>;
@group(0) @binding(69) var sampleImage: texture_multisampled_2d<f32>;

const FULL_SKY = 120000.0;
const PASS_AIR = vec4f(0,0,0,1);
const SAMPLES = 1;
const FOG_RANGE = 2048.0;
const FOG_STEPS = 48u;

fn pathRay(uv: vec2f) -> vec3f {
    let n = uv * vec2f(2, -2) + vec2f(-1, 1);
    return wx.rays[0].xyz + n.x * wx.rays[1].xyz + n.y * wx.rays[2].xyz;
}

fn hitZ(d: f32) -> f32 {
    return view.lens.x * view.lens.y / (view.lens.x + (1.0-d) * (view.lens.y-view.lens.x));
}

fn rayDistance(d: f32, scale: f32) -> f32 {
    return select(hitZ(d)*scale, FULL_SKY, d >= 1.0);
}

// Intersect the planet as well as the local, tangential scene.
fn horizonDistance(ray: vec3f) -> f32 {
    if (ray.z >= 0.0) { return FULL_SKY; }
    let h = max(0.0, wx.eye.z + wx.planet.y);
    let b = -ray.z * (wx.planet.x+h);
    let c = h*(2.0*wx.planet.x+h);
    let q = b*b - c;
    if (q < 0.0) { return FULL_SKY; }
    return min(FULL_SKY, c / max(0.001, b + sqrt(q)));
}

@fragment fn classifyHits(@builtin(position) pos: vec4f) -> @location(0) vec2f {
    let origin = 2 * vec2i(pos.xy);
    var limits = vec2f(FULL_SKY, 0);
    for (var k = 0; k < 4; k++) {
        let p = min(origin + vec2i(k & 1, k >> 1u), vec2i(flight.size.xy) - 1);
        let scale = length(pathRay((vec2f(p)+0.5)/vec2f(flight.size.xy)));
        for (var i = 0; i < SAMPLES; i++) {
            let d = rayDistance(textureLoad(hitDepth, p, i), scale);
            limits = vec2f(min(limits.x,d), max(limits.y,d));
        }
    }
    return limits * 0.001;
}

fn thenPath(a: vec4f, b: vec4f) -> vec4f {
    return vec4f(a.rgb + a.a * b.rgb, a.a*b.a);
}

fn betweenPaths(a: vec4f, b: vec4f) -> vec4f {
    if (a.a <= 0.00001) { return PASS_AIR; }
    return vec4f(max(b.rgb - a.rgb, vec3f(0)) / a.a, clamp(b.a / a.a, 0.0, 1.0));
}

// Both the lattice and its neighbour must wrap. A displacement can
// then cross the origin of the repeating field without a visible jump.
fn mistNoise(p: vec2f, mask: i32) -> f32 {
    let c = vec2i(floor(p)) & vec2i(mask);
    let next = (c + 1) & vec2i(mask);
    let f = smoothstep(vec2f(0),vec2f(1),fract(p));
    let a = mix(cellNoise(vec2f(c)),cellNoise(vec2f(vec2i(next.x,c.y))),f.x);
    let b = mix(cellNoise(vec2f(vec2i(c.x,next.y))),cellNoise(vec2f(next)),f.x);
    return mix(a,b,f.y);
}

fn fieldAt(p: vec2f) -> vec2f {
    if (wx.terrain.w == 0.0) { return vec2f(0,1); }
    let uv = terrainUV(p);
    let q = textureSampleLevel(bareEarth, smoothly, uv, 0.0);
    // Values in missing cells are zero. Undo the coverage of the height and
    // moisture before applying coverage once to the valley weight.
    let inv = 1.0 / max(q.w, 0.0001);
    return vec2f(wx.terrain.z + q.x*inv, q.y*q.z*inv*terrainEdge(uv));
}

fn shadowInAir(p: vec3f) -> f32 {
    if (view.nearSun.x > 0.0) {
        let n = view.nearVP*vec4f(p,1);
        if (all(abs(n.xy) < vec2f(0.95)) && n.z > 0.0 && n.z < 1.0) {
            return textureSampleCompareLevel(nearShadowMap, comparison, mapPlace(n.xy), n.z);
        }
    }
    let q = view.lightVP * vec4f(p,1);
    let edge = max(abs(q.x), abs(q.y));
    if (edge >= 1.0 || q.z <= 0.0 || q.z >= 1.0) { return 1.0; }
    let t = textureSampleCompareLevel(shadowMap, comparison, mapPlace(q.xy), q.z);
    return mix(t, 1.0, smoothstep(0.9,1.0,edge));
}

// Match the local light grid and spot cones used by the surfaces.
fn scatteredLamps(p: vec3f, ray: vec3f, sigma: f32) -> vec3f {
    if (view.ambient.w == 0.0 || view.lightGrid.z <= 0.0) { return vec3f(0); }
    let cell = vec2i(floor((p.xy-view.lightGrid.xy)*view.lightGrid.z));
    let side = i32(view.lightGrid.w);
    if (any(cell < vec2i(0)) || any(cell >= vec2i(side))) { return vec3f(0); }
    let address = u32(cell.y*side+cell.x)*2u;
    let first = lightCells[address];
    let count = min(lightCells[address+1u],4u);
    var sum = vec3f(0);
    for (var i=0u; i<count; i++) {
        let light = lightData[lightCells[first+i]];
        let delta = light.position.xyz-p;
        let d = max(length(delta),0.01);
        if (d >= light.position.w) { continue; }
        let l = delta/d;
        let falloff = 1.0-d/light.position.w;
        var power = falloff*falloff*exp(-sigma*d);
        if (light.forward.w > 0.5) { power *= smoothstep(0.22,0.81,l.z); }
        else if (dot(light.forward.xyz,light.forward.xyz)>0.5) {
            power *= smoothstep(0.76,0.95,dot(-l,light.forward.xyz));
        }
        if (light.radiance.w > 0.5) { power *= spotlight(p, vec3f(0), delta); }
        sum += light.radiance.rgb * (power * opticalPhase(0.45,dot(ray,l)));
    }
    return sum * view.direct.w;
}

// Optical depth and source weighted by optical depth. This representation
// allows air, both mist components and cloud to occupy a step simultaneously.
fn mixedMedium(a: vec3f, ray: vec3f, lengthM: f32, clear: vec4f, cloud: vec4f, turn: f32) -> vec4f {
    if (lengthM <= 0.0) { return PASS_AIR; }
    let b = a + ray*lengthM;
    let p = mix(a,b,turn);
    let cosine = dot(ray, wx.sun.xyz);
    var beam = 0.0;
    if (any(view.direct.rgb > vec3f(0))) { beam = projectedSun(p) * shadowInAir(p); }
    // Remove only the blocked single-scattering contribution of the clear
    // path. Multiple scattering and local sources remain in shadow.
    let h = max(0.0, wx.planet.y+p.z);
    let blocked = 1.0 - beam * wx.wind.w;
    let single = AIR_RADIANCE * airAt(h,cosine).directed * solarTransmission(h,wx.sun.z) * wx.source.rgb * lengthM;
    let scatter = max(vec3f(0), clear.rgb - min(clear.rgb, single)*blocked);
    let baseTau = -log(max(1e-8,clear.a));
    var tau = baseTau + cloud.w;
    var source = scatter * select(1.0, baseTau / max(1e-7, 1.0-clear.w), baseTau > 0.0001) + cloud.rgb;
    let diffuse = mistDiffuse(ray);
    var fogTau = 0.0;
    var scatteringTau = 0.0;
    for (var i=0u; i<2u; i++) {
        let layer = wx.mist[i];
        if (layer.z == 0.0) { continue; }
        if (flight.phase.z > 0u && distance(p,wx.eye.xyz) > select(aerialRange(),FOG_RANGE,wx.scatter[i].z>0.0)) { continue; }
        var ground = vec2f(0,1);
        if (wx.scatter[i].z > 0.0) {
            ground = fieldAt(p.xy);
            let wind = flight.wind.xy;
            let position = p.xy - wind;
            ground.y *= 1.0 + 0.08*mistNoise(position/120.0,2047) + 0.06*mistNoise(position/60.0,4095);
        }
        let u = lengthM * ground.y * airColumn(layer, a.z-ground.x, b.z-ground.x);
        let lit = surfaceSun() * (beam * min(2.0,opticalPhase(wx.scatter[i].y,cosine)));
        source += u * wx.scatter[i].x * (diffuse + lit);
        tau += u;
        fogTau += u;
        scatteringTau += u * wx.scatter[i].x;
    }
    if (scatteringTau > 0.0) { source += scatteringTau * scatteredLamps(p,ray,fogTau/lengthM); }
    let t = exp(-tau);
    let contribution = select(1.0-0.5*tau,(1.0-t)/max(1e-8,tau),tau>0.0001);
    return vec4f(source*contribution,t);
}

fn fogDistance(i: f32) -> f32 { return FOG_RANGE*i*i/f32(FOG_STEPS*FOG_STEPS); }

@compute @workgroup_size(8,4)
fn integrateFog(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(airOutput).xy;
    if (any(id.xy>=size)) { return; }
    let uv = (vec2f(id.xy)+0.5)/vec2f(size);
    let ray = normalize(pathRay(uv));
    var path = PASS_AIR;
    var prior = PASS_AIR;
    var start = 0.0;
    for (var i=0u; i<FOG_STEPS; i++) {
        let end = fogDistance(f32(i+1u));
        if (path.a > 0.0001) {
            let next = clearAir(uv,end);
            path = thenPath(path,mixedMedium(wx.eye.xyz+start*ray,ray,end-start,
                betweenPaths(prior,next),vec4f(0),0.5));
            prior = next;
        }
        textureStore(airOutput,vec3i(vec3u(id.xy,i)),path);
        start = end;
    }
}

fn gridAir(uv: vec2f, ray: vec3f, d: f32) -> vec4f {
    let slice = sqrt(min(d,FOG_RANGE)/FOG_RANGE)*f32(FOG_STEPS);
    let i = floor(slice);
    let f = (slice*slice-i*i)/(2.0*i+1.0);
    let z = (i+f-0.5)/f32(FOG_STEPS);
    var local = textureSampleLevel(localAir,smoothly,vec3f(uv,z),0.0);
    if (i<1.0) { local = mix(PASS_AIR,local,f); }
    if (d <= FOG_RANGE || local.w < 0.0001) { return local; }
    let tail = betweenPaths(clearAir(uv,FOG_RANGE), clearAir(uv,d));
    // Beyond the local volume keep the elevated, broad inversion only.
    var tau = vec2f(0);
    for (var k=0u;k<2u;k++) {
        if (wx.scatter[k].z == 0.0) {
            let column = airColumn(wx.mist[k],wx.eye.z+ray.z*FOG_RANGE,wx.eye.z+ray.z*d);
            tau += vec2f(1.0, wx.scatter[k].x) * (column*(d-FOG_RANGE));
        }
    }
    let t = exp(-tau.x);
    let source = mistColor(ray)*(tau.y/max(1e-10,tau.x));
    return thenPath(local,vec4f(mix(source,tail.rgb,t),tail.w*t));
}

// Apply contact only to geometry, before inserting anything on the ray.
fn airContact(p: vec2i, d: f32) -> f32 {
    if (flight.wind.z == 0.0 || d >= 1.0) { return 1.0; }
    let z = hitZ(d);
    let radius = clamp(view.eye.w / z, 2.0, 12.0);
    let hi = vec2i(flight.size.xy) - 1;
    var occlusion = 0.0;
    var dir = vec2f(1,0);
    for (var i = 0; i < 4; i++) {
        let o = vec2i(round(dir*radius));
        let a = z - hitZ(textureLoad(hitDepth,clamp(p+o,vec2i(0),hi),0));
        let b = z - hitZ(textureLoad(hitDepth,clamp(p-o,vec2i(0),hi),0));
        let weight = 1.0 - smoothstep(1.5, 5.0, max(abs(a),abs(b)));
        occlusion += weight * smoothstep(0.04, 0.85, a+b);
        dir = vec2f(dir.x-dir.y,dir.x+dir.y)*0.707107;
    }
    return 1.0 - 0.095*occlusion;
}
