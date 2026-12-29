@vertex fn vsActor(@location(0) p: vec3f, @location(1) n: vec2f,
                   @location(2) color: vec4f, @location(3) params: vec2f,
                   @location(4) effect: vec4u, @location(9) offset: vec3f) -> Surface {
    var s = meshSurface(p, n, color, params, effect);
    s.clip = actorClip(offset);
    return s;
}

@vertex fn vsActorModel(@location(0) p: vec3f, @location(1) n: vec2f,
                        @location(2) color: vec4f, @location(3) params: vec2f,
                        @location(4) effect: vec4u, @location(5) at: vec3f,
                        @location(6) scale: vec3f, @location(7) q: vec4f,
                        @location(8) tint: vec4u, @location(9) offset: vec3f) -> Surface {
    var s = placed(p, n, color, params, effect, at, scale, q, tint);
    s.clip = actorClip(offset + rotated(q, p * scale));
    return s;
}

@vertex fn vsActorLeaves(@location(0) p: vec3f, @location(1) n: vec2f,
                         @location(2) color: vec4f, @location(3) params: vec2f,
                         @location(4) effect: vec4u, @location(5) at: vec3f,
                         @location(6) scale: vec3f, @location(7) q: vec4f,
                         @location(8) tint: vec4u, @location(9) offset: vec3f) -> Leaf {
    return leafSurface(p, n, color, params, effect, at, scale, q, tint, vec4f(offset, 1));
}

@vertex fn vsActorBlades(@location(0) p: vec3f, @location(1) n: vec2f,
                         @location(2) color: vec4f, @location(3) params: vec2f,
                         @location(4) effect: vec4u, @location(5) at: vec3f,
                         @location(6) scale: vec3f, @location(7) q: vec4f,
                         @location(8) tint: vec4u, @location(9) offset: vec3f) -> Blade {
    return bladeSurface(p, n, color, params, effect, at, scale, q, tint, vec4f(offset, 1));
}
