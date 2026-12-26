// The cloud history contains *only* slab radiance and transmission. Depth
// controls visibility but never contaminates this history with surface colour.
struct LowCloud {
    light: vec4f,
    // Kilometres. w = 1 for a fresh trace, 2 for one reconstructed phase,
    // -1 when hidden. The zero distance triple denotes an empty column.
    moments: vec4f,
}

fn emptyLow(age: f32) -> LowCloud {
    return LowCloud(PASS_AIR, vec4f(0,0,0,age));
}

fn lowUV(p: vec2i) -> vec2f {
    return (vec2f(p)+0.5) / vec2f(flight.size.zw);
}

fn lowJitter(p: vec2i) -> vec3f {
    let n = f32(flight.phase.w % 65536u);
    let r = vec3f(0.754877666,0.569840296,0.618033989);
    let h = scrambled(u32(p.x) ^ (u32(p.y) << 16u) ^ wx.fieldSeed.x);
    let offset = vec3f(vec3u(h,h>>10u,h>>20u) & vec3u(1023u)) / 1024.0;
    // Use a scrambled interleaved pattern on a cut. Independent rotations
    // prevent long diagonal runs along partially transparent cloud edges.
    // On subsequent draws, each checkerboard phase covers opposite strata.
    let tile = scrambled(u32(p.x/2) ^ (u32(p.y/2)<<16u));
    var depth = 0.25*(f32((u32((p.x & 1)*2 + ((p.x ^ p.y) & 1)) + tile) & 3u)+offset.z);
    if (flight.phase.y != 0u) {
        let phase = fract(52.982 * fract(dot(vec2f(p),vec2f(0.06711056,0.00583715))));
        depth = phase + 0.14*offset.z + f32(tile & 1023u)/1024.0;
    }
    let stratified = vec3f(offset.xy,depth);
    return fract(stratified + n*r);
}

fn marchLow(p: vec2i, steps: u32) -> LowCloud {
    let noise = lowJitter(p);
    let jitter = vec3f(mix(vec2f(0.5),noise.xy,0.75),noise.z);
    let uv = lowUV(p) + (jitter.xy-0.5) * 0.65 / vec2f(flight.size.zw);
    let r = normalize(pathRay(uv));
    let hit = cloudInterval(wx.eye.xyz,r,horizonDistance(r),0u);
    if (hit.y <= hit.x) { return emptyLow(1.0); }
    // A single visible MSAA sample admits the entire band for reconstruction.
    if (1000.0*textureLoad(intervals,p,0).y < hit.x) { return emptyLow(-1.0); }
    let ds = (hit.y-hit.x)/f32(steps);
    // Staggered rays cover a step together after a cut. Reduce the
    // footprint by half a mip so the first frame keeps the billow edges.
    let footprint = select(ds,0.707107*ds,steps==16u);
    var result = emptyLow(1.0);
    var weight = 0.0;
    for (var i=0u; i<steps; i++) {
        let start = hit.x + ds*f32(i);
        let d = start + jitter.z*ds;
        let pos = wx.eye.xyz + r*d;
        let sigma = cloudDensity(pos,footprint);
        if (sigma <= 0.0) { continue; }
        let t = exp(-sigma*ds);
        let opacity = result.light.w * (1.0-t);
        if (opacity <= 0.0) { continue; }
        if (weight == 0.0) { result.moments.x = start*0.001; }
        result.moments.y += opacity*d*0.001;
        result.moments.z = (start+ds)*0.001;
        result.light = vec4f(result.light.rgb+opacity*cloudLight(pos,r,3u),result.light.w*t);
        weight += opacity;
        if (result.light.w < 0.01) { break; }
    }
    result.moments.y /= max(1e-8,weight);
    return result;
}

fn saveLow(p: vec2i, cell: LowCloud) {
    textureStore(colorOut,p,cell.light);
    textureStore(measureOut,p,cell.moments);
}

@compute @workgroup_size(8,8)
fn traceLow(@builtin(global_invocation_id) id: vec3u) {
    let reset = flight.phase.y != 0u;
    let x = select(2u*id.x + ((id.y+flight.phase.x)&1u), id.x, reset);
    if (x >= flight.size.z || id.y >= flight.size.w) { return; }
    saveLow(vec2i(id.xy), marchLow(vec2i(vec2u(x,id.y)), select(32u,16u,reset)));
}

