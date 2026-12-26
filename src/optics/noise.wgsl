/// Integer lattice hashes wrap at the octave's cell count, before interpolation.
fn fieldHash(k: vec3i, period: i32) -> u32 {
    let c = vec3u((k+period)%vec3i(period));
    var h = wx.fieldSeed.x ^ (c.x*0x8da6b343u) ^ (c.y*0xd8163841u) ^ (c.z*0xcb1ab31fu);
    h = (h ^ (h>>16u))*0x7feb352du;
    h = (h ^ (h>>15u))*0x846ca68bu;
    return h ^ (h>>16u);
}

fn randomTriple(h: u32) -> vec3f {
    return vec3f(vec3u(h,h>>10u,h>>20u) & vec3u(1023u)) / 1023.0;
}

fn perlin(uv: vec3f, period: i32) -> f32 {
    let p = uv * f32(period);
    let cell = vec3i(floor(p));
    let f = fract(p);
    let t = f*f*f*(f*(f*6.0-15.0)+10.0);
    var n = 0.0;
    for (var k = 0; k < 8; k++) {
        let v = vec3i(k&1, (k>>1u)&1, (k>>2u)&1);
        let grad = normalize(randomTriple(fieldHash(cell+v,period))-0.5);
        let w = select(1.0-t,t,v==vec3i(1));
        n += w.x*w.y*w.z * dot(grad, f-vec3f(v));
    }
    return n;
}

fn worley(uv: vec3f, period: i32) -> f32 {
    let p = uv * f32(period);
    let cell = vec3i(floor(p));
    let f = fract(p);
    var nearest = 1.0;
    for (var k = 0; k < 27; k++) {
        let v = vec3i(k%3,(k/3)%3,k/9)-1;
        let delta = vec3f(v)+randomTriple(fieldHash(cell+v,period))-f;
        nearest = min(nearest, dot(delta,delta));
    }
    return 1.0-sqrt(nearest);
}

@group(0) @binding(50) var noiseOut: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(51) var fieldOut: texture_storage_2d_array<rgba8unorm, write>;

@compute @workgroup_size(4,4,4)
fn bakeNoise(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(noiseOut);
    let uv = (vec3f(id)+0.5)/vec3f(size);
    let scale = select(4,8,size.x > 32u);
    let body = worley(uv,scale);
    let medium = worley(uv,scale*2);
    let fine = worley(uv,scale*4);
    let shape = 0.5 + 1.25*perlin(uv,scale/2) + 0.55*(body-0.5);
    textureStore(noiseOut,id,vec4f(shape,body,medium,fine));
}

fn fieldRanks(uv: vec2f, salt: i32) -> vec4f {
    let p = uv*vec2f(32.0);
    var result = vec4f(0);
    var amplitude = 1.0;
    for (var level=0; level<4; level++) {
        let scale = 1i << u32(level);
        let xyz = vec3i(vec2i(floor(p*f32(scale))), salt);
        let f = smoothstep(vec2f(0),vec2f(1),fract(p*f32(scale)));
        var octave = vec4f(0);
        for (var i=0; i<4; i++) {
            let at = vec2i(i&1,i>>1u);
            let h = fieldHash(xyz+vec3i(at,0), 32*scale);
            let sample4 = vec4f(vec4u(h,h>>8u,h>>16u,h>>24u)&vec4u(255u)) / 255.0;
            let w = select(1.0-f,f,at==vec2i(1));
            octave += w.x*w.y*sample4;
        }
        result += amplitude*(octave-0.5);
        amplitude *= 0.55;
    }
    // Approximate the CDF of the weighted lattice samples, sigma about 0.255.
    return 1.0 / (1.0+exp(-6.60*result));
}

@compute @workgroup_size(8,8)
fn bakeField(@builtin(global_invocation_id) id: vec3u) {
    let uv = (vec2f(id.xy)+0.5)/vec2f(textureDimensions(fieldOut));
    textureStore(fieldOut,id.xy,id.z,fieldRanks(uv,i32(id.z)*13));
}

@compute @workgroup_size(4,4,4)
fn mipNoise(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(noiseOut);
    if (any(id>=size)) { return; }
    let uv = (vec3f(id)+0.5)/vec3f(size);
    textureStore(noiseOut,id,textureSampleLevel(cloudBody,periodic,uv,0.0));
}

@compute @workgroup_size(8,8)
fn mipField(@builtin(global_invocation_id) id: vec3u) {
    let size = textureDimensions(fieldOut);
    if (any(id.xy>=size)) { return; }
    let uv = (vec2f(id.xy)+0.5)/vec2f(size);
    textureStore(fieldOut,id.xy,id.z,textureSampleLevel(cloudField,periodic,uv,id.z,0.0));
}
