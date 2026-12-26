// Whole plants. Near ones are models of wood and leaf cards, far ones are pictures that know their depth.
// Everything about a plant follows from its record and its form, so all distances agree on it.

struct Form {
    /// Metres of its models, then the layer of its pictures.
    size: vec4f,
    /// Lower and upper end of the leaves and their radius, then the height of the foot as a share.
    crown: vec4f,
    /// Leaf colour, then the card style.
    leaf: vec4f,
    /// Colour at the foot, then how much light passes through the leaves.
    foot: vec4f,
    /// Colour of the trunk, then how far tips bend.
    trunk: vec4f,
    /// Colour of twigs, then the first spray and 16 times their number.
    twig: vec4f,
}
struct Forms {
    /// Steps between the views, pixels from one picture to the next, pictures in a row and pixels of an atlas in Y.
    atlas: vec4f,
    list: array<Form, 256>,
}
/// A record of 32 bytes as it arrived.
struct Plant { a: vec4u, b: vec4u }

@group(0) @binding(60) var pictures: sampler;
@group(0) @binding(61) var leafPictures: texture_2d_array<f32>;
@group(0) @binding(62) var shapePictures: texture_2d_array<f32>;
@group(0) @binding(63) var woodPictures: texture_2d_array<f32>;
@group(0) @binding(29) var sprays: texture_2d_array<f32>;
@group(0) @binding(30) var<uniform> forms: Forms;
@group(0) @binding(31) var<storage, read> plants: array<Plant>;

/// Empty pixels around each picture.
const GUTTER: f32 = 8.0;
/// How far the middle of a picture comes towards the eye, as a share of the half depth of the plant.
const BULGE: f32 = 0.6;

/// A plant and the way from its models to the world: metres of the models are stretched, turned and moved.
struct Stand { at: vec3f, stretch: vec3f, turn: vec2f, form: u32, seed: u32 }

fn standing(index: u32) -> Stand {
    let p = plants[index];
    let form = p.a.y & 0xffffu;
    let size = vec3f(vec3u(p.b.y >> 16u, p.b.z & 0xffffu, p.b.y & 0xffffu)) * 0.01;
    let yaw = f32(p.b.z >> 16u) * (6.2831853 / 65536.0);
    return Stand(bitcast<vec3f>(vec3u(p.a.zw, p.b.x)), size / forms.list[form].size.xyz, vec2f(cos(yaw), sin(yaw)), form, p.b.w);
}
fn turned(t: vec2f, v: vec3f) -> vec3f { return vec3f(v.x * t.x - v.y * t.y, v.x * t.y + v.y * t.x, v.z); }
fn turnedBack(t: vec2f, v: vec3f) -> vec3f { return vec3f(v.x * t.x + v.y * t.y, v.y * t.x - v.x * t.y, v.z); }
fn inWorld(s: Stand, p: vec3f) -> vec3f { return s.at + turned(s.turn, p * s.stretch); }
/// The two numbers by which plants differ in colour and in time.
fn character(seed: u32) -> vec2f { return vec2f(jitter(seed), jitter(seed ^ 0x1f123bb5u)); }

/// One number per pixel and plant. A plant between two distances draws one of them where the number is small and the other elsewhere.
fn shareOf(pixel: vec2f, seed: u32) -> f32 {
    let shift = vec2f(f32(seed & 255u), f32((seed >> 8u) & 255u));
    return fract(52.982919 * fract(dot(floor(pixel) + shift, vec2f(0.06711056, 0.00583715))));
}
/// Whether another level draws this pixel.
fn elsewhere(pixel: vec2f, seed: u32, share: vec2f) -> bool {
    let u = shareOf(pixel, seed);
    return u < share.x || u >= share.y;
}

/// A steady number between 0 and 1 for a place on a card or a picture, at a grain close to one pixel.
/// Covers are tested against it, so that fine leaves keep their share of the pixels.
fn threshold(place: vec2f, width: f32, seed: u32) -> f32 {
    let scale = log2(1.0 / max(width, 1e-5));
    let level = floor(scale);
    let f = scale - level;
    let fine = vec2i(floor(place * exp2(level + 1.0)));
    let coarse = vec2i(floor(place * exp2(level)));
    let a = bitcast<vec2u>(fine);
    let b = bitcast<vec2u>(coarse);
    let x = mix(jitter((b.x * 0x8da6b343u) ^ (b.y * 0xd8163841u) ^ seed), jitter((a.x * 0x8da6b343u) ^ (a.y * 0xd8163841u) ^ seed), f);
    // The mix of two even numbers is not even. This makes it so again.
    let m = min(f, 1.0 - f);
    if (m < 0.001) { return clamp(x, 0.01, 1.0); }
    let low = x * x / (2.0 * m * (1.0 - m));
    let high = 1.0 - (1.0 - x) * (1.0 - x) / (2.0 * m * (1.0 - m));
    return clamp(select(select(high, (x - 0.5 * m) / (1.0 - m), x < 1.0 - m), low, x < m), 0.01, 1.0);
}

