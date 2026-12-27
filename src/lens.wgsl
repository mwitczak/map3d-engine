struct Weather {
    surface: vec4f,
    fog: vec4f,
    drift: vec4f,
    field: vec4u,
    layer: vec4f,
    seasons: vec4f,
}
struct View {
    vp: mat4x4f,
    lightVP: mat4x4f,
    eye: vec4f,
    sun: vec4f,
    lens: vec4f,
    cutaway: vec4f,
    direct: vec4f,
    ambient: vec4f,
    lightGrid: vec4f,
    weather: Weather,
    photo: vec4f,
    effects: vec4f,
    display: vec4f,
    extra: vec4f,
    look: vec4f,
    volume: vec4f,
    air: vec4f,
    nearVP: mat4x4f,
    spotVP: mat4x4f,
    nearSun: vec4f,
    spotShadow: vec4f,
    shelterVP: mat4x4f,
    groundVP: mat4x4f,
    ground: vec4f,
    shelter: vec4f,
    bokeh: vec4f,
    grade: vec4f,
    roots: vec4f,
    wallLight: array<vec4f, 2>,
    veil: vec4f,
    disc: vec4f,
    pathInfo: vec4f,
    pathBounds: vec4f,
    pathPoints: array<vec4f, 9>,
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var depth: texture_depth_2d;
@group(0) @binding(3) var glow: texture_2d<f32>;
@group(0) @binding(4) var linearClamp: sampler;
@group(0) @binding(5) var contactMap: texture_2d<f32>;
@group(0) @binding(6) var colorTable: texture_3d<f32>;
@group(0) @binding(7) var<storage, read> correction: vec4f;
@group(0) @binding(11) var<uniform> solar: vec4f;
override contact: bool = true;
override halfContact: bool = false;

@vertex fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((i<<1u)&2u), f32(i&2u));
    return vec4f(p*2.0-vec2f(1), 0, 1);
}
fn bound(p: vec2i) -> vec2i {
    return clamp(p, vec2i(0), vec2i(textureDimensions(depth)) - vec2i(1));
}
fn distanceFromDepth(d: f32) -> f32 {
    let near = view.lens.x;
    let far = view.lens.y;
    return near * far / (near + (1.0-d)*(far-near));
}
fn distanceAt(p: vec2i) -> f32 {
    return distanceFromDepth(textureLoad(depth, bound(p), 0));
}

fn ambientOcclusion(p: vec2i, z: f32) -> f32 {
    var occlusion = 0.0;
    let radius = clamp(view.eye.w / z, 2.0, 12.0);
    var dir = vec2f(1,0);
    for (var i = 0; i < 4; i++) {
        let o = vec2i(round(dir*radius));
        let a = z - distanceAt(p + o);
        let b = z - distanceAt(p - o);
        let weight = 1.0 - smoothstep(1.5, 5.0, max(abs(a),abs(b)));
        occlusion += weight * smoothstep(0.04, 0.85, a+b);
        dir = vec2f(dir.x-dir.y,dir.x+dir.y)*0.707107;
    }
    return 1.0 - 0.095*occlusion;
}

@fragment fn contactPass(@builtin(position) p: vec4f) -> @location(0) f32 {
    let at = vec2i(p.xy) * 2;
    let d = textureLoad(depth, at, 0);
    if (d >= 1.0) { return 1.0; }
    return ambientOcclusion(at, distanceFromDepth(d));
}

/// The share of ambient light that reaches a pixel.
fn contactAt(p: vec2i, d: f32) -> f32 {
    if (!contact || view.grade.w >= 2.0 || d >= 1.0) { return 1.0; }
    if (halfContact) {
        let coord = (vec2f(p) + vec2f(1)) / (2.0 * vec2f(textureDimensions(contactMap)));
        return textureSampleLevel(contactMap, linearClamp, coord, 0.0).r;
    }
    return ambientOcclusion(p, distanceFromDepth(d));
}

