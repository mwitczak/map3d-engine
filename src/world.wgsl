@group(0) @binding(0) var<uniform> vp: mat4x4f;
struct Varying {
    @builtin(position) position: vec4f,
    @location(0) color: vec3f,
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f,
              @location(2) color: vec3f, @location(3) surface: vec2f) -> Varying {
    let daylight = 0.32 + 0.85 * max(dot(n, normalize(vec3f(-1, -1, 2))), 0.0);
    return Varying(vp * vec4f(p, 1), pow(color, vec3f(2.2)) * daylight);
}
@fragment fn linear(v: Varying) -> @location(0) vec4f { return vec4f(v.color, 1); }
@fragment fn encoded(v: Varying) -> @location(0) vec4f {
    return vec4f(pow(v.color, vec3f(1.0 / 2.2)), 1);
}
