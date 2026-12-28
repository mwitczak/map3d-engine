@group(0) @binding(64) var canopyShapes: texture_2d_array<f32>;
@group(0) @binding(65) var canopyKinds: texture_2d_array<u32>;
@group(0) @binding(66) var<storage, read> canopyNodes: array<u32>;

const HANDOVER: vec2f = vec2f(270, 330);
const CASTOVER: vec2f = vec2f(140, 190);
const PITCH: vec3f = vec3f(550, 950, 1e9);

struct Canopy {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    @location(2) at: vec4f,
    @location(3) @interpolate(flat) layer: u32,
    @location(4) @interpolate(flat) base: f32,
}

fn canopyNode(layer: u32, at: vec2i) -> vec3f {
    let place = vec2u(at + vec2i(1));
    let v = canopyNodes[layer * 4489u + place.y * 67u + place.x];
    return vec3f(f32(bitcast<i32>(v << 16u) >> 16u) * 0.05, f32((v >> 16u) & 255u) * 0.25, f32(v >> 24u) / 255.0);
}

struct Lattice { place: vec3f, normal: vec3f, at: vec4f }

fn canopyPlace(vertex: u32, corner: vec2f, what: u32, base: f32) -> Lattice {
    let grid = vec2i(vec2u(vertex % 17u, vertex / 17u));
    let part = (what >> 8u) & 15u;
    let at = vec2i(vec2u(part % 4u, part / 4u)) * 16 + grid;
    let layer = what & 255u;
    let level = what >> 12u;
    let pitch = 1i << level;
    let flat = corner + vec2f(grid) * 4.0;
    var node = canopyNode(layer, at);
    let odd = (grid / pitch) & vec2i(1);
    if (level < 2u && odd.x + odd.y > 0) {
        let reach = PITCH[level];
        let gone = clamp((distance(view.eye.xyz, vec3f(flat, base)) - 0.9 * reach) / (0.1 * reach), 0.0, 1.0);
        node = mix(node, 0.5 * (canopyNode(layer, at - odd * pitch) + canopyNode(layer, at + odd * pitch)), gone);
    }
    let east = canopyNode(layer, at + vec2i(1, 0));
    let west = canopyNode(layer, at - vec2i(1, 0));
    let north = canopyNode(layer, at + vec2i(0, 1));
    let south = canopyNode(layer, at - vec2i(0, 1));
    let most = max(max(max(east.y, west.y), max(north.y, south.y)), max(node.y, 0.01));
    let normal = normalize(vec3f(west.x + west.y - east.x - east.y, south.x + south.y - north.x - north.y, 8.0));
    return Lattice(vec3f(flat, node.x + node.y), normal, vec4f(vec2f(at) * 4.0, node.y, node.y / most));
}

@vertex fn vsCanopy(@builtin(vertex_index) vertex: u32, @location(5) corner: vec2f, @location(6) what: u32, @location(7) base: f32) -> Canopy {
    let l = canopyPlace(vertex, corner, what, base);
    return Canopy(view.vp * vec4f(l.place, 1), l.place, l.normal, l.at, what & 255u, base);
}

fn handedOver(p: vec2f, base: f32, range: vec2f) -> f32 {
    return smoothstep(range.x, range.y, distance(view.eye.xyz, vec3f((floor(p / 16.0) + 0.5) * 16.0, base)));
}

fn frayed(p: vec2f, open: f32, high: f32) -> bool { return open < 0.03 || high < 1.0 + 2.6 * mottling(p * 0.7); }

fn foam(p: vec3f) -> f32 {
    let layer = floor(p.z);
    let turn = layer * vec2f(17.3, 9.1);
    return mix(mottling(p.xy + turn), mottling(p.xy + turn + vec2f(17.3, 9.1)), smoothstep(0.0, 1.0, p.z - layer));
}

struct Roof { surface: Surface, light: Shaded }