/// Colour of the wood at a place of a model. `twigs` tells where it turns into twigs, as shares of the crown.
fn woodColor(form: u32, p: vec3f, twigs: vec2f) -> vec3f {
    let high = p.z / forms.list[form].size.z;
    let foot = forms.list[form].crown.w;
    let bark = mix(forms.list[form].foot.xyz, forms.list[form].trunk.xyz, smoothstep(0.6 * foot, 1.35 * foot + 0.001, high + 0.05 * mottling(p.xy * 9.0 + p.zz)));
    let thin = smoothstep(twigs.x, twigs.y, length(p.xy) / forms.list[form].crown.z + 0.15 * smoothstep(0.72, 0.95, high));
    return linearColor(mix(bark, forms.list[form].twig.xyz, thin));
}

/// A place in the crown, which is a unit ball here.
fn inCrown(form: u32, p: vec3f) -> vec3f {
    let c = forms.list[form].crown;
    return (p - vec3f(0, 0, 0.5 * (c.x + c.y))) / vec3f(c.z, c.z, 0.5 * (c.y - c.x));
}

/// Sunlight and sky light at a place in the crown, then the metres of crown towards the sun.
fn openTo(s: Stand, inside: vec3f, full: f32) -> vec3f {
    let c = forms.list[s.form].crown;
    let size = vec3f(c.z, c.z, 0.5 * (c.y - c.x)) * s.stretch;
    let sun = turnedBack(s.turn, view.sun.xyz) / size;
    let leaves = 0.15 + 0.85 * full;
    var light = crownLight(inside, normalize(sun), leaves);
    light.x *= 1.0 + 0.6 * leaves * light.x * light.x;
    return vec3f(mix(vec2f(1), light.xy, view.volume.z), light.z / length(sun));
}

/// Light on leaves and wood. `leaf` tells how much of the pixel is leaves, and only those let light through.
fn foliageLight(s: Surface, leaf: f32, interpolated: vec3f, transmission: f32) -> Shaded {
    // As on leaf cards, clamp MSAA extrapolation before computing transmission.
    let open = max(interpolated, vec3f(0));
    var color = s.color;
    let laid = view.weather.surface.y * smoothstep(-0.1, 0.65, s.n.z + 0.35 * mottling(s.p.xy * 2.3 + s.p.zz)) * mix(0.35, 0.85, leaf);
    color = mix(color, vec3f(0.8, 0.86, 0.94), laid) * (1.0 - 0.25 * view.weather.surface.x);
    let l = view.sun.xyz;
    let ray = normalize(s.p - view.eye.xyz);
    let wrap = 0.3 * leaf;
    let front = max(0.0, (dot(s.n, l) + wrap) / (1.0 + wrap));
    let toward = clamp(dot(ray, l + 0.25 * s.n), 0.0, 1.0);
    let toward4 = toward * toward * toward * toward;
    let through = 0.24 * max(0.0, -dot(s.n, l)) + 0.5 * toward4 + 0.6 * toward4 * toward4 * toward4;
    var direct = vec3f(0);
    if (any(view.direct.xyz > vec3f(0))) {
        let sun = sunlight(s.p, s.n, s.n, false);
        let clouds = cloudShade(s.p);
        let most = mix(0.17, 1.0, open.x);
        let lit = min(sun * max(most, 1.0), most) * clouds;
        var behind = sun;
        // The leaves of the own crown let light through, but nothing beyond it does.
        if (open.z > 0.0 && toward4 > 0.04 && sun < 1.0) { behind = max(sun, 0.6 * sunlight(s.p + l * (open.z + 0.6), s.n, s.n, false)); }
        let shine = min(behind, sqrt(open.x)) * clouds * leaf * transmission;
        let filtered = color / max(dot(color, vec3f(0.3, 0.6, 0.1)), 0.001);
        direct = color / 3.141593 * surfaceSun() * (lit * front + shine * through * filtered);
    }
    let ambient = mix(vec3f(0.14, 0.11, 0.08), vec3f(0.37, 0.45, 0.54), s.n.z * 0.5 + 0.5);
    var fill = surfaceSky(s.n) * open.y;
    if (probeGrid.center.w > 0.0) { fill = probeFill(s.p, s.n, surfaceSky(s.n)) * open.y; }
    let air = cameraAir(s.p,ray);
    return Shaded(direct, fill * color, localLight(s, s.n, 0.0, 0.0), vec3f(0), color, air.w, air.rgb);
}

/// How far the outer end of a spray swings. `tip` grows from 0 at its twig to 1.
fn swung(p: vec3f, s: Stand, tip: f32, full: f32, rest: f32) -> vec3f {
    let wind = view.weather.drift.w;
    let reach = 1.0 - smoothstep(110.0, 160.0, distance(s.at, view.eye.xyz));
    if (wind * tip * reach <= 0.0) { return p; }
    let time = view.extra.z;
    let high = clamp(p.z - s.at.z, 0.0, 30.0);
    let caught = tip * reach * rest * high / (high + 4.0) * mix(0.3, 1.0, full);
    let flutter = 0.24 * sin(time * 2.9 + dot(p, vec3f(0.9, 0.7, 1.1)));
    let lean = 0.75 * forms.list[s.form].trunk.w * wind * caught * (0.4 + 1.1 * mottling((p.xy - gustTravel() * time) * 0.09) + flutter);
    return p + lean * vec3f(windAxis(), -0.35);
}

