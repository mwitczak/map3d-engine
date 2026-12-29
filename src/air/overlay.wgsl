fn foreground(clip: vec4f, softness: f32) -> f32 {
    var visibility = 0.0;
    for (var i=0;i<SAMPLES;i++) {
        let d = cameraSample(hitDepth,vec2i(clip.xy),i);
        if (cameraAhead(clip.z,d)) {
            var part = 1.0;
            if (softness>0.0 && !cameraSky(d)) {
                part = clamp((cameraDistance(d)-cameraDistance(clip.z))/softness,0.0,1.0);
            }
            visibility += part;
        }
    }
    return visibility / f32(SAMPLES);
}

fn detailPath(clip: vec4f) -> vec4f {
    let uv = clip.xy / vec2f(flight.size.xy);
    let direction = pathRay(uv);
    let ray = normalize(direction);
    let d = cameraDistance(clip.z)*length(direction);
    return volumePath(uv,ray,d,false);
}

fn veil(clip: vec4f, color: vec3f, alpha: f32, additive: bool) -> vec4f {
    if (alpha<=0.0) { discard; }
    let path = detailPath(clip);
    let cover = select(alpha,0.0,additive);
    return vec4f(path.rgb*cover+path.w*alpha*color,cover);
}

@fragment fn airDrop(drop: Drop) -> @location(0) vec4f {
    let sample = droplet(drop);
    return veil(drop.clip,sample.rgb,sample.a*foreground(drop.clip,0.0),false);
}

@fragment fn airParticle(p: Puff) -> @location(0) vec4f {
    let mask = p.alpha*(1.0-smoothstep(0.0,1.0,dot(p.corner,p.corner)));
    return veil(p.clip,p.color,mask*foreground(p.clip,p.look.x),p.look.y>0.0);
}

@fragment fn airWire(w: WireSurface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let s = Surface(w.clip,w.p,w.n,w.color,w.params,w.effect,w.uv);
    cutout(s);
    var alpha = foreground(w.clip,0.0);
    if (view.air.y>0.0) {
        let edge = abs(w.cover.z-0.5)*2.0;
        let profile = mix(1.0,(1.0-smoothstep(0.15,1.0,edge))*1.45,1.0-smoothstep(1.4,2.8,w.cover.y));
        alpha *= clamp(w.cover.x*profile,0.0,1.0);
    }
    if (alpha<0.008) { discard; }
    let n = select(-w.n,w.n,outside(front));
    let incidence = max(0.0,dot(view.sun.xyz,n));
    var light = probeFill(w.p,n,surfaceSky(n));
    if (incidence>0.0 && any(view.direct.xyz>vec3f(0))) {
        light += surfaceSun() * (incidence/3.141593 * sunlight(w.p,n,n,false)*cloudShade(w.p));
    }
    return veil(w.clip, w.color*light+localLight(s,n,0.0,0.0),alpha,false);
}
