@group(0) @binding(48) var lutOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(49) var aerialOut: texture_storage_3d<rgba16float, write>;

/// Positive distance to space or negative distance to ground. Rationalize short distances.
fn atmosphereEnd(h: f32, mu: f32) -> f32 {
    let radius = wx.planet.x;
    let along = (radius+h)*mu;
    let ground = h*(2.0*radius+h);
    if (mu < 0.0 && along*along >= ground) {
        return -ground / max(0.001, sqrt(max(0.0,along*along-ground))-along);
    }
    let top = max(0.0,(AIR_HEIGHT-h)*(2.0*radius+AIR_HEIGHT+h));
    let chord = sqrt(along*along+top);
    if (along < 0.0) { return chord-along; }
    return top/max(0.001,chord+along);
}

fn altitudeAlong(h: f32, mu: f32, d: f32) -> f32 {
    let radius = wx.planet.x+h;
    let delta = d*(2.0*radius*mu+d);
    return max(0.0, h + delta/(radius+sqrt(max(0.0,radius*radius+delta))));
}

@compute @workgroup_size(8,8)
fn transmittance(@builtin(global_invocation_id) id: vec3u) {
    let uv = (vec2f(id.xy)+0.5) / vec2f(textureDimensions(lutOut));
    let h = uv.y*uv.y*AIR_HEIGHT;
    let mu = mix(tangentMu(h),1.0,uv.x*uv.x);
    let extent = abs(atmosphereEnd(h,mu));
    var total = vec3f(0);
    var d = 0.0;
    for (var k = 1u; k <= 40u; k++) {
        let next = extent * (f32(k*k)/1600.0);
        let at = altitudeAlong(h,mu,0.5*(d+next));
        total += (next-d)*airAt(at,0.0).extinction;
        d = next;
    }
    textureStore(lutOut, id.xy, vec4f(exp(-total),1.0));
}

/// Isotropic incident and return fractions from a Fibonacci sphere. Bound the
/// geometric series per channel even for a perfectly reflecting lower boundary.
@compute @workgroup_size(8,8)
fn multiScatter(@builtin(global_invocation_id) id: vec3u) {
    let uv = (vec2f(id.xy)+0.5) / vec2f(textureDimensions(lutOut));
    let h = uv.y*uv.y*AIR_HEIGHT;
    let solar = uv.x*2.0-1.0;
    var radiance = vec3f(0);
    var fraction = vec3f(0);
    for (var i = 0u; i < 32u; i++) {
        let mu = (f32(i)+0.5)/16.0 - 1.0;
        let cosine = solar*mu + sqrt(max(0.0,(1.0-mu*mu)*(1.0-solar*solar))) * cos(f32(i)*2.39996323);
        let extent = atmosphereEnd(h,mu);
        let ds = abs(extent)/12.0;
        var through = vec3f(1);
        for (var j = 0u; j < 12u; j++) {
            let d = (f32(j)+0.5)*ds;
            let at = altitudeAlong(h,mu,d);
            let sun = ((wx.planet.x+h)*solar + cosine*d)/(wx.planet.x+at);
            let c = airAt(at,cosine);
            let tr = exp(-ds*c.extinction);
            let weight = through * (1.0-tr) / max(c.extinction,vec3f(1e-12));
            radiance += weight*c.directed*solarTransmission(at,sun);
            fraction += weight*c.scattering;
            through *= tr;
        }
        if (extent < 0.0) {
            let sun = ((wx.planet.x+h)*solar - cosine*extent)/wx.planet.x;
            radiance += through * wx.absorber.w * max(0.0,sun) * 0.31830989 * solarTransmission(0.0,sun);
            fraction += through * wx.absorber.w;
        }
    }
    textureStore(lutOut,id.xy,vec4f(radiance/max(vec3f(1.6),32.0-fraction),1.0));
}

@compute @workgroup_size(8,8)
fn skyView(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(lutOut);
    if (any(id.xy >= size)) { return; }
    let uv = (vec2f(id.xy)+0.5) / vec2f(size);
    let v = 2.0*uv.y-1.0;
    let horizon = skyElevation();
    let angle = horizon + v*abs(v)*(1.57079633-sign(v)*horizon);
    let mu = sin(angle);
    let h = max(0.1, wx.eye.z+wx.planet.y);
    let cosine = wx.sun.z*mu + length(wx.sun.xy)*cos(angle)*cos(3.14159265*uv.x);
    let extent = atmosphereEnd(h,mu);
    var through = vec3f(1);
    var radiance = vec3f(0);
    var d = 0.0;
    for (var i = 1u; i <= 32u; i++) {
        let next = abs(extent)*f32(i*i)/1024.0;
        let mid = 0.5*(d+next);
        let at = altitudeAlong(h,mu,mid);
        let sun = ((wx.planet.x+h)*wx.sun.z+cosine*mid)/(wx.planet.x+at);
        let c = airAt(at,cosine);
        let tr = exp(-(next-d)*c.extinction);
        let source = c.directed*solarTransmission(at,sun) + c.scattering*isotropicReturn(at,sun);
        radiance += through * source * (1.0-tr) / max(c.extinction,vec3f(1e-12));
        through *= tr;
        d = next;
    }
    radiance *= AIR_RADIANCE;
    if (extent < 0.0) {
        let sun = ((wx.planet.x+h)*wx.sun.z+cosine*d)/wx.planet.x;
        radiance += through*wx.absorber.w*(solarTransmission(0.0,sun)*max(0.0,sun)*0.31830989 + isotropicReturn(0.0,sun));
    }
    let night = vec3f(0.006,0.012,0.039)*wx.kinds.w;
    textureStore(lutOut,id.xy,vec4f(radiance*wx.source.rgb + night,1));
}

@compute @workgroup_size(8,8)
fn aerialPerspective(@builtin(global_invocation_id) id: vec3u) {
    let ndc = (vec2f(id.xy)+0.5)/16.0-1.0;
    let r = normalize(wx.rays[0].xyz + ndc.x*wx.rays[1].xyz - ndc.y*wx.rays[2].xyz);
    let h = max(0.0, wx.eye.z+wx.planet.y);
    var air = vec4f(0,0,0,1);
    var d = 0.0;
    for (var k = 1u; k <= 32u; k++) {
        let next = f32(k*k)*(aerialRange()/1024.0);
        let mid = 0.5*(d+next);
        let at = altitudeAlong(h,r.z,mid);
        let sun = ((wx.planet.x+h)*wx.sun.z + dot(wx.sun.xyz,r)*mid)/(wx.planet.x+at);
        let a = clearStep(at,sun,dot(wx.sun.xyz,r),next-d);
        air = vec4f(air.rgb+air.a*a.rgb, air.a*a.a);
        textureStore(aerialOut,vec3u(id.xy,k-1u),air);
        d = next;
    }
}