// ---- Wood ----

struct Wood {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    /// The place on the model.
    @location(2) own: vec3f,
    @location(3) open: vec3f,
    @location(4) @interpolate(flat) share: vec2f,
    @location(5) @interpolate(flat) form: u32,
    @location(6) @interpolate(flat) seed: u32,
}

@vertex fn vsWood(@location(0) p: vec3f, @location(1) n: vec2f, @location(5) index: u32, @location(6) share: vec2f) -> Wood {
    let s = standing(index);
    let place = inWorld(s, p);
    let full = fullness(u32(forms.list[s.form].leaf.w), character(s.seed));
    var open = vec3f(1, 1, 0);
    if (view.volume.z > 0.0) {
        let inside = inCrown(s.form, p);
        open = openTo(s, inside, full);
        // Below the crown its shadow falls on the trunk by the map alone.
        open = mix(vec3f(1, 1, 0), open, smoothstep(1.25, 0.9, length(inside)));
    }
    return Wood(view.vp * vec4f(place, 1), place, turned(s.turn, normalize(direction(n) / s.stretch)), p, vec3f(open.xy, 0), share, s.form, s.seed);
}

fn woodSurface(w: Wood, pixel: f32) -> Surface {
    // Furrows along the stem, as long as they are wider than a pixel.
    let around = dot(w.n.xy, vec2f(3.1, 2.3)) + dot(w.own.xy, vec2f(9.0, -7.0));
    let furrows = mottling(vec2f(around * 4.0, w.own.z * 1.7)) + 0.6 * mottling(vec2f(around * 11.0, w.own.z * 5.0));
    let color = woodColor(w.form, w.own, vec2f(0.1, 0.42)) * (1.0 + 0.55 * furrows * (1.0 - smoothstep(0.02, 0.12, pixel)));
    return Surface(w.clip, w.p, normalize(w.n), color, vec2f(0), vec4u(0), vec2f(0));
}

@fragment fn shadeWood(w: Wood) -> @location(0) vec4f {
    let pixel = length(fwidth(w.own));
    if (elsewhere(w.clip.xy, w.seed, w.share)) { discard; }
    let s = woodSurface(w, pixel);
    cutout(s);
    return litColor(foliageLight(s, 0.0, w.open, 0.0));
}

@fragment fn shadeSplitWood(w: Wood) -> Split {
    let pixel = length(fwidth(w.own));
    if (elsewhere(w.clip.xy, w.seed, w.share)) { discard; }
    let s = woodSurface(w, pixel);
    cutout(s);
    return splitColor(s, true, foliageLight(s, 0.0, w.open, 0.0));
}

struct WoodShadow {
    @builtin(position) clip: vec4f,
    @location(0) @interpolate(flat) share: vec2f,
    @location(1) @interpolate(flat) seed: u32,
}

@vertex fn shadowWood(@location(0) p: vec3f, @location(5) index: u32, @location(6) share: vec2f) -> WoodShadow {
    let s = standing(index);
    return WoodShadow(view.lightVP * vec4f(inWorld(s, p), 1), share, s.seed);
}

@fragment fn woodShadow(w: WoodShadow) { if (elsewhere(w.clip.xy, w.seed, w.share)) { discard; } }

// ---- Sprays ----

struct Spray {
    @builtin(position) clip: vec4f,
    @location(0) p: vec3f,
    @location(1) n: vec3f,
    @location(2) card: vec2f,
    @location(3) open: vec3f,
    @location(4) @interpolate(flat) share: vec2f,
    /// Form, mask, seed of the plant and seed of the card.
    @location(5) @interpolate(flat) kind: vec4u,
    @location(6) @interpolate(flat) character: vec2f,
}

fn maskOf(form: u32, card: u32) -> u32 {
    let range = u32(forms.list[form].twig.w);
    return (range & 15u) + (card >> 8u) % (range >> 4u);
}

@vertex fn vsSpray(@location(0) p: vec3f, @location(1) n: vec2f, @location(3) card: vec2f, @location(5) index: u32, @location(6) share: vec2f) -> Spray {
    let s = standing(index);
    let own = character(s.seed);
    let full = fullness(u32(forms.list[s.form].leaf.w), own);
    let tip = 1.0 - card.y;
    // What goes away stops moving first, since its picture stands still.
    let place = swung(inWorld(s, p), s, tip, full, select(1.0, share.y - share.x, share.x > 0.0));
    let inside = inCrown(s.form, p);
    var normal = turned(s.turn, normalize(direction(n) / s.stretch));
    var open = vec3f(1, 1, 0);
    if (view.volume.z > 0.0) {
        open = openTo(s, inside, full);
        // Each spray is darker towards its twig, where its own leaves and the next sprays cover it.
        open.y *= mix(1.0, 1.0 + (0.15 + 0.85 * full) * mix(-0.38, 0.16, tip), view.volume.z);
        let outward = turned(s.turn, inside / s.stretch);
        normal = normalize(mix(normal, 0.35 * normal + outward, view.volume.z) + vec3f(0, 0, 0.0001));
    }
    let seed = cardSeed(n);
    return Spray(view.vp * vec4f(place, 1), place, normal, card, open, share, vec4u(s.form, maskOf(s.form, seed), s.seed, seed), own);
}