fn tracedLow(p: vec2i) -> bool {
    return ((p.x + p.y + i32(flight.phase.x)) & 1) == 0;
}

fn currentLow(p: vec2i) -> LowCloud {
    let q = vec2i(p.x/2,p.y);
    return LowCloud(textureLoad(samplesNow,q,0),textureLoad(measuresNow,q,0));
}

// Convert all three old moments to distances from the new eye. Recover
// the previous world ray without a second inverse matrix: the point which
// we projected lies on it. Keep offsets unwrapped across a field seam.
fn previousLow(ray: vec3f, m: vec3f) -> LowCloud {
    let translation = flight.previousEye.xyz + vec3f(flight.drift.xy,0) - wx.eye.xyz;
    let v = m.y * 1000.0 * ray - translation;
    let q = flight.previousVP * vec4f(flight.previousEye.xyz + v, 1);
    let rejected = emptyLow(-1.0);
    if (q.w <= 0.0 || any(abs(q.xy) >= vec2f(q.w))) { return rejected; }
    let uv = mapPlace(q.xy/q.w);
    let p = vec2i(uv*vec2f(flight.size.zw));
    let before = textureLoad(cloudMeasure,p,0);
    if (before.w <= 0.0 || before.w > 2.0 || before.z <= 0.0) { return rejected; }
    let depths = before.xyz * dot(normalize(v),ray) + dot(translation,ray)*0.001;
    if (depths.x > m.z || depths.z < m.x || abs(depths.y-m.y) > max(0.040,0.10*m.y)) {
        return rejected;
    }
    return LowCloud(textureLoad(cloudImage,p,0),vec4f(max(depths,vec3f(0)),before.w));
}

@compute @workgroup_size(8,8)
fn reconstructLow(@builtin(global_invocation_id) id: vec3u) {
    if (any(id.xy >= flight.size.zw)) { return; }
    let p = vec2i(id.xy);
    let fresh = tracedLow(p);
    var cell = emptyLow(2.0);
    if (fresh) {
        cell = currentLow(p);
        if (cell.moments.z == 0.0) { saveLow(p,cell); return; }
    }
    let ray = normalize(pathRay(lowUV(p)));
    let band = cloudInterval(wx.eye.xyz,ray,horizonDistance(ray),0u);
    let block = textureLoad(intervals,p,0).xy;
    if (!fresh && (band.y <= band.x || block.y*1000.0 < band.x)) {
        saveLow(p,emptyLow(select(-1.0,2.0,band.y<=band.x)));
        return;
    }
    var lower = vec4f(65504);
    var upper = vec4f(0);
    var sum = vec4f(0);
    var total = 0.0;
    var moments = vec3f(0);
    var opacity = 0.0;
    for (var y=-1; y<=1; y++) {
        for (var x=-1; x<=1; x++) {
            let at = p+vec2i(x,y);
            if (!tracedLow(at) || any(at<vec2i(0)) || any(at>=vec2i(flight.size.zw))) { continue; }
            let tap = currentLow(at);
            if (tap.moments.w <= 0.0) { continue; }
            let ranges = textureLoad(intervals,at,0).xy;
            let gap = max(max(ranges.x - block.y, block.x - ranges.y),0.0);
            let w = 1.0 / (1.0 + gap * 100.0);
            lower = min(lower,tap.light);
            upper = max(upper,tap.light);
            moments += w*(1.0-tap.light.a)*tap.moments.xyz;
            opacity += w*(1.0-tap.light.a);
            sum += w*tap.light;
            total += w;
        }
    }
    if (!fresh) {
        if (total < 0.001) { saveLow(p,marchLow(p,8u)); return; }
        if (opacity < 0.0001) { saveLow(p,cell); return; }
        cell = LowCloud(sum/total, vec4f(moments/opacity,2.0));
    }
    let old = previousLow(ray,cell.moments.xyz);
    if (old.moments.w > 0.0 && (fresh || old.moments.w == 1.0)) {
        let margin = 0.035*(upper-lower)+0.001;
        let bounded = clamp(old.light,lower-margin,upper+margin);
        let edge = smoothstep(0.06,0.45,upper.a-lower.a);
        let trust = mix(0.85,0.50,max(edge,flight.drift.w));
        cell.light = mix(cell.light,bounded,trust);
        cell.moments = vec4f(mix(cell.moments.xyz,old.moments.xyz,trust),cell.moments.w);
    }
    saveLow(p,cell);
}
