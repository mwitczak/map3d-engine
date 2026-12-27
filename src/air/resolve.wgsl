// Clip each tap to the actual covered sample before combining columns.
// The bilinear footprint expands only at an incompatible depth boundary.
fn lowAt(uv: vec2f,d: f32,sky: bool) -> LowCloud {
    let q = uv*vec2f(flight.size.zw)-0.5;
    let start = vec2i(floor(q));
    let extent = vec2i(flight.size.zw);
    let at = d*0.001;
    var sum = vec4f(0);
    var total = 0.0;
    var mean = 0.0;
    var opacity = 0.0;
    let firstSky = sky && flight.phase.y!=0u;
    for (var k=0; k<13; k++) {
        var p = start + vec2i(k&1,k>>1u);
        var w = 0.0;
        if (k<4) {
            let b = vec2f(1) - abs(q-vec2f(p));
            // After a cut, combine all four subpixel strata on sky rays.
            // Keep normal bilinear reconstruction on the following phases.
            w = select(b.x*b.y,mix(b.x*b.y,0.25,0.65),firstSky);
        } else {
            // The first frame has no temporal neighbours. At a cloud
            // boundary gather one more ring of independent sky strata.
            if (k==4 && total>0.85 && !(firstSky && opacity>0.025 && opacity<0.975*total)) { break; }
            p = vec2i(round(q))+vec2i((k-4)%3-1,(k-4)/3-1);
            if (all(p>=start) && all(p<=start+1)) { continue; }
            let delta = q - vec2f(p);
            w = select(0.12,0.38,firstSky)/(1.0+dot(delta,delta));
        }
        if (any(p<vec2i(0)) || any(p>=extent)) { continue; }
        let m = textureLoad(cloudMeasure,p,0);
        if (m.w<=0.0) { continue; }
        let range = textureLoad(intervals,p,0).xy;
        if (sky && range.y<119.9) { continue; }
        let gap = max(max(range.x-at,at-range.y),0.0);
        if (!sky) { w /= 1.0+200.0*gap; }
        total += w;
        if (at<=m.x || m.z<=0.0) { sum.w+=w; continue; }
        var c = textureLoad(cloudImage,p,0);
        if (at<m.z) {
            let f = clamp((at-m.x)/max(1e-6,m.z-m.x),0.0,1.0);
            let t = pow(max(c.a,1e-8),f);
            let part = select(f,(1.0-t)/max(1e-6,1.0-c.a),c.a<0.9999);
            c = vec4f(c.rgb*part,t);
        }
        sum += w*c;
        opacity += w*(1.0-c.a);
        mean += w*(1.0-c.a)*min(m.y,at);
    }
    if (opacity<0.00001 || total<0.00001) { return emptyLow(1.0); }
    return LowCloud(sum/total, vec4f(0,mean/opacity,0,1));
}

// Insert each layer once from far to near. The prefix of mixed clear air
// and local fog stays in front of the layer rather than being dimmed twice.
fn volumePath(uv: vec2f, ray: vec3f, d: f32, sky: bool) -> vec4f {
    let end = min(d,aerialRange());
    var path = gridAir(uv,ray,end);
    if (sky) {
        let baseline = clearAir(uv,end);
        let clear = clearSky(ray);
        let tail = max(clear.rgb - baseline.rgb,vec3f(0));
        let t = min(1.0,path.a/max(0.0001,baseline.a));
        // A sky ray has no surface behind it. Carry only the disc through
        // each cloud in alpha, without a second projected cloud shadow.
        path = vec4f(path.rgb + tail*t, clear.a*t);
    }
    for (var k=0u;k<3u;k++) {
        let i = select(k,2u-k,ray.z>=0.0);
        let hit = cloudInterval(wx.eye.xyz,ray,d,i);
        if (hit.y<=hit.x) { continue; }
        var m = (hit.x+hit.y)*0.5;
        var cloud: vec4f;
        if (i==0u && wx.flags.y>0.0) {
            let low = lowAt(uv,d,sky);
            cloud = low.light;
            m = clamp(1000.0*low.moments.y,hit.x,hit.y);
        } else {
            cloud = sheetOptics(wx.eye.xyz,ray,d,i);
        }
        if (cloud.w>=1.0) { continue; }
        let a = gridAir(uv,ray,min(aerialRange(),m));
        path = vec4f(a.rgb + a.a*cloud.rgb + cloud.a*(path.rgb-a.rgb),path.a*cloud.a);
    }
    return path;
}

fn atDepth(uv: vec2f, v: vec3f, z: f32) -> vec4f {
    let r = normalize(v);
    let sky = z>=1.0;
    let d = select(hitZ(z)*length(v),horizonDistance(r),sky);
    return volumePath(uv,r,d,sky);
}

fn singleColor(p: vec2i, uv: vec2f, v: vec3f, z: f32) -> vec4f {
    let path = atDepth(uv,v,z);
    if (z >= 1.0) { return path; }
    let c = textureLoad(litImage,p,0).rgb;
    return vec4f(path.rgb+path.a*airContact(p,z)*c,0);
}

@fragment fn resolveOne(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy / vec2f(flight.size.xy);
    let p = vec2i(pos.xy);
    return singleColor(p,uv,pathRay(uv),textureLoad(hitDepth,p,0));
}

@fragment fn resolveFour(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy / vec2f(flight.size.xy);
    let p = vec2i(pos.xy);
    let v = pathRay(uv);
    let depth = vec4f(textureLoad(hitDepth,p,0),textureLoad(hitDepth,p,1),
                      textureLoad(hitDepth,p,2),textureLoad(hitDepth,p,3));
    let lo = min(min(depth.x,depth.y),min(depth.z,depth.w));
    let hi = max(max(depth.x,depth.y),max(depth.z,depth.w));
    // Group slopes within one centimetre too. A single foreground sample
    // against sky must always take the per-sample branch.
    if (lo==hi || (hi<1.0 && hitZ(hi)-hitZ(lo)<0.01)) {
        return singleColor(p,uv,v,dot(depth,vec4f(0.25)));
    }
    let coverage = dot(select(vec4f(0),vec4f(0.25),depth<vec4f(1)),vec4f(1));
    // Recover the mean of the direct samples while applying each path.
    // The hardware resolve is then free as an HDR destination after GI.
    var direct = vec3f(0);
    var throughput = 0.0;
    var disc = 0.0;
    var sum = vec3f(0);
    var last = -1.0;
    var path = PASS_AIR;
    for (var i=0; i<4; i++) {
        let z = depth[i];
        if (z!=last) {
            path = atDepth(uv,v,z);
            if (z < 1.0) { path.w *= airContact(p,z); }
            last = z;
        }
        if (z >= 1.0) {
            disc += path.w;
            sum += path.rgb;
            continue;
        }
        let surface = textureLoad(sampleImage,p,i).rgb;
        direct += surface;
        throughput += path.w;
        sum += path.rgb + path.w*surface;
    }
    let indirect = (textureLoad(litImage,p,0).rgb - 0.25*direct) / max(0.25,coverage);
    return vec4f(0.25*(sum + throughput*indirect),0.25*disc);
}