struct Leaves { alpha: f32, leaf: f32, tilt: vec2f, hue: vec2f }

/// What a mask shows of its leaves and twigs. `width` is the size of a pixel on the card.
fn sprayCover(card: vec2f, mask: u32, seed: u32, full: f32, width: f32, facing: f32) -> Leaves {
    let level = log2(max(width * f32(textureDimensions(sprays).x), 1e-3));
    let texel = textureSampleLevel(sprays, pictures, card, mask, level);
    // Shoots lose their leaves one by one. From afar only their share counts.
    let cell = vec2u(card * 27.0);
    let own = unpack4x8unorm(scrambled((cell.x * 0x8da6b343u) ^ (cell.y * 0xd8163841u) ^ seed));
    let far = smoothstep(0.03, 0.1, width);
    // Every leaf has a tilt of its own, so close leaves take their colour from it.
    let hue = mix(clamp((texel.ba - vec2f(0.05)) / 0.9, vec2f(0), vec2f(1)), own.yz, smoothstep(0.008, 0.03, width));
    let stays = mix(step(own.x, full), full, far);
    let leaf = texel.r * stays;
    // Twigs stay visible as long as leaves do not close over them.
    let alpha = max(leaf, texel.g * mix(1.0, 0.75, far));
    // While a mask is larger than its pixels, its soft edge is only a filter. Make it as sharp as a pixel.
    let soft = clamp(exp2(level), 0.12, 1.0);
    return Leaves(clamp((alpha - 0.5) / soft + 0.5, 0.0, 1.0) * facing, leaf / max(alpha, 0.001), (texel.ba - vec2f(0.5)) * 2.0, hue);
}

struct Lit { surface: Surface, light: Shaded, alpha: f32 }

fn litSpray(s: Spray, soft: bool) -> Lit {
    // Take every difference between pixels before anything may end early.
    let width = max(length(dpdx(s.card)), length(dpdy(s.card)));
    let across = cross(dpdx(s.p), dpdy(s.p));
    let side = dpdx(s.p) * dpdy(s.card).y - dpdy(s.p) * dpdx(s.card).y;
    let facing = abs(dot(across, normalize(s.p - view.eye.xyz))) / max(length(across), 1e-12);
    if (elsewhere(s.clip.xy, s.kind.z, s.share)) { discard; }
    let form = s.kind.x;
    let style = u32(forms.list[form].leaf.w);
    let cover = sprayCover(s.card, s.kind.y, s.kind.w ^ s.kind.z, fullness(style, s.character), width, smoothstep(0.08, 0.28, facing));
    let fine = smoothstep(0.5, 1.5, width * f32(textureDimensions(sprays).x));
    if (cover.alpha < select(mix(0.5, threshold(s.card, width, s.kind.w), fine), 0.04, soft)) { discard; }
    let leaf = leafColor(style, linearColor(forms.list[form].leaf.xyz), s.character, cover.hue, 1.0) * (0.78 + 0.44 * cover.hue.x);
    let twig = linearColor(forms.list[form].twig.xyz);
    let u = side / max(length(side), 1e-9);
    let n = normalize(s.n + 0.55 * cover.leaf * (u * cover.tilt.x + vec3f(0, 0, cover.tilt.y)));
    let surface = Surface(s.clip, s.p, n, mix(twig, leaf, cover.leaf), s.card, vec4u(0), vec2f(0));
    cutout(surface);
    return Lit(surface, foliageLight(surface, cover.leaf, s.open, forms.list[form].foot.w), select(1.0, cover.alpha, soft));
}

@fragment fn shadeSpray(s: Spray) -> @location(0) vec4f { return litColor(litSpray(s, false).light); }
@fragment fn shadeSoftSpray(s: Spray) -> @location(0) vec4f {
    let l = litSpray(s, true);
    return vec4f(litColor(l.light).rgb, l.alpha);
}
fn splitFoliage(l: Lit) -> Split {
    let out = splitColor(l.surface, true, l.light);
    return Split(vec4f(out.color.rgb, l.alpha), out.surface);
}
@fragment fn shadeSplitSpray(s: Spray) -> Split { return splitFoliage(litSpray(s, false)); }
@fragment fn shadeSplitSoftSpray(s: Spray) -> Split { return splitFoliage(litSpray(s, true)); }

struct SprayShadow {
    @builtin(position) clip: vec4f,
    @location(0) card: vec2f,
    @location(1) @interpolate(flat) share: vec2f,
    @location(2) @interpolate(flat) kind: vec4u,
    @location(3) @interpolate(flat) full: f32,
}

@vertex fn shadowSpray(@location(0) p: vec3f, @location(1) n: vec2f, @location(3) card: vec2f, @location(5) index: u32, @location(6) share: vec2f) -> SprayShadow {
    let s = standing(index);
    let seed = cardSeed(n);
    let full = fullness(u32(forms.list[s.form].leaf.w), character(s.seed));
    return SprayShadow(view.lightVP * vec4f(inWorld(s, p), 1), card, share, vec4u(s.form, maskOf(s.form, seed), s.seed, seed), full);
}

