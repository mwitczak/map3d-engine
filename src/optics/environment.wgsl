@group(0) @binding(52) var shadowOut: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(53) var<storage, read_write> hemiOut: Hemisphere;

fn solarColumn(q: vec2f, i: u32) -> f32 {
    let band = wx.layers[i];
    if (band.z == 0.0 || band.w == 0.0) { return 1.0; }
    let h = 0.5*(band.x + band.y);
    let xy = q + h*wx.sun.xy / wx.sun.z;
    return exp(-band.w * sheetMask(xy,i) / wx.sun.z);
}

fn projectPoint(id: vec2u, index: u32) -> vec2f {
    let uv = (vec2f(id)+0.5)/vec2f(textureDimensions(shadowOut)) - 0.5;
    return wx.maps[index].xy + uv / wx.maps[index].z;
}

fn writeColumn(id: vec2u, q: vec2f, low: f32) {
    let t = vec3f(low, solarColumn(q,1u), solarColumn(q,2u));
    textureStore(shadowOut,id,vec4f(t,t.r*t.g*t.b));
}

@compute @workgroup_size(8,8)
fn projectFast(@builtin(global_invocation_id) id: vec3u) {
    let q = projectPoint(id.xy,0u);
    writeColumn(id.xy,q,solarColumn(q,0u));
}

fn lowTransmission(origin: vec3f, r: vec3f, footprint: f32) -> f32 {
    let hit = cloudInterval(origin,r,120000.0,0u);
    if (hit.y <= hit.x) { return 1.0; }
    let ds = (hit.y-hit.x)/8.0;
    var depth = 0.0;
    for (var k = 0u; k<8u; k++) {
        let p = origin + r*(hit.x+(f32(k)+0.5)*ds);
        depth += coarseCloud(p, max(footprint,0.25*ds));
    }
    return exp(-ds*depth);
}

fn projectClouds(local: vec2u, index: u32) {
    // The full-size target stays bound while dispatching only this strip.
    let id = local + vec2u(0u,wx.fieldSeed.y);
    let q = projectPoint(id,index);
    var low = 1.0;
    if (wx.flags.y > 0.0) {
        let z = wx.layers[0].x;
        let origin = vec3f(q + wx.sun.xy*(z/wx.sun.z),z);
        let footprint = max(0.00465*abs(z)/wx.sun.z, 1.0/(wx.maps[index].z*f32(textureDimensions(shadowOut).x)));
        low = lowTransmission(origin,wx.sun.xyz,footprint);
    } else {
        low = solarColumn(q,0u);
    }
    writeColumn(id,q,low);
}

@compute @workgroup_size(8,8)
fn projectNear(@builtin(global_invocation_id) id: vec3u) { projectClouds(id.xy,0u); }

@compute @workgroup_size(8,8)
fn projectFar(@builtin(global_invocation_id) id: vec3u) { projectClouds(id.xy,2u); }

fn environmentRay(id: vec2u) -> vec3f {
    let uv = (vec2f(id)+0.5) / vec2f(textureDimensions(lutOut));
    let azimuth = (uv.x-0.5)*6.28318531;
    let elevation = (0.5-uv.y)*3.14159265;
    return vec3f(vec2f(cos(azimuth),sin(azimuth))*cos(elevation), sin(elevation));
}

@compute @workgroup_size(8,8)
fn fastEnvironment(@builtin(global_invocation_id) id: vec3u) {
    let r = environmentRay(id.xy);
    textureStore(lutOut,id.xy,vec4f(thinCover(wx.eye.xyz,r,fastBeam(),0.0),1));
}

@compute @workgroup_size(8,8)
fn environment(@builtin(global_invocation_id) id: vec3u) {
    let r = environmentRay(id.xy);
    let beam = solarTransmission(max(0.0,wx.eye.z+wx.planet.y),wx.sun.z)*wx.source.rgb;
    var color = skyWithoutDisc(r);
    for (var j=0u; j<3u; j++) {
        let i = select(j,2u-j,r.z>0.0);
        if (i==0u && wx.flags.y>0.0) {
            let t = lowTransmission(wx.eye.xyz,r,100.0);
            color = mix(sheetSource(r,i,0.7,beam*wx.mean.y*wx.mean.z),color,t);
        } else {
            color = cloudSheet(color,wx.eye.xyz,r,i,beam,0.0);
        }
    }
    textureStore(lutOut,id.xy,vec4f(color,1));
}

@compute @workgroup_size(8,8)
fn mipEnvironment(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(lutOut);
    if (any(id.xy>=size)) { return; }
    let uv = (vec2f(id.xy)+0.5) / vec2f(size);
    textureStore(lutOut,id.xy,textureSampleLevel(environmentMap,longitudeWrap,uv,0,0.0));
}

/// Integrate cosine-weighted radiance divided by pi. A horizontal normal
/// averages all azimuths. Ground return uses the same albedo as the sky LUT.
fn reduceSky(beam: vec3f) {
    var up = vec3f(0);
    var side = vec3f(0);
    for (var k=0u; k<128u; k++) {
        let mu = (f32(k)+0.5)/128.0;
        let uv = vec2f(fract(f32(k)*0.61803399),acos(mu)*0.31830989);
        let color = textureSampleLevel(environmentMap,longitudeWrap,uv,i32(wx.blend.z),1.0).rgb;
        up += color * (mu/64.0);
        side += color * (sqrt(1.0-mu*mu)*0.31830989/64.0);
    }
    let ground = wx.absorber.w * (up*wx.wind.z + beam*wx.source.rgb*(max(wx.sun.z,0.0)*wx.mean.w*wx.wind.w*0.31830989));
    hemiOut.up = vec4f(up*wx.wind.z,1);
    hemiOut.side = vec4f(side*wx.wind.z + 0.5*ground,1);
    hemiOut.down = vec4f(ground,1);
    hemiOut.beam = vec4f(beam,1);
}

@compute @workgroup_size(1)
fn fastIrradiance() { reduceSky(fastBeam()); }

@compute @workgroup_size(1)
fn integrateIrradiance() { reduceSky(solarTransmission(max(0.0,wx.planet.y),wx.sun.z)); }
