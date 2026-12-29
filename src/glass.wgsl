@group(0) @binding(68) var paneDepth: texture_depth_2d;
override paneSamples: i32 = 1;

struct Pane {
    @builtin(position) clip: vec4f,
    @location(0) offset: vec3f,
    @location(1) @interpolate(flat) normal: vec3f,
    @location(2) @interpolate(flat) color: vec4f,
}

@vertex fn paneVertex(@location(0) point: vec3f, @location(1) n: vec2f, @location(2) tint: vec4f) -> Pane {
    var clip = view.vp * vec4f(point, 1);
    var offset = point - view.eye.xyz;
    if (REVERSED_DEPTH) {
        clip = actorClip(point);
        offset = point;
    }
    return Pane(clip, offset, direction(n), vec4f(linearColor(tint.rgb), tint.a));
}

@fragment fn paneColor(p: Pane) -> @location(0) vec4f {
    var count = 0.0;
    for (var i = 0; i < paneSamples; i++) {
        let d = cameraSample(paneDepth, vec2i(p.clip.xy), i);
        count += select(0.0, 1.0, cameraAhead(p.clip.z, d));
    }
    if (count == 0.0) { discard; }
    let coverage = count / f32(paneSamples);
    let ray = normalize(p.offset);
    let r = reflect(ray, p.normal);
    let cosine = saturate(abs(dot(ray, p.normal)));
    let fresnel = 0.04 + 0.96 * pow(1.0 - cosine, 5.0);
    var sky = vec3f(0);
    if (view.grade.w > 0.0) {
        sky = skyEnvironment(r, 0.0);
    } else {
        let beyond = plainSky(r, skyVisibility(r, view.eye.z + p.offset.z));
        sky = mix(legacyAirColor(r), beyond.rgb, view.display.w);
    }
    let tint = p.color.rgb * surfaceSky(vec3f(0, 0, 1));
    let through = p.color.a * (1.0 - fresnel);
    let color = fresnel * sky + (1.0 - fresnel) * (1.0 - p.color.a) * tint;
    return coverage * vec4f(color, 1.0 - through);
}