@fragment fn sprayShadow(s: SprayShadow) {
    let width = max(length(dpdx(s.card)), length(dpdy(s.card)));
    if (elsewhere(s.clip.xy, s.kind.z, s.share)) { discard; }
    if (sprayCover(s.card, s.kind.y, s.kind.w ^ s.kind.z, s.full, width, 1.0).alpha < threshold(s.card, width, s.kind.w)) { discard; }
}

// ---- Pictures ----

struct Picture {
    @builtin(position) clip: vec4f,
    /// Where the ray meets the middle of the plant in the three nearest views, across each picture from -1 to 1.
    @location(0) uv: vec4f,
    @location(1) third: vec2f,
    /// How far that place moves in each view from the middle to the front of the plant.
    @location(2) @interpolate(flat) slope: vec4f,
    @location(3) @interpolate(flat) thirdSlope: vec2f,
    /// The three views as steps in X and Y, where their pictures are in the atlas and how much each one counts.
    @location(4) @interpolate(flat) views: vec4f,
    @location(5) @interpolate(flat) cells: vec4f,
    @location(6) @interpolate(flat) thirdView: vec4f,
    @location(7) @interpolate(flat) weights: vec3f,
    @location(8) @interpolate(flat) share: vec2f,
    /// The plant and its seed.
    @location(9) @interpolate(flat) plant: vec2u,
    /// Level of detail, how many views to blend and how many leaves there are.
    @location(10) @interpolate(flat) detail: vec3f,
}

/// Right and up in the view from a direction. The tool that makes the pictures follows the same rule.
struct Frame { right: vec3f, up: vec3f, dir: vec3f }
fn frameOf(dir: vec3f) -> Frame {
    let flat = length(dir.xy);
    let right = select(vec3f(1, 0, 0), vec3f(-dir.y, dir.x, 0) / max(flat, 1e-6), flat > 1e-4);
    return Frame(right, cross(dir, right), dir);
}
/// Half extents of the box around a form in such a view: across, upwards and towards the eye.
fn extentOf(form: u32, dir: vec3f) -> vec3f {
    let size = forms.list[form].size;
    let half = vec2f(0.5 * max(size.x, size.y), 0.5 * size.z);
    let flat = sqrt(max(0.0, 1.0 - dir.z * dir.z));
    return vec3f(half.x, half.y * flat + half.x * dir.z, half.x * flat + half.y * dir.z);
}
fn viewDirection(toward: vec2f) -> vec3f { return normalize(vec3f(toward, forms.atlas.x - abs(toward.x) - abs(toward.y))); }

/// The three views nearest to a direction and how much each one counts.
struct Around { views: vec4f, third: vec2f, weights: vec3f }
fn around(dir: vec3f) -> Around {
    let q = dir.xy / (abs(dir.x) + abs(dir.y) + dir.z) * forms.atlas.x;
    let a = abs(q);
    let cell = floor(a);
    let w = a - cell;
    let outer = w.x + w.y > 1.0;
    let turn = select(vec2f(-1), vec2f(1), q >= vec2f(0));
    let weights = select(vec3f(1.0 - w.x - w.y, w.x, w.y), vec3f(w.x + w.y - 1.0, 1.0 - w.y, 1.0 - w.x), outer);
    // The nearest one counts more than its share, or a crown would be a blur of three.
    let clear = weights * weights;
    return Around(vec4f(turn * (cell + select(vec2f(0), vec2f(1), outer)), turn * (cell + vec2f(1, 0))), turn * (cell + vec2f(0, 1)), clear / (clear.x + clear.y + clear.z));
}

/// The middle of a picture in its atlas, in pixels.
fn cellOf(toward: vec2f) -> vec2f {
    // Whole numbers, since a GPU may get a little less than 1 for 7.0 / 7.0.
    let n = i32(forms.atlas.x);
    let at = vec2i(round(toward));
    let row = at.y + n;
    let left = n - at.y + 1;
    let number = select(row * row, 2 * n * (n + 1) + 1 - left * left, at.y > 0) + at.x + n - abs(at.y);
    let columns = i32(forms.atlas.z);
    return (vec2f(vec2i(number % columns, number / columns)) + 0.5) * forms.atlas.y;
}

/// Where a ray meets the plane through the middle of a view, and how that place moves with the depth.
fn crossed(form: u32, toward: vec2f, place: vec3f, ray: vec3f) -> vec4f {
    let f = frameOf(viewDirection(toward));
    let e = extentOf(form, f.dir);
    let across = vec2f(dot(ray, f.right) / e.x, -dot(ray, f.up) / e.y) / min(dot(ray, f.dir), -0.05 * length(ray));
    return vec4f(vec2f(dot(place, f.right) / e.x, -dot(place, f.up) / e.y) - across * dot(place, f.dir), across * e.z);
}