fn roofed(c: Canopy) -> Roof {
    let step = vec2f(length(dpdx(c.p)), length(dpdy(c.p)));
    if (shareOf(c.clip.xy, 0u) >= handedOver(c.p.xy, c.base, HANDOVER)) { discard; }
    let pixel = sqrt(step.x * step.y);
    let level = clamp(log2(max(pixel, 0.01)), 0.0, 5.0);
    let place = c.at.xy / 256.0;
    let shape = textureSampleLevel(canopyShapes, pictures, place, c.layer, level);
    if (frayed(c.p.xy, shape.b, c.at.z)) { discard; }
    let size = 256u >> u32(level);
    let kind = textureLoad(canopyKinds, min(vec2u(max(place, vec2f(0)) * f32(size)), vec2u(size - 1u)), c.layer, i32(level)).rg;
    let form = kind.x;
    let style = u32(forms.list[form].leaf.w);
    let own = vec2f(shape.a, f32(kind.y) / 255.0);
    let full = fullness(style, own);
    let sprays = foam(c.p * 2.1) * (1.0 - smoothstep(0.25, 0.8, pixel));
    let boughs = vec2f(foam(c.p * 0.7) * (1.0 - smoothstep(0.7, 2.0, pixel)), sprays);
    let color = leafColor(style, linearColor(forms.list[form].leaf.xyz), own, vec2f(0.5 + 0.8 * boughs.x, own.x), 1.0) * (1.0 + 0.7 * boughs.x + 0.9 * sprays);
    let twigs = linearColor(forms.list[form].twig.xyz) * (1.0 + 0.6 * boughs.x);
    let n = normalize(vec3f(0.3 * c.n.xy + (shape.rg * 2.0 - vec2f(1)) + 0.7 * boughs + 0.4 * sprays, max(c.n.z, 0.45)));
    let sun = view.sun.xyz;
    let ahead = textureSampleLevel(canopyShapes, pictures, place + sun.xy * (2.2 / 256.0), c.layer, level).b;
    let shaded = clamp(1.0 - 1.9 * (ahead - shape.b), 0.12, 1.0);
    let deep = smoothstep(0.22, 0.98, shape.b + 0.25 * sprays);
    var open = vec3f(shaded * mix(0.08, 0.8, deep), mix(0.2, 0.82, deep), 0.0);
    open = mix(vec3f(1, 1, 0), open, view.volume.z) * mix(0.22, 1.0, smoothstep(0.15, 0.85, c.at.w) * smoothstep(0.2, 0.62, c.n.z));
    let surface = Surface(c.clip, c.p, n, mix(twigs, color, full), vec2f(0), vec4u(0), vec2f(0));
    cutout(surface);
    return Roof(surface, foliageLight(surface, full, open, forms.list[form].foot.w));
}

@fragment fn shadeCanopy(c: Canopy) -> @location(0) vec4f { return litColor(roofed(c).light); }
@fragment fn shadeSplitCanopy(c: Canopy) -> Split {
    let r = roofed(c);
    return splitColor(r.surface, true, r.light);
}

fn lowered(l: Lattice) -> vec3f { return l.place - vec3f(0, 0, min(3.0, 0.3 * l.at.z)); }

struct CanopyShadow {
    @builtin(position) clip: vec4f,
    @location(0) p: vec2f,
    @location(1) at: vec3f,
    @location(2) @interpolate(flat) layer: u32,
    @location(3) @interpolate(flat) base: f32,
}

@vertex fn shadowCanopy(@builtin(vertex_index) vertex: u32, @location(5) corner: vec2f, @location(6) what: u32, @location(7) base: f32) -> CanopyShadow {
    let l = canopyPlace(vertex, corner, what, base);
    return CanopyShadow(view.lightVP * vec4f(lowered(l), 1), l.place.xy, l.at.xyz, what & 255u, base);
}

@fragment fn canopyShadow(c: CanopyShadow) {
    if (shareOf(c.clip.xy, 0u) >= handedOver(c.p, c.base, CASTOVER)) { discard; }
    if (frayed(c.p, textureSampleLevel(canopyShapes, pictures, c.at.xy / 256.0, c.layer, 1.0).b, c.at.z)) { discard; }
}

@vertex fn solidCanopy(@builtin(vertex_index) vertex: u32, @location(5) corner: vec2f, @location(6) what: u32, @location(7) base: f32) -> @builtin(position) vec4f {
    return view.lightVP * vec4f(lowered(canopyPlace(vertex, corner, what, base)), 1);
}
