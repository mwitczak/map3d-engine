// Emit short-lived plumes above breaking crests. Each cell has its own
// clock and jittered origin. The crest at release is reconstructed from
// the peak band, so replay and camera cuts need no particle simulation.
@group(1) @binding(5) var sprayDepth: texture_depth_2d;

struct Spray {
    @builtin(position) clip: vec4f,
    @location(0) corner: vec2f,
    @location(1) @interpolate(flat) light: vec4f,
    @location(2) @interpolate(flat) shape: vec4f,
}

@vertex fn sprayVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Spray {
    let hidden = Spray(vec4f(0,0,-1,1), vec2f(0), vec4f(0), vec4f(0));
    let fine = ocean.surface.z > 0.0;
    let count = select(64u,104u,fine);
    let dominant = max(ocean.waves[0].wind.w, ocean.waves[1].wind.w);
    let step = clamp(0.42*dominant, 0.56, 2.85) * select(1.0,0.84,fine);
    let cell = vec2i(floor(view.eye.xy / step)) + vec2i(vec2u(index%count,index/count)) - i32(count/2u);
    let key = bitcast<vec2u>(cell);
    let seed = scrambled((key.x * 0x52dce729u) ^ (key.y * 0x38495ab5u));
    let clock = ocean.surface.w / (0.65+0.74*jitter(seed)) + jitter(seed+1u);
    let id = scrambled(seed+u32(floor(clock)));
    let at = (vec2f(cell) + vec2f(jitter(id),jitter(id+1u))) * step;
    let bed = depthExposure(at);
    let field = select(1u,0u,bed.y>=0.5);
    let sea = ocean.waves[field];
    let speed = sea.wind.z;
    let hs = sea.wind.w;
    if (speed <= 7.0 || hs < 0.25 || bed.x < 0.08) { return hidden; }
    let gale = smoothstep(8.0,31.0,speed);
    let wind = sea.wind.xy;
    let t = fract(clock);
    let lift = (1.42+3.72*gale) * (0.72+0.48*jitter(id+2u));
    let age = t * (2.0*lift/9.81);
    let band = 1u+4u*field;
    let phaseSpeed = 9.81/sea.shape.x;
    let p = fieldPosition(at,bed.x,sea) + vec2f(phaseSpeed*age,0);
    let uv = p/sea.span.x + 0.5 / vec2f(textureDimensions(travelMap));
    let peak = textureSampleLevel(travelMap,oceanRepeat,uv,band,0.0);
    let curl = textureSampleLevel(waveMap,oceanRepeat,uv,band,0.0).w;
    let strength = smoothstep(0.38-0.18*gale,0.70-0.16*gale,peak.z/hs + 0.68*curl);
    if (strength < 0.004) { return hidden; }

    let shoal = smoothstep(0.06,0.95,bed.x/hs);
    // Air drag bends the top of the plume downwind as it rises.
    let advance = age * (0.57*phaseSpeed + t*0.28*speed);
    let drift = (jitter(id+3u)-0.5) * 2.1 * age;
    let xy = at + wind * (advance + peak.x*shoal) + across(wind) * (drift + peak.y*shoal);
    let mean = ocean.surface.x - dot(xy,xy)*ocean.surface.y;
    let pos = vec3f(xy,mean + peak.z*shoal + age*(lift-4.905*age));
    let toEye = view.eye.xyz-pos;
    let range = max(0.001,length(toEye));
    let sight = toEye / range;
    let radius = step * (0.23+0.96*t) * (0.66 + 0.65*jitter(id+4u));
    let fade = smoothstep(1.3*radius,3.8*radius,range)
        * (1.0-smoothstep(0.24,0.46,distance(at,view.eye.xy)/(step*f32(count))))
        * (1.0-smoothstep(3.0,14.0,abs(view.eye.z-mean)/hs));
    if (fade < 0.005) { return hidden; }
    let corner = vec2f(f32(vertex & 1u),f32(vertex >> 1u))*2.0-1.0;
    let rows = transpose(view.vp);
    let plume = vec3f(wind*(0.62+gale*t),0.19*(1.0-2.0*t));
    let tangent = plume - sight*dot(plume,sight);
    let offset = normalize(rows[0].xyz)*corner.x + normalize(rows[1].xyz)*corner.y;
    let stretch = offset + 1.16*tangent*dot(tangent,offset);
    let clip = view.vp * vec4f(pos + stretch*radius,1);
    let source = pow(saturate(-dot(sight,view.sun.xyz)),8.0);
    let diffuse = surfaceSky(vec3f(0,0,1));
    let direct = surfaceSun() * cloudShade(pos) * (0.08 + 0.18*max(0.0,view.sun.z) + 0.53*source);
    let alpha = strength * fade * smoothstep(7.0,12.0,speed) * smoothstep(0.0,0.25,t)
        * (1.0-smoothstep(0.42,1.0,t)) * (0.32+0.32*gale) * select(1.0,0.82,fine);
    return Spray(clip,corner,vec4f((direct+diffuse)*vec3f(0.76,0.83,0.86),alpha),
        vec4f(radius, t, 122.0*jitter(id+5u), 23.0*jitter(id+6u)));
}

@fragment fn sprayColor(s: Spray) -> @location(0) vec4f {
    let d = textureLoad(sprayDepth,vec2i(s.clip.xy),0);
    let behind = view.lens.x*view.lens.y / (view.lens.x + (1.0-d)*(view.lens.y-view.lens.x));
    let clear = saturate((behind - 1.0/s.clip.w) / s.shape.x);
    let shell = 1.0-smoothstep(0.02,1.0,dot(s.corner,s.corner));
    let q = s.corner + s.shape.zw;
    let roll = mottling(2.6*q + vec2f(0,0.6*s.shape.y));
    let grains = mottling(8.7*q + roll);
    let density = saturate(shell*(0.73 + 1.75*roll + 1.03*grains));
    return vec4f(s.light.rgb,s.light.w*clear*density);
}