/// A place on the outline of a plant in a view from `dir`, in metres from its middle. It runs around the box of the crown, without
/// its upper corners, and narrows below towards the foot of the trunk, so that few pixels are empty. Number 8 is the middle of the crown.
fn outlineOf(form: u32, dir: vec3f, vertex: u32) -> vec2f {
    let crown = forms.list[form].crown;
    let half = 0.5 * forms.list[form].size.z;
    let flat = sqrt(max(0.0, 1.0 - dir.z * dir.z));
    let high = abs(dir.z);
    let middle = (0.5 * (crown.x + crown.y) - half) * flat;
    let reach = (0.5 * (crown.y - crown.x) * flat + crown.z * high) * 1.03;
    if (vertex > 7u) { return vec2f(0, middle); }
    let right = vertex > 1u && vertex < 6u;
    let row = select((9u - vertex) & 7u, vertex - 2u, right);
    let foot = 0.16 * crown.z;
    var place = vec2f(foot, min(middle - reach, -half * flat - foot * high));
    if (row > 0u) { place = vec2f(select(1.0, 0.5, row == 3u) * 1.03 * crown.z, middle + reach * vec4f(0, -1, 0.5, 1)[row]); }
    return place * vec2f(select(-1.0, 1.0, right), 1);
}

/// A picture hangs on a flat pyramid of its outline and a tip. The tip is closer to the eye, so that the depth of the pyramid is
/// close to that of the leaves and the GPU can leave out what is hidden. What a pixel needs of the views changes evenly across it.
@vertex fn vsPicture(@builtin(vertex_index) vertex: u32, @location(5) index: u32, @location(6) share: vec2f) -> Picture {
    let s = standing(index);
    let size = forms.list[s.form].size;
    let middle = vec3f(0, 0, 0.5 * size.z);
    let way = turnedBack(s.turn, view.eye.xyz - s.at) / s.stretch - middle;
    let facing = normalize(way);
    let f = frameOf(facing);
    let e = extentOf(s.form, vec3f(facing.xy, abs(facing.z)));
    // What stands in front of the middle looks larger.
    let grow = 1.0 + e.z / max(length(way) - e.z, 0.5 * e.z);
    let corner = outlineOf(s.form, facing, vertex);
    var place = (f.right * corner.x + f.up * corner.y) * grow;
    if (vertex > 7u) { place += f.dir * (BULGE * e.z); }
    // Views way below the horizon take those at the horizon.
    let near = around(normalize(vec3f(way.xy, max(way.z, 0.0)) + vec3f(1e-5, 0, 0)));
    let ray = place - way;
    let a = crossed(s.form, near.views.xy, place, ray);
    let b = crossed(s.form, near.views.zw, place, ray);
    let c = crossed(s.form, near.third, place, ray);
    let texels = distance(s.at, view.eye.xyz) / view.eye.w;
    let level = clamp(log2(max((forms.atlas.y - 2.0 * GUTTER) * texels / (2.0 * e.y * s.stretch.z), 1e-3)), 0.0, 3.0);
    let full = fullness(u32(forms.list[s.form].leaf.w), character(s.seed));
    let blend = smoothstep(36.0, 48.0, s.stretch.z * size.z / texels);
    return Picture(view.vp * vec4f(inWorld(s, middle + place), 1), vec4f(a.xy, b.xy), c.xy, vec4f(a.zw, b.zw), c.zw,
        near.views, vec4f(cellOf(near.views.xy), cellOf(near.views.zw)), vec4f(near.third, cellOf(near.third)), near.weights, share,
        vec2u(index, s.seed), vec3f(level, blend, full));
}

/// One of the three views of a pixel.
struct Glance { view: vec2f, cell: vec2f, uv: vec2f, slope: vec2f }
fn glance(p: Picture, i: i32) -> Glance {
    if (i == 0) { return Glance(p.views.xy, p.cells.xy, p.uv.xy, p.slope.xy); }
    if (i == 1) { return Glance(p.views.zw, p.cells.zw, p.uv.zw, p.slope.zw); }
    return Glance(p.thirdView.xy, p.thirdView.zw, p.third, p.thirdSlope);
}

struct Seen {
    /// The place on the model and the facing of the leaves there.
    at: vec3f,
    normal: vec3f,
    tone: vec3f,
    /// Cover of leaves and of wood, how open the place is and which of them is in front.
    leaf: f32,
    wood: f32,
    open: f32,
    first: f32,
}

/// The place in a picture and in the atlas, the leaves with their cover, and the cover and depth of the wood.
struct Found { uv: vec2f, texel: vec2f, leaf: vec4f, wood: vec2f }

/// The first look finds the depth, and the place that counts is where the ray has that depth.
fn coverOf(form: u32, g: Glance, p: Picture) -> Found {
    let scale = vec2f(forms.atlas.z * forms.atlas.y, forms.atlas.w);
    let usable = 0.5 * forms.atlas.y - GUTTER;
    let layer = u32(forms.list[form].size.w);
    let first = (g.cell + clamp(g.uv, vec2f(-1), vec2f(1)) * usable) / scale;
    var deep = 0.0;
    // The depth of the leaves is that of the wood where only wood is. Without leaves the wood behind them counts.
    if (p.detail.z < 0.4) { deep = textureSampleLevel(woodPictures, pictures, first, layer, p.detail.x).g; }
    else { deep = textureSampleLevel(shapePictures, pictures, first, layer, p.detail.x).b; }
    let uv = g.uv + g.slope * (deep * 2.0 - 1.0);
    let inside = step(max(abs(uv.x), abs(uv.y)), 1.0 + 0.5 * GUTTER / usable);
    let texel = (g.cell + clamp(uv, vec2f(-1.1), vec2f(1.1)) * usable) / scale;
    let leaf = textureSampleLevel(leafPictures, pictures, texel, layer, p.detail.x);
    let wood = textureSampleLevel(woodPictures, pictures, texel, layer, p.detail.x).rg;
    return Found(uv, texel, leaf * vec4f(2, 2, 2, inside * p.detail.z), wood * vec2f(inside, 1));
}