fn aperture(p: vec2i, z: f32) -> vec3f {
    let y = f32(p.y) / f32(textureDimensions(hdr).y) - 0.5;
    let plane = view.lens.z * (1.0 + view.photo.x*y);
    let coc = view.lens.w * smoothstep(view.photo.y, 0.85, abs(1.0 - plane/z));
    var sum = textureLoad(hdr, p, 0).rgb;
    var weight = 1.0;
    if (coc > 0.55 && coc <= 1.5) {
        var counts: array<u32, 9>;
        var dir = vec2f(1,0);
        for (var i = 0; i < 16; i++) {
            let r = sqrt((f32(i)+0.5)/16.0);
            let d = vec2i(round(dir * r * coc));
            counts[4 + d.x + 3*d.y] += 1u;
            dir = vec2f(-0.73737*dir.x - 0.67549*dir.y, 0.67549*dir.x - 0.73737*dir.y);
        }
        weight += f32(counts[4]);
        sum *= weight;
        for (var i = 0; i < 9; i++) {
            if (i == 4 || counts[i] == 0u) { continue; }
            let q = bound(p + vec2i(i % 3 - 1, i / 3 - 1));
            let w = f32(counts[i]) * smoothstep(0.76, 0.98, distanceAt(q)/z);
            sum += textureLoad(hdr, q, 0).rgb * w;
            weight += w;
        }
    } else if (coc > 1.5) {
        var dir = vec2f(1,0);
        for (var i = 0; i < 16; i++) {
            let r = sqrt((f32(i)+0.5)/16.0);
            let q = bound(p + vec2i(round(dir * r * coc)));
            let sampleZ = distanceAt(q);
            let w = smoothstep(0.76, 0.98, sampleZ/z);
            sum += textureLoad(hdr, q, 0).rgb * w;
            weight += w;
            dir = vec2f(-0.73737*dir.x - 0.67549*dir.y, 0.67549*dir.x - 0.73737*dir.y);
        }
    }
    return sum / weight;
}

// The matrices and the curve in agx() are adapted from "Minimal AgX Implementation"
// https://iolite-engine.com/blog_posts/minimal_agx_implementation
//
// MIT License
//
// Copyright (c) 2024 Missing Deadlines (Benjamin Wrensch)
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.

/// The AgX film curve. Bright saturated colours fade towards white instead of clipping.
fn agx(color: vec3f) -> vec3f {
    let inset = mat3x3f(0.842479062, 0.042328242, 0.042375655, 0.0784336, 0.878468636, 0.0784336, 0.079223745, 0.079166127, 0.879142974);
    let outset = mat3x3f(1.196879005, -0.052896852, -0.052971636, -0.098020881, 1.15190313, -0.098043450, -0.09902974, -0.098961177, 1.151073673);
    let v = clamp((log2(max(inset * color, vec3f(1e-6))) + 12.47393) / 16.5, vec3f(0), vec3f(1));
    let w = v * v;
    var curve = 15.5 * w * w * w - 40.14 * w * w * v + 31.96 * w * w - 6.868 * w * v + 0.4298 * w + 0.1191 * v - 0.00232;
    curve = pow(max(curve, vec3f(0)), vec3f(1.2));
    curve = mix(vec3f(dot(curve, vec3f(0.2126, 0.7152, 0.0722))), curve, 1.25);
    return pow(clamp(outset * curve, vec3f(0), vec3f(1)), vec3f(2.2));
}

