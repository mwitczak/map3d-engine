// Appended to world.wgsl, so that a decal is lit exactly like the surface below it.

const ELLIPSE: f32 = 1.0;
const TRACK: f32 = 2.0;

struct DecalSurface {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    /// Metres from the centre, across and along.
    @location(1) at: vec2f,
    @location(2) @interpolate(flat) extent: vec2f,
    @location(3) @interpolate(flat) n: vec3f,
    @location(4) @interpolate(flat) color: vec4f,
    /// Softness, then shape.
    @location(5) @interpolate(flat) look: vec2f,
}

@vertex fn vsDecal(@builtin(vertex_index) vertex: u32, @location(0) center: vec4f,
                   @location(1) across: vec4f, @location(2) along: vec4f,
                   @location(3) color: vec4f) -> DecalSurface {
    let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - vec2f(1);
    let p = center.xyz + across.xyz * corner.x + along.xyz * corner.y;
    // Moving along the line of sight changes the depth and not the place in the image.
    // The second term is what a 32-bit depth buffer cannot tell apart at this distance.
    let sight = view.eye.xyz - p;
    let away = length(sight);
    let lift = min(center.w + 2.4e-7 * away * away / view.lens.x, 0.5 * away);
    let extent = vec2f(length(across.xyz), length(along.xyz));
    return DecalSurface(view.vp * vec4f(p + sight * (lift / max(away, 0.0001)), 1), p, corner * extent, extent,
        normalize(cross(across.xyz, along.xyz)), vec4f(linearColor(color.rgb), color.a), vec2f(across.w, along.w));
}

/// Fade over a share of the half size, and over one pixel at least.
fn decalEdge(inside: f32, fade: f32, pixel: f32) -> f32 {
    return smoothstep(0.0, max(max(fade, pixel), 1e-5), inside);
}

fn decalCover(d: DecalSurface) -> f32 {
    let pixel = fwidth(d.at);
    let radius = length(d.at / d.extent);
    let radiusPixel = fwidth(radius);
    // Bars bent at the middle, 0.4 widths apart. They count from the start, so that strips can join.
    let bar = (d.at.y + d.extent.y + 0.5 * abs(d.at.x)) / (0.8 * d.extent.x);
    let barPixel = fwidth(bar);
    if (d.look.y == ELLIPSE) { return decalEdge(1.0 - radius, d.look.x, radiusPixel); }
    let inside = d.extent - abs(d.at);
    if (d.look.y == TRACK) {
        return decalEdge(inside.x, d.look.x * d.extent.x, pixel.x) * mix(0.55, 1.0, paneCover(bar, 0.6, barPixel));
    }
    let fade = d.look.x * min(d.extent.x, d.extent.y);
    return decalEdge(inside.x, fade, pixel.x) * decalEdge(inside.y, fade, pixel.y);
}

fn decalSurface(d: DecalSurface) -> Surface {
    return Surface(d.clip, d.p, d.n, d.color.rgb, vec2f(0.95, 0), vec4u(0), vec2f(0));
}

@fragment fn decalColor(d: DecalSurface) -> @location(0) vec4f {
    let s = decalSurface(d);
    let size = footprint(s);
    let cover = d.color.a * decalCover(d);
    cutout(s);
    return vec4f(litColor(shaded(s, true, size)).rgb, cover);
}

@fragment fn decalSplit(d: DecalSurface) -> Split {
    let s = decalSurface(d);
    let size = footprint(s);
    let cover = d.color.a * decalCover(d);
    cutout(s);
    let result = splitColor(s, true, shaded(s, true, size));
    return Split(vec4f(result.color.rgb, cover), vec4f(result.surface.rgb, cover));
}