fn seen(form: u32, toward: vec2f, c: Found, level: f32) -> Seen {
    let shape = textureSampleLevel(shapePictures, pictures, c.texel, u32(forms.list[form].size.w), level);
    let f = frameOf(viewDirection(toward));
    let e = extentOf(form, f.dir);
    let front = shape.b > c.wood.g - 0.02;
    // The leaves decide where the surface lies if they are in front or if there is little wood.
    let first = select(select(0.0, 1.0, c.leaf.a > c.wood.r), 1.0, front && c.leaf.a > 0.25);
    let deep = mix(c.wood.g, shape.b, first) * 2.0 - 1.0;
    let at = vec3f(0, 0, 0.5 * forms.list[form].size.z) + f.right * (c.uv.x * e.x) - f.up * (c.uv.y * e.y) + f.dir * (deep * e.z);
    return Seen(at, direction(shape.rg * 2.0 - vec2f(1)), c.leaf.rgb, c.leaf.a, c.wood.r, shape.a, first);
}

/// The number of a view, more often a near one. This number has nothing to do with the share of the plant.
fn picked(p: Picture) -> i32 {
    let u = shareOf(p.clip.yx + vec2f(37, 11), p.plant.y ^ 0x5bd1e995u);
    return select(select(0, 1, u >= p.weights.x), 2, u >= p.weights.x + p.weights.y);
}

/// Several views of a large picture at once, each as much as it counts.
fn gathered(p: Picture, form: u32) -> Seen {
    let pick = picked(p);
    var sum = Seen(vec3f(0), vec3f(0), vec3f(0), 0.0, 0.0, 0.0, 0.0);
    var total = 0.0;
    for (var i = 0; i < 3; i++) {
        var weight = mix(select(0.0, 1.0, i == pick), p.weights[i], p.detail.y);
        if (weight < 0.02) { continue; }
        let g = glance(p, i);
        let s = seen(form, g.view, coverOf(form, g, p), p.detail.x);
        sum.leaf += s.leaf * weight;
        sum.wood += s.wood * weight;
        // What is empty has neither a place nor a colour.
        weight *= max(s.leaf, s.wood) + 0.001;
        sum.at += s.at * weight;
        sum.normal += s.normal * weight;
        sum.tone += s.tone * weight;
        sum.open += s.open * weight;
        sum.first += s.first * weight;
        total += weight;
    }
    return Seen(sum.at / total, sum.normal / total, sum.tone / total, sum.leaf, sum.wood, sum.open / total, sum.first / total);
}

fn coverBoth(leaf: f32, wood: f32) -> f32 { return 1.0 - (1.0 - leaf) * (1.0 - wood); }

fn depicted(p: Picture, soft: bool) -> Lit {
    if (elsewhere(p.clip.xy, p.plant.y, p.share)) { discard; }
    let s = standing(p.plant.x);
    var v: Seen;
    var alpha = 0.0;
    if (soft && p.detail.y > 0.0) {
        v = gathered(p, s.form);
        // Views that differ a little would leave a crown half open where only one of them has a gap.
        alpha = clamp(1.8 * coverBoth(v.leaf, v.wood) - 0.4, 0.0, 1.0);
        if (alpha < 0.04) { discard; }
    } else {
        // Most of a picture is empty, so look at the cover alone first.
        let g = glance(p, picked(p));
        let c = coverOf(s.form, g, p);
        let grain = threshold(c.uv, 0.007 * exp2(p.detail.x), p.plant.y);
        alpha = coverBoth(c.leaf.a, c.wood.r);
        if (alpha < select(mix(0.5, grain, 0.35 + 0.65 * smoothstep(0.0, 1.0, p.detail.x)), 0.04, soft)) { discard; }
        v = seen(s.form, g.view, c, p.detail.x);
    }
    let place = inWorld(s, v.at);
    let own = character(s.seed);
    let style = u32(forms.list[s.form].leaf.w);
    let leaf = min(mix((1.0 - v.wood) * v.leaf, v.leaf, v.first) / max(coverBoth(v.leaf, v.wood), 0.001), 1.0);
    // Lighter sprays are also the ones that turn first.
    let green = leafColor(style, linearColor(forms.list[s.form].leaf.xyz), own, vec2f(v.tone.g * 0.5, fract(v.tone.g * 7.0)), 1.0) * v.tone;
    let inside = inCrown(s.form, v.at);
    var open = vec3f(1, 1, 0);
    if (view.volume.z > 0.0) {
        open = openTo(s, inside, p.detail.z);
        open = mix(vec3f(1, 1, 0), open, smoothstep(1.25, 0.9, length(inside)));
    }
    open.y *= mix(1.0, 0.55 + 0.75 * v.open, leaf);
    let round = vec3f(v.at.xy, 0.0) + normalize(vec3f(turnedBack(s.turn, view.eye.xyz - s.at).xy, 0.001)) * 0.6;
    let normal = turned(s.turn, normalize(mix(normalize(round), v.normal, leaf) / s.stretch));
    var color = green;
    if (leaf < 0.98) { color = mix(woodColor(s.form, v.at, vec2f(0.04, 0.13)), green, leaf); }
    let surface = Surface(p.clip, place, normal, color, vec2f(0), vec4u(0), vec2f(0));
    cutout(surface);
    return Lit(surface, foliageLight(surface, leaf, open, forms.list[s.form].foot.w), select(1.0, alpha, soft));
}