/// Light of the scene through the lens, before exposure.
fn gathered(p: vec2i) -> vec3f {
    let d = textureLoad(depth, p, 0);
    let z = distanceFromDepth(d);
    var x: vec3f;
    if (view.lens.w > 0.0) { x = aperture(p, z); }
    else { x = textureLoad(hdr, p, 0).rgb; }
    x *= contactAt(p, d);
    if (view.effects.y > 0.0) {
        let coords = (vec2f(p) + vec2f(0.5)) / (4.0 * vec2f(textureDimensions(glow)));
        x += view.effects.y * textureSampleLevel(glow, linearClamp, coords, 0.0).rgb;
    }
    if (view.veil.w > 0.0 && solar.x > 0.0) {
        let pixel = vec2f(p) + 0.5 - 0.5 * vec2f(textureDimensions(hdr));
        let q = max(0.0, 1.0 - dot(normalize(vec3f(pixel, view.eye.w)), view.veil.xyz));
        // Feather the inverse-square tail between 8 and 25 degrees.
        let spread = (1.0 - smoothstep(0.009732, 0.093692, q)) / (1.0 + q * 54.0);
        x += vec3f(0.045 * view.veil.w * solar.x * spread);
    }
    return x;
}

/// Colour within the range of the display, and in A how far a highlight goes beyond it.
fn developed(p: vec2i, light: vec3f) -> vec4f {
    var x = light;
    let uv = (vec2f(p) + vec2f(0.5)) / vec2f(textureDimensions(hdr));
    let corners = smoothstep(0.06, 0.5, dot(uv - vec2f(0.5), uv - vec2f(0.5)));
    x *= (1.0 - corners * view.effects.x) * view.photo.z;
    x *= vec3f(1) + view.display.y * vec3f(0.18, 0.02, -0.17);
    let luma = dot(x, vec3f(0.2126, 0.7152, 0.0722));
    x = clamp(mix(vec3f(luma), x, view.photo.w), vec3f(0), vec3f(65504));
    var mapped = clamp(x*(2.51*x+vec3f(0.03))/(x*(2.43*x+vec3f(0.59))+vec3f(0.14)), vec3f(0), vec3f(1));
    if (view.look.z > 0.0) { mapped = agx(x); }
    if (view.display.x <= 1.0) { return vec4f(mapped, 1); }
    let energy = max(luma, 0.5 * max(x.r, max(x.g, x.b)));
    let excess = max(0.0, energy - mix(0.55, 0.78, view.direct.w));
    let shoulder = excess / (excess + mix(0.55, 1.35, view.direct.w));
    return vec4f(mapped, 1.0 + (view.display.x - 1.0) * shoulder * shoulder);
}

fn encoded(c: vec3f) -> vec3f {
    return select(1.055*pow(c,vec3f(1.0/2.4))-vec3f(0.055),12.92*c,c<=vec3f(0.0031308));
}

fn decoded(c: vec3f) -> vec3f {
    return select(pow((c + vec3f(0.055)) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}

fn photo(p: vec2i) -> vec3f {
    let film = developed(p, gathered(p));
    return film.rgb * film.a;
}

/// The same picture with the measured exposure and the colour table, which works on sRGB values.
fn graded(p: vec2i) -> vec3f {
    var light = gathered(p);
    if (view.grade.z > 0.0) { light *= exp2(correction.y); }
    let film = developed(p, light);
    var color = film.rgb;
    if (view.grade.x > 0.0) {
        let plain = encoded(color);
        let place = (plain * (view.grade.y - 1.0) + vec3f(0.5)) / view.grade.y;
        let changed = textureSampleLevel(colorTable, linearClamp, place, 0.0).rgb;
        color = decoded(mix(plain, changed, view.grade.x));
    }
    return color * film.a;
}

@fragment fn linearOutput(@builtin(position) p: vec4f) -> @location(0) vec4f {
    return vec4f(photo(vec2i(p.xy)),1);
}
@fragment fn encodedOutput(@builtin(position) p: vec4f) -> @location(0) vec4f {
    return vec4f(encoded(photo(vec2i(p.xy))),1);
}
@fragment fn linearGraded(@builtin(position) p: vec4f) -> @location(0) vec4f {
    return vec4f(graded(vec2i(p.xy)),1);
}
@fragment fn encodedGraded(@builtin(position) p: vec4f) -> @location(0) vec4f {
    return vec4f(encoded(graded(vec2i(p.xy))),1);
}