@fragment fn shadePicture(p: Picture) -> @location(0) vec4f { return litColor(depicted(p, false).light); }
@fragment fn shadeSoftPicture(p: Picture) -> @location(0) vec4f {
    let l = depicted(p, true);
    return vec4f(litColor(l.light).rgb, l.alpha);
}
@fragment fn shadeSplitPicture(p: Picture) -> Split { return splitFoliage(depicted(p, false)); }
@fragment fn shadeSplitSoftPicture(p: Picture) -> Split { return splitFoliage(depicted(p, true)); }

// Closer pictures have the depth of every leaf, so that a wire, a roof or another crown can stand among them.
struct Deep { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
struct DeepSplit { @location(0) color: vec4f, @location(1) surface: vec4f, @builtin(frag_depth) depth: f32 }

fn depthOf(l: Lit) -> f32 {
    let clip = view.vp * vec4f(l.surface.p, 1);
    return clamp(clip.z / clip.w, 0.0, 1.0);
}
@fragment fn shadeDeepPicture(p: Picture) -> Deep {
    let l = depicted(p, false);
    return Deep(litColor(l.light), depthOf(l));
}
@fragment fn shadeDeepSoftPicture(p: Picture) -> Deep {
    let l = depicted(p, true);
    return Deep(vec4f(litColor(l.light).rgb, l.alpha), depthOf(l));
}
@fragment fn shadeDeepSplitPicture(p: Picture) -> DeepSplit {
    let l = depicted(p, false);
    let s = splitFoliage(l);
    return DeepSplit(s.color, s.surface, depthOf(l));
}
@fragment fn shadeDeepSplitSoftPicture(p: Picture) -> DeepSplit {
    let l = depicted(p, true);
    let s = splitFoliage(l);
    return DeepSplit(s.color, s.surface, depthOf(l));
}

/// A shadow only needs the cover, so it takes the nearest view as it is. That lies in the middle of the crown, and no leaf in front
/// of the middle is in its own shadow.
struct PictureShadow {
    @builtin(position) clip: vec4f,
    @location(0) uv: vec2f,
    /// The middle in the atlas, the layer and the level of detail.
    @location(1) @interpolate(flat) cell: vec4f,
    @location(2) @interpolate(flat) share: vec2f,
    @location(3) @interpolate(flat) seed: u32,
    @location(4) @interpolate(flat) full: f32,
}

@vertex fn shadowPicture(@builtin(vertex_index) vertex: u32, @location(5) index: u32, @location(6) share: vec2f) -> PictureShadow {
    let s = standing(index);
    let size = forms.list[s.form].size;
    // Rays of the sun run side by side, those of a lamp start at it.
    let w = vec3f(view.lightVP[0].w, view.lightVP[1].w, view.lightVP[2].w);
    let away = dot(w, s.at) + view.lightVP[3].w;
    let way = turnedBack(s.turn, select(-w * away, view.sun.xyz, dot(w, w) < 1e-9)) / s.stretch;
    let near = around(normalize(vec3f(way.xy, max(way.z, 0.0)) + vec3f(1e-5, 0, 0)));
    var toward = near.views.xy;
    if (near.weights.y > max(near.weights.x, near.weights.z)) { toward = near.views.zw; }
    else if (near.weights.z > near.weights.x) { toward = near.third; }
    let f = frameOf(viewDirection(toward));
    let e = extentOf(s.form, f.dir);
    let corner = outlineOf(s.form, f.dir, vertex);
    let place = vec3f(0, 0, 0.5 * size.z) + f.right * corner.x + f.up * corner.y;
    let level = clamp(log2(max((forms.atlas.y - 2.0 * GUTTER) * 0.12 / (2.0 * e.y * s.stretch.z), 1e-3)), 0.0, 3.0);
    let full = fullness(u32(forms.list[s.form].leaf.w), character(s.seed));
    return PictureShadow(view.lightVP * vec4f(inWorld(s, place), 1), corner / vec2f(e.x, -e.y), vec4f(cellOf(toward), size.w, level), share, s.seed, full);
}

@fragment fn pictureShadow(p: PictureShadow) {
    if (elsewhere(p.clip.xy, p.seed, p.share)) { discard; }
    let texel = (p.cell.xy + p.uv * (0.5 * forms.atlas.y - GUTTER)) / vec2f(forms.atlas.z * forms.atlas.y, forms.atlas.w);
    let leaf = textureSampleLevel(leafPictures, pictures, texel, u32(p.cell.z), p.cell.w).a * p.full;
    let wood = textureSampleLevel(woodPictures, pictures, texel, u32(p.cell.z), p.cell.w).r;
    if (coverBoth(leaf, wood) < threshold(p.uv, 0.03, p.seed)) { discard; }
}
