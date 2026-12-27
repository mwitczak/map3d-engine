//! Whole plants: which ones each view shows, at which level of detail, and the pipelines that draw them.

use super::{canopy::{self, Canopies, Cover, Patch}, streams::{Inputs, Reads, Streams}, world_group, HDR};
use crate::foliage::{unpack_foliage, Atlas, Foliage, Plant32, PlantFlags, Relief, SPRAYS};
use crate::geometry::{instances::{Foot, Models}, Bounds, Library};
use crate::tiles::{Casters, Frustum};
use crate::Result;
use glam::Vec3;
use std::{cell::{Cell, RefCell}, ops::Range, rc::Rc};
use wgpu::*;

use super::source::PLANTS as SHADER;

/// Records in the first buffer, and the most that fit into any.
const FIRST: u32 = 4096;
const MOST: u32 = 131_072;
/// Plants are culled together in squares of this many metres.
const CLUSTER: f32 = 32.;
/// Levels with models: three near ones and the one for afar. Pictures come after them.
const MODELS: usize = 4;

/// The records of all resident tiles in one buffer, so that every tile can share its draw calls with the others.
pub(super) struct Arena {
    buffer: Buffer,
    free: Vec<Range<u32>>,
    room: u32,
    used: u32,
    /// Counts the buffers so far. Bind groups must follow a new one.
    version: u32,
}

fn records(device: &Device, room: u32) -> Buffer {
    device.create_buffer(&BufferDescriptor {
        label: Some("plants"), size: u64::from(room) * size_of::<Plant32>() as u64, mapped_at_creation: false,
        usage: BufferUsages::STORAGE | BufferUsages::COPY_DST | BufferUsages::COPY_SRC,
    })
}

impl Arena {
    fn new(device: &Device) -> Self {
        Self { buffer: records(device, FIRST), free: std::iter::once(0..FIRST).collect(), room: FIRST, used: 0, version: 0 }
    }

    fn take(&mut self, device: &Device, queue: &Queue, count: u32) -> Result<Range<u32>> {
        if !self.free.iter().any(|r| r.len() >= count as usize) {
            let last = self.free.last().filter(|r| r.end == self.room).map_or(self.room, |r| r.start);
            let wanted = last + count;
            if wanted > MOST { return Err("too many plants".into()); }
            let room = wanted.next_power_of_two();
            let buffer = records(device, room);
            let mut encoder = device.create_command_encoder(&Default::default());
            encoder.copy_buffer_to_buffer(&self.buffer, 0, &buffer, 0, self.buffer.size());
            queue.submit(Some(encoder.finish()));
            self.buffer = buffer;
            self.version += 1;
            let added = self.room..room;
            self.room = room;
            self.put(added);
        }
        let i = self.free.iter().position(|r| r.len() >= count as usize).ok_or("too many plants")?;
        let start = self.free[i].start;
        self.free[i].start += count;
        if self.free[i].is_empty() { self.free.remove(i); }
        self.used += count;
        Ok(start..start + count)
    }

    /// Give a range back and join it with its neighbours.
    fn put(&mut self, range: Range<u32>) {
        let i = self.free.partition_point(|r| r.start < range.start);
        self.free.insert(i, range);
        if self.free.get(i + 1).is_some_and(|next| next.start == self.free[i].end) { self.free[i].end = self.free.remove(i + 1).end; }
        if i > 0 && self.free[i - 1].end == self.free[i].start { self.free[i - 1].end = self.free.remove(i).end; }
    }
}

/// What culling has to know about a plant.
#[derive(Clone, Copy)]
struct Stem { at: Vec3, high: f32, radius: f32, form: u16, flags: u16 }

impl Stem {
    fn bounds(&self) -> Bounds {
        let around = Vec3::new(self.radius, self.radius, 0.);
        Bounds { min: self.at - around, max: self.at + around + self.high * Vec3::Z }
    }
}

/// The plants that shape the canopy of a tile, from the tile and its neighbours. The low half of a seed chooses the pixels in which
/// a plant gives way. Under a canopy all plants and the canopy choose the same, so it is cleared before either of them reads it.
fn crowns(plants: &mut [Plant32], overhang: &mut [Plant32]) -> Vec<Plant32> {
    plants.iter_mut().chain(overhang).filter(|p| p.flags & PlantFlags::CANOPY != 0).map(|p| { p.seed &= 0xffff_0000; *p }).collect()
}

/// The plants of one tile, which leave the shared buffer with it.
pub(super) struct Grove {
    stems: Vec<Stem>,
    clusters: Vec<(Bounds, Range<u32>)>,
    place: Range<u32>,
    pub feet: Option<(Buffer, u32)>,
    pub bounds: Bounds,
    /// The canopy of the tile and its south-western corner.
    cover: Option<(Cover, [f32; 2])>,
    canopies: Rc<RefCell<Canopies>>,
    arena: Rc<RefCell<Arena>>,
    live_bytes: Rc<Cell<u64>>,
    bytes: u64,
}

impl Drop for Grove {
    fn drop(&mut self) {
        let mut arena = self.arena.borrow_mut();
        arena.used -= self.place.len() as u32;
        if !self.place.is_empty() { arena.put(self.place.clone()); }
        if let Some((cover, _)) = &self.cover { self.canopies.borrow_mut().remove(cover); }
        self.live_bytes.set(self.live_bytes.get() - self.bytes);
    }
}

/// Where a view comes from. Each has a camera of its own.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Side { Scene, Water, Ground, Far, Near, Spot }
const SIDES: usize = 6;

impl Side {
    pub fn casts(self) -> bool { matches!(self, Self::Far | Self::Near | Self::Spot) }
}

/// The parts of a form, each with its own shaders.
#[derive(Clone, Copy, PartialEq)]
enum Part { Wood, Spray, Picture, Canopy, DeepPicture }
const PARTS: [Part; 5] = [Part::Wood, Part::Spray, Part::Picture, Part::Canopy, Part::DeepPicture];
/// Shadows and mirrors do without the exact depth.
const COARSE: &[Part] = &[Part::Wood, Part::Spray, Part::Picture, Part::Canopy];
/// Up to the first distance pictures write the depth of each leaf, beyond the second one that of their quad. The GPU cannot
/// skip hidden pixels of the former, and a wood has thousands of them.
const DEEP: [f32; 2] = [140., 160.];

/// Buckets of pictures.
const PICTURES: usize = 3;

/// The pyramid that a picture hangs on, then the plain card of its shadow.
const CORNERS: [u16; 42] = [
    0, 1, 8, 1, 2, 8, 2, 3, 8, 3, 4, 8, 4, 5, 8, 5, 6, 8, 6, 7, 8, 7, 0, 8,
    0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7,
];

type Set = Vec<RenderPipeline>;

/// Save handles, including the original capacities of the two draw lists.
#[cfg(any(target_arch = "wasm32", test))]
pub(super) struct LivePlants {
    main: Set,
    mirrored: [Option<Set>; 2],
    shown: Buffer,
    visible: Buffer,
    stats: FoliageStats,
}

#[cfg(any(target_arch = "wasm32", test))]
impl LivePlants {
    pub fn added_bytes(&self, p: &Plants) -> u64 {
        [(&p.shown, &self.shown), (&p.visible, &self.visible)].into_iter()
            .filter(|(now, old)| now != old).map(|(now, _)| now.size()).sum()
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct FormStyle { size: [f32; 4], crown: [f32; 4], leaf: [f32; 4], foot: [f32; 4], trunk: [f32; 4], twig: [f32; 4] }

/// What a form needs on the CPU: wood and leaves of each level with a model, and whether it has pictures.
struct Shape { levels: [[Range<u32>; 2]; MODELS], pictures: bool }

/// A plant in a view: its number and the share of its pixels, 65,535 steps for each end.
type Shown = [u32; 2];

#[derive(Default)]
struct Bucket { shown: Vec<Shown>, first: u32 }

/// What a view shows. The first buckets hold the models, one for each form and level, then come all pictures: those behind the
/// place where canopies begin, those before it and those with the depth of each leaf.
#[derive(Default)]
struct Lists {
    buckets: Vec<Bucket>,
    /// Patches of canopies at each pitch and where they are in the upload. The second three have no single plants left.
    patches: [(Vec<Patch>, u32); 6],
}

impl Lists {
    fn is_empty(&self) -> bool { self.buckets.iter().all(|b| b.shown.is_empty()) && self.patches.iter().all(|p| p.0.is_empty()) }
}

/// Counters of the last frame.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct FoliageStats {
    /// Plants of all resident tiles.
    pub plants: u32,
    /// Plants that the main view shows at each level, the pictures last. Those between two levels count twice.
    pub levels: [u32; 5],
    /// Patches of closed canopies in the main view.
    pub patches: u32,
    /// Draw calls of the main view and of all others.
    pub draws: [u32; 2],
    /// Bytes of the records, of the textures and of the lists.
    pub bytes: [u64; 3],
}

pub(super) struct Plants {
    pub foliage: Foliage,
    names: Vec<String>,
    shapes: Vec<Shape>,
    table: Buffer,
    textures: [TextureView; 4],
    texture_bytes: u64,
    sampler: Sampler,
    shader: ShaderModule,
    pub arena: Rc<RefCell<Arena>>,
    canopies: Rc<RefCell<Canopies>>,
    main: Set,
    mirrored: [Option<Set>; 2],
    casters: Set,
    /// Shadows of patches without any single plants need no pixels of their own.
    solid: RenderPipeline,
    solid_group: Option<BindGroup>,
    groups: [Option<Vec<BindGroup>>; SIDES],
    /// The buffers of the arena and of the canopies that the groups point at.
    version: [u32; 2],
    lists: [Lists; SIDES],
    shown: Buffer,
    corners: Buffer,
    visible: Buffer,
    lattice: Buffer,
    upload: Vec<Shown>,
    canopy_upload: Vec<Patch>,
    /// Pictures of the main view with their distance and bucket.
    order: Vec<(u32, u32, Shown)>,
    pub stats: FoliageStats,
}

/// The bytes of the assets `A` to `D`.
pub(crate) type Assets<'a> = [&'a [u8]; 4];

/// Halve the pictures. Colours, normals and depths count as much as what covers them, so that empty places do not show.
fn halve(pixels: &[u8], [width, height]: [usize; 2], channels: usize, weight: impl Fn(usize) -> f32, plain: &[usize]) -> Vec<u8> {
    let mut out = Vec::with_capacity(pixels.len() / 4);
    for y in 0..height / 2 {
        for x in 0..width / 2 {
            let at = [0, 1, width, width + 1].map(|o| 2 * y * width + 2 * x + o);
            let weights = at.map(|i| weight(i) + 1e-3);
            let total: f32 = weights.iter().sum();
            for c in 0..channels {
                let value = |i: usize| f32::from(pixels[i * channels + c]);
                let mean = if plain.contains(&c) { at.iter().map(|i| value(*i)).sum::<f32>() / 4. }
                    else { at.iter().zip(weights).map(|(i, w)| value(*i) * w).sum::<f32>() / total };
                out.push((mean + 0.5) as u8);
            }
        }
    }
    out
}

/// All levels of the four assets. The first one is as it arrived.
fn levels(assets: Assets, atlas: &Atlas) -> [Vec<Vec<u8>>; 4] {
    let mut all = assets.map(|bytes| vec![bytes.to_vec()]);
    let count = [4, 4, 4, atlas.assets[3].width.ilog2() + 1];
    for level in 1..count[3] {
        let mut next: [Vec<u8>; 4] = Default::default();
        for (i, asset) in atlas.assets.iter().enumerate() {
            if level >= count[i] { continue; }
            let size = [asset.width, asset.height].map(|v| (v >> (level - 1)) as usize);
            let channels = Atlas::depth(&asset.role);
            let layer = size[0] * size[1];
            for l in 0..asset.layers as usize {
                let last = |k: usize| &all[k][level as usize - 1][..];
                let part = &last(i)[l * layer * channels..][..layer * channels];
                next[i].extend(match i {
                    // The cover of the leaves is in the first asset, that of the wood in the third one.
                    0 | 1 => halve(part, size, channels, |p| f32::from(last(0)[(l * layer + p) * 4 + 3]) / 255., if i == 0 { &[3] } else { &[] }),
                    2 => halve(part, size, channels, |p| f32::from(part[p * 2]) / 255., &[0]),
                    _ => halve(part, size, channels, |p| f32::from(part[p * 4]) / 255., &[0, 1]),
                });
            }
        }
        for (all, next) in all.iter_mut().zip(next) { if !next.is_empty() { all.push(next); } }
    }
    all
}

fn texture(device: &Device, queue: &Queue, asset: &crate::foliage::Asset, levels: &[Vec<u8>]) -> TextureView {
    let channels = Atlas::depth(&asset.role) as u32;
    let texture = device.create_texture(&TextureDescriptor {
        label: Some("foliage"), size: Extent3d { width: asset.width, height: asset.height, depth_or_array_layers: asset.layers },
        mip_level_count: levels.len() as u32, sample_count: 1, dimension: TextureDimension::D2,
        format: match asset.role.as_str() { "A" => TextureFormat::Rgba8UnormSrgb, "C" => TextureFormat::Rg8Unorm, _ => TextureFormat::Rgba8Unorm },
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST, view_formats: &[],
    });
    for (level, bytes) in levels.iter().enumerate() {
        let (width, height) = (asset.width >> level, asset.height >> level);
        queue.write_texture(TexelCopyTextureInfo { texture: &texture, mip_level: level as u32, origin: Origin3d::ZERO, aspect: TextureAspect::All },
            bytes, TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(width * channels), rows_per_image: Some(height) },
            Extent3d { width, height, depth_or_array_layers: asset.layers });
    }
    texture.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2Array), ..Default::default() })
}

/// Shadows of whole patches.
fn solid(device: &Device, shader: &ShaderModule) -> RenderPipeline {
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some("canopy shadow"), layout: None,
        vertex: VertexState {
            module: shader, entry_point: Some("solidCanopy"), compilation_options: Default::default(),
            buffers: &[VertexBufferLayout { array_stride: size_of::<Patch>() as u64, step_mode: VertexStepMode::Instance, attributes: PATCH_LAYOUT }],
        },
        fragment: None, primitive: Default::default(),
        depth_stencil: Some(DepthStencilState {
            format: TextureFormat::Depth32Float, depth_write_enabled: true, depth_compare: CompareFunction::Less, stencil: Default::default(),
            bias: DepthBiasState { constant: 2, slope_scale: 1.5, clamp: 0. },
        }),
        multisample: Default::default(), multiview: None, cache: None,
    })
}
const PATCH_LAYOUT: &[VertexAttribute] = &vertex_attr_array![5 => Float32x2, 6 => Uint32, 7 => Float32];

fn pipeline(device: &Device, shader: &ShaderModule, part: Part, samples: u32, indirect: bool, casts: bool, hollow: bool) -> RenderPipeline {
    let vertex = match (part, casts) {
        (Part::Wood, false) => "vsWood", (Part::Spray, false) => "vsSpray", (Part::Picture | Part::DeepPicture, false) => "vsPicture",
        (Part::Canopy, false) => "vsCanopy", (Part::Canopy, true) => "shadowCanopy",
        (Part::Wood, true) => "shadowWood", (Part::Spray, true) => "shadowSpray", (Part::Picture | Part::DeepPicture, true) => "shadowPicture",
    };
    let soft = samples > 1 && !casts && !matches!(part, Part::Wood | Part::Canopy);
    let fragment = match (part, casts, indirect, soft) {
        (Part::Wood, true, ..) => "woodShadow", (Part::Spray, true, ..) => "sprayShadow", (Part::Picture | Part::DeepPicture, true, ..) => "pictureShadow",
        (Part::Canopy, true, ..) => "canopyShadow", (Part::Canopy, _, false, _) => "shadeCanopy", (Part::Canopy, _, true, _) => "shadeSplitCanopy",
        (Part::Wood, _, false, _) => "shadeWood", (Part::Wood, _, true, _) => "shadeSplitWood",
        (Part::Spray, _, false, false) => "shadeSpray", (Part::Spray, _, false, true) => "shadeSoftSpray",
        (Part::Spray, _, true, false) => "shadeSplitSpray", (Part::Spray, _, true, true) => "shadeSplitSoftSpray",
        (Part::Picture, _, false, false) => "shadePicture", (Part::Picture, _, false, true) => "shadeSoftPicture",
        (Part::Picture, _, true, false) => "shadeSplitPicture", (Part::Picture, _, true, true) => "shadeSplitSoftPicture",
        (Part::DeepPicture, _, false, false) => "shadeDeepPicture", (Part::DeepPicture, _, false, true) => "shadeDeepSoftPicture",
        (Part::DeepPicture, _, true, false) => "shadeDeepSplitPicture", (Part::DeepPicture, _, true, true) => "shadeDeepSplitSoftPicture",
    };
    let flat = matches!(part, Part::Picture | Part::DeepPicture);
    // Keep opaque alpha on the samples selected by alpha-to-coverage.
    let target = |format| Some(ColorTargetState { format, blend: None,
        write_mask: if soft && format == HDR { ColorWrites::COLOR } else { ColorWrites::ALL } });
    let targets = [target(HDR), target(crate::indirect::SURFACE)];
    let shown = VertexBufferLayout {
        array_stride: size_of::<Shown>() as u64, step_mode: VertexStepMode::Instance,
        attributes: &const { vertex_attr_array![5 => Uint32, 6 => Unorm16x2] },
    };
    let patch = VertexBufferLayout {
        array_stride: size_of::<Patch>() as u64, step_mode: VertexStepMode::Instance,
        attributes: PATCH_LAYOUT,
    };
    let [place, style] = super::streams::model_layouts();
    let near = [place, style, shown.clone()];
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(fragment), layout: None,
        vertex: VertexState {
            module: shader, entry_point: Some(vertex), compilation_options: Default::default(),
            buffers: if part == Part::Canopy { std::slice::from_ref(&patch) } else if flat { std::slice::from_ref(&shown) } else { &near },
        },
        fragment: Some(FragmentState {
            module: shader, entry_point: Some(fragment), compilation_options: Default::default(),
            targets: if casts { &[] } else { &targets[..1 + usize::from(indirect)] },
        }),
        primitive: PrimitiveState {
            topology: PrimitiveTopology::TriangleList,
            // A mirrored view turns every triangle over, as for other models.
            cull_mode: (hollow && part == Part::Wood).then_some(Face::Front), ..Default::default()
        },
        depth_stencil: Some(DepthStencilState {
            format: TextureFormat::Depth32Float, depth_write_enabled: true, depth_compare: CompareFunction::Less, stencil: Default::default(),
            bias: if casts && !flat { DepthBiasState { constant: 2, slope_scale: 1.5, clamp: 0. } } else { Default::default() },
        }),
        multisample: MultisampleState { count: if casts { 1 } else { samples }, alpha_to_coverage_enabled: soft, ..Default::default() },
        multiview: None, cache: None,
    })
}

pub(super) fn smoothstep(from: f32, to: f32, v: f32) -> f32 {
    let t = ((v - from) / (to - from)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

/// How one eye sees plants: from where, how large, and below which size in pixels pictures are enough.
#[derive(Clone, Copy)]
struct Sight { eye: Vec3, focal: f32, enough: [f32; 2] }

/// The levels of a plant with the share of its pixels that each one gets. The second one is empty unless two of them meet.
fn detail(stem: &Stem, sight: &Sight, pictures: bool) -> [(usize, f32, f32); 2] {
    let way = stem.at + 0.5 * stem.high * Vec3::Z - sight.eye;
    let away = way.length().max(0.01);
    let pixels = sight.focal * stem.high.max(2. * stem.radius) / away;
    let (level, blend) = if away < 36. { (0, smoothstep(28., 36., away)) }
        else if away < 96. { (1, smoothstep(80., 96., away)) }
        else if pictures {
            let small = 1. - smoothstep(sight.enough[1], sight.enough[0], pixels);
            // Among others of its kind a tree needs less detail.
            let small = if stem.flags & PlantFlags::CANOPY != 0 { 1. } else { small };
            // There are no pictures from below.
            let below = (way.z / away).clamp(-1., 1.).asin().to_degrees();
            (2, smoothstep(235., 265., away).max(smoothstep(96., 116., away) * small) * (1. - smoothstep(6., 14., below)))
        } else { (2, smoothstep(110., 150., away)) };
    let next = if level < 2 { level + 1 } else if pictures { MODELS } else { MODELS - 1 };
    // Single shrubs that are only a dot would flicker, so they leave one pixel after another.
    let kept = if stem.flags & PlantFlags::SHRUB != 0 && stem.flags & PlantFlags::LANDMARK == 0 { smoothstep(0.75, 2., pixels) } else { 1. };
    [(level, blend.min(kept), kept), (next, 0., blend.min(kept))]
}

impl Plants {
    /// Check that a scene has everything that the manifest names, then create what draws it.
    pub fn new(device: &Device, queue: &Queue, foliage: Foliage, assets: Assets, library: &Library, models: &Models,
               samples: u32, indirect: bool) -> Result<Self> {
        for (role, bytes) in ["A", "B", "C", "D"].into_iter().zip(assets) { foliage.manifest.atlas.verify(role, bytes)?; }
        let mut styles: Vec<FormStyle> = Vec::with_capacity(crate::foliage::MAX_FORMS);
        let mut shapes = Vec::with_capacity(foliage.forms.len());
        for f in &foliage.forms {
            let bad = |what: &str| format!("form {}: {what}", f.key);
            let (color, style) = library.leaves(&f.leaves).ok_or_else(|| bad("expected leaves with a card style"))?;
            let part = |name: &String| models.parts(name).ok_or_else(|| bad(&format!("the scene lacks the model {name}")));
            let [near, middle, far] = &f.models;
            let last = f.far.as_ref().unwrap_or(far);
            shapes.push(Shape { levels: [part(near)?, part(middle)?, part(far)?, part(last)?], pictures: f.layer.is_some() });
            let with = |[a, b, c]: crate::Point, d: f32| [a, b, c, d];
            styles.push(FormStyle {
                size: with(f.size, f.layer.unwrap_or(0) as f32), crown: with(f.crown, f.wood.foot_height), leaf: with(color, style as f32),
                foot: with(f.wood.foot, f.transmission), trunk: with(f.wood.trunk, f.bend),
                twig: with(f.wood.twig, (f.sprays[0] + 16 * f.sprays[1]) as f32),
            });
        }
        styles.resize(crate::foliage::MAX_FORMS, bytemuck::Zeroable::zeroed());
        let atlas = &foliage.manifest.atlas;
        let [columns, rows] = atlas.grid();
        let head = [atlas.n as f32, atlas.pitch as f32, columns as f32, (rows * atlas.pitch) as f32];
        let table = device.create_buffer(&BufferDescriptor {
            label: Some("plant forms"), size: (size_of_val(&head) + size_of_val(&styles[..])) as u64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        queue.write_buffer(&table, 0, bytemuck::cast_slice(&head));
        queue.write_buffer(&table, 16, bytemuck::cast_slice(&styles));
        let pixels = levels(assets, atlas);
        let texture_bytes = pixels.iter().flatten().map(|l| l.len() as u64).sum();
        let textures = std::array::from_fn(|i| texture(device, queue, &atlas.assets[i], &pixels[i]));
        let sampler = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, mipmap_filter: FilterMode::Linear, ..Default::default()
        });
        let shader = device.create_shader_module(ShaderModuleDescriptor { label: Some("foliage"), source: ShaderSource::Wgsl(SHADER.into()) });
        let count = shapes.len() * MODELS + PICTURES;
        let corners = device.create_buffer(&BufferDescriptor {
            label: Some("plant pictures"), size: size_of_val(&CORNERS) as u64, mapped_at_creation: false, usage: BufferUsages::INDEX | BufferUsages::COPY_DST,
        });
        queue.write_buffer(&corners, 0, bytemuck::cast_slice(&CORNERS));
        let triangles = canopy::indices();
        let lattice = device.create_buffer(&BufferDescriptor {
            label: Some("canopy patch"), size: size_of_val(&triangles[..]) as u64, mapped_at_creation: false, usage: BufferUsages::INDEX | BufferUsages::COPY_DST,
        });
        queue.write_buffer(&lattice, 0, bytemuck::cast_slice(&triangles));
        Ok(Self {
            main: PARTS.iter().map(|p| pipeline(device, &shader, *p, samples, indirect, false, false)).collect(),
            casters: COARSE.iter().map(|p| pipeline(device, &shader, *p, 1, false, true, false)).collect(),
            solid: solid(device, &shader), solid_group: None, order: Vec::new(),
            mirrored: [None, None], groups: Default::default(), version: [0; 2],
            arena: Rc::new(RefCell::new(Arena::new(device))), canopies: Rc::new(RefCell::new(Canopies::new(device))),
            names: foliage.forms.iter().map(|f| f.models[1].clone()).collect(),
            lists: std::array::from_fn(|_| Lists { buckets: std::iter::repeat_with(Bucket::default).take(count).collect(), ..Default::default() }),
            shown: shown_buffer(device, 4096), visible: shown_buffer(device, 4096), corners, lattice, upload: Vec::new(), canopy_upload: Vec::new(), stats: FoliageStats::default(),
            foliage, shapes, table, textures, texture_bytes, sampler, shader,
        })
    }

    #[cfg(any(target_arch = "wasm32", test))]
    pub fn resample(&mut self, device: &Device, samples: u32, indirect: bool) -> Set {
        let next = PARTS.iter().map(|p| pipeline(device, &self.shader, *p, samples, indirect, false, false)).collect();
        self.unbind();
        std::mem::replace(&mut self.main, next)
    }

    #[cfg(any(target_arch = "wasm32", test))]
    pub fn suspend(&mut self, device: &Device, split: bool) -> LivePlants {
        LivePlants {
            main: self.resample(device, 1, split), mirrored: self.mirrored.clone(),
            shown: self.shown.clone(), visible: self.visible.clone(), stats: self.stats,
        }
    }

    #[cfg(any(target_arch = "wasm32", test))]
    pub fn restore(&mut self, live: LivePlants) {
        self.main = live.main;
        self.mirrored = live.mirrored;
        self.shown = live.shown;
        self.visible = live.visible;
        self.stats = live.stats;
        self.unbind();
    }

    /// Forget the bind groups, because something that they point at is new.
    pub fn unbind(&mut self) { (self.groups, self.solid_group) = Default::default(); }

    /// Upload the plants of a tile. They take effect with the tile that owns them.
    pub fn grow(&self, device: &Device, queue: &Queue, models: &Models, id: &str, bytes: &[u8], live_bytes: &Rc<Cell<u64>>,
                admit: impl FnOnce(u64) -> Result<()>) -> Result<Grove> {
        let mut tile = unpack_foliage(bytes, self.shapes.len())?;
        if tile.id != id { return Err("the plants belong to another tile".into()); }
        if tile.registry_hash != self.foliage.manifest.registry_hash { return Err("the plants were made for another foliage registry".into()); }
        let stem = |p: &Plant32| Stem {
            at: p.at.into(), high: f32::from(p.height_cm) * 0.01, radius: f32::from(p.major_cm.max(p.minor_cm)) * 0.005, form: p.form, flags: p.flags,
        };
        let cell = |p: &Plant32| [p.at[1], p.at[0]].map(|v| (v / CLUSTER).floor() as i32);
        let mut plants = tile.plants;
        let crowns = crowns(&mut plants, &mut tile.overhang);
        plants.sort_by_key(|p| (cell(p), p.form, p.id_index));
        let mut clusters: Vec<(Bounds, Range<u32>)> = Vec::new();
        let (mut last, mut all) = (None, Bounds::EMPTY);
        let mut feet: Vec<Foot> = Vec::new();
        for (i, p) in plants.iter().enumerate() {
            let bounds = stem(p).bounds();
            if last != Some(cell(p)) { clusters.push((Bounds::EMPTY, i as u32..i as u32)); }
            last = Some(cell(p));
            if let Some((around, range)) = clusters.last_mut() { around.include(bounds); range.end += 1; }
            all.include(bounds);
            let form = &self.foliage.forms[usize::from(p.form)];
            let scale = [f32::from(p.major_cm) * 0.01 / form.size[0], f32::from(p.minor_cm) * 0.01 / form.size[1], f32::from(p.height_cm) * 0.01 / form.size[2]];
            models.stand(&self.names[usize::from(p.form)], p.at, f32::from(p.yaw_turn) * (std::f32::consts::TAU / 65536.), scale, &mut feet);
        }
        // Without a free layer the tile keeps its single plants.
        let covers = !tile.canopy.is_empty() && self.canopies.borrow().has_room();
        let bytes = (size_of_val(&plants[..]) + size_of_val(&feet[..])) as u64 + if covers { canopy::BYTES } else { 0 };
        admit(bytes)?;
        let place = if plants.is_empty() { 0..0 } else { self.arena.borrow_mut().take(device, queue, plants.len() as u32)? };
        if !plants.is_empty() {
            queue.write_buffer(&self.arena.borrow().buffer, u64::from(place.start) * size_of::<Plant32>() as u64, bytemuck::cast_slice(&plants));
        }
        live_bytes.set(live_bytes.get() + bytes);
        let [west, south, ..] = tile.bounds;
        let cover = if !covers { None } else {
            let relief = Relief::new(west.into(), south.into(), &crowns, &self.foliage.forms);
            self.canopies.borrow_mut().add(device, queue, west, south, &tile.canopy, &relief).map(|c| (c, [west, south]))
        };
        Ok(Grove {
            cover, canopies: self.canopies.clone(),
            stems: plants.iter().map(stem).collect(), clusters, place, bounds: all,
            feet: (!feet.is_empty()).then(|| (super::roots::buffer(device, queue, &feet), feet.len() as u32)),
            arena: self.arena.clone(), live_bytes: live_bytes.clone(), bytes,
        })
    }

    /// Choose what each view shows and upload it. All views share the levels that the eye asks for, so shadows fit their plants.
    pub fn plan<'a>(&mut self, device: &Device, queue: &Queue, groves: impl Iterator<Item = &'a Grove>,
                    sides: &[(Side, &Frustum, &Casters)], eye: Vec3, focal: f32) {
        for lists in &mut self.lists {
            for bucket in &mut lists.buckets { bucket.shown.clear(); }
            for patches in &mut lists.patches { patches.0.clear(); }
        }
        let sight = Sight { eye, focal, enough: if self.foliage.manifest.atlas.n == 3 { [140., 100.] } else { [128., 96.] } };
        self.stats = FoliageStats::default();
        let models = self.shapes.len() * MODELS;
        let seen = |b: &Bounds, among: u32| sides.iter().enumerate()
            .filter(|(i, (_, clip, casters))| among & (1 << i) != 0 && clip.meets(b) && casters.include(b)).fold(0u32, |mask, (i, _)| mask | 1 << i);
        let group = |casts| sides.iter().enumerate().filter(|(_, s)| s.0.casts() == casts).fold(0u32, |mask, (i, _)| mask | 1 << i);
        // One height for all of them, or neighbours would disagree about the distance of what they share.
        let groves: Vec<_> = groves.collect();
        let covers: Vec<_> = groves.iter().filter_map(|g| g.cover.as_ref()).collect();
        let base = covers.iter().map(|c| c.0.base).sum::<f32>() / covers.len().max(1) as f32;
        for (cover, [west, south]) in covers {
            for (casts, range) in [(false, canopy::HANDOVER), (true, canopy::CASTOVER)] { cover.each(*west, *south, eye, base, range, |pitch, whole, around, patch| {
                let pitch = pitch + if whole { 3 } else { 0 };
                let mask = seen(around, group(casts));
                for (_, (side, ..)) in sides.iter().enumerate().filter(|(s, _)| mask & (1 << s) != 0) {
                    self.lists[*side as usize].patches[pitch].0.push(patch);
                    if *side == Side::Scene { self.stats.patches += 1; }
                }
            }); }
        }
        self.order.clear();
        let mut clusters = Vec::new();
        for grove in groves {
            self.stats.plants += grove.stems.len() as u32;
            for (around, range) in &grove.clusters {
                let mask = seen(around, !0);
                if mask != 0 { clusters.push((0., mask, grove, around, range)); }
            }
        }
        // Those in front come first, so that they hide what is behind them before the GPU works on it. For shadows that is towards the light.
        for casts in [false, true] {
            let group = group(casts);
            let Some((_, first, _)) = sides.iter().find(|s| s.0.casts() == casts) else { continue };
            for c in &mut clusters {
                let (near, middle) = (eye.clamp(c.3.min, c.3.max), 0.5 * (c.3.min + c.3.max));
                c.0 = if casts { first.depth(middle) } else { near.distance_squared(eye) };
            }
            clusters.sort_by(|a, b| a.0.total_cmp(&b.0));
            for (_, cluster, grove, _, range) in clusters.iter().filter(|c| c.1 & group != 0) {
                for i in range.start..range.end {
                    let stem = &grove.stems[i as usize];
                    let gone = if grove.cover.is_some() && stem.flags & PlantFlags::CANOPY != 0 { canopy::handed_over(stem.at, eye, base, if casts { canopy::CASTOVER } else { canopy::HANDOVER }) } else { 0. };
                    if gone >= 1. { continue; }
                    let mask = seen(&stem.bounds(), cluster & group);
                    if mask == 0 { continue; }
                    let form = usize::from(stem.form);
                    let away = stem.at.distance(eye);
                    // Nothing stands among the branches inside a wood.
                    let whole = if stem.flags & PlantFlags::CANOPY != 0 { 0. } else { 1. - smoothstep(DEEP[0], DEEP[1], away) };
                    for (level, from, to) in detail(stem, &sight, self.shapes[form].pictures) {
                        let steps = |v: f32| (v * 65535.).round() as u32;
                        let from = from.max(gone);
                        if steps(from) >= steps(to) { continue; }
                        for (_, (side, ..)) in sides.iter().enumerate().filter(|(s, _)| mask & (1 << s) != 0) {
                            let main = *side == Side::Scene;
                            // Shadows and mirrors are coarse, so the second level is enough for them.
                            let level = if main { level } else if side.casts() && level == 2 && self.shapes[form].pictures { MODELS } else { level.max(1) };
                            if main { self.stats.levels[level] += 1; }
                            let mut show = |bucket: usize, from: f32, to: f32| {
                                let [from, to] = [steps(from), steps(to)];
                                if from >= to { return; }
                                let shown = [grove.place.start + i, from | (to << 16)];
                                if main && bucket >= models { self.order.push((away.to_bits(), bucket as u32, shown)); }
                                else { self.lists[*side as usize].buckets[bucket].shown.push(shown); }
                            };
                            if level < MODELS { show(form * MODELS + level, from, to); continue; }
                            let middle = if main { from + (to - from) * whole } else { from };
                            show(models + 2, from, middle);
                            show(models + usize::from(away < canopy::HANDOVER[0]), middle, to);
                        }
                    }
                }
            }
        }
        // Pictures overlap the most, so each of them has a place of its own from front to back.
        self.order.sort_unstable();
        for (_, bucket, shown) in &self.order { self.lists[Side::Scene as usize].buckets[*bucket as usize].shown.push(*shown); }
        self.upload.clear();
        for bucket in self.lists.iter_mut().flat_map(|l| &mut l.buckets) {
            bucket.first = self.upload.len() as u32;
            self.upload.extend_from_slice(&bucket.shown);
        }
        let bytes = size_of_val(&self.upload[..]) as u64;
        if bytes > self.shown.size() { self.shown = shown_buffer(device, bytes.next_power_of_two()); }
        if bytes > 0 { queue.write_buffer(&self.shown, 0, bytemuck::cast_slice(&self.upload)); }
        self.canopy_upload.clear();
        for patches in self.lists.iter_mut().flat_map(|l| &mut l.patches) {
            patches.1 = self.canopy_upload.len() as u32;
            self.canopy_upload.extend_from_slice(&patches.0);
        }
        let bytes = size_of_val(&self.canopy_upload[..]) as u64;
        if bytes > self.visible.size() { self.visible = shown_buffer(device, bytes.next_power_of_two()); }
        if bytes > 0 { queue.write_buffer(&self.visible, 0, bytemuck::cast_slice(&self.canopy_upload)); }
        for (side, ..) in sides {
            let mut draws = self.lists[*side as usize].patches.iter().filter(|p| !p.0.is_empty()).count() as u32;
            for (i, _) in self.lists[*side as usize].buckets.iter().enumerate().filter(|(_, b)| !b.shown.is_empty()) {
                draws += if i >= models { 1 } else { self.shapes[i / MODELS].levels[i % MODELS].iter().filter(|r| !r.is_empty()).count() as u32 };
            }
            self.stats.draws[usize::from(*side != Side::Scene)] += draws;
        }
        self.stats.bytes = [self.arena.borrow().buffer.size(), self.texture_bytes + self.canopies.borrow().bytes(), self.shown.size() + self.visible.size()];
    }

    /// Build the pipelines and bind groups that a view still lacks.
    pub fn bind(&mut self, device: &Device, side: Side, inputs: Inputs) {
        if self.lists[side as usize].is_empty() { return; }
        let arena = self.arena.borrow();
        let canopies = self.canopies.borrow();
        let version = [arena.version, canopies.version];
        if version != self.version {
            (self.groups, self.solid_group) = Default::default();
            self.version = version;
        }
        if let Side::Water | Side::Ground = side {
            let hollow = side == Side::Ground;
            let shader = &self.shader;
            self.mirrored[usize::from(hollow)].get_or_insert_with(|| COARSE.iter().map(|p| pipeline(device, shader, *p, 1, false, false, hollow)).collect());
        }
        if self.groups[side as usize].is_some() { return; }
        if side.casts() && self.solid_group.is_none() && side == Side::Far {
            self.solid_group = Some(device.create_bind_group(&BindGroupDescriptor {
                label: Some("canopy shadows"), layout: &self.solid.get_bind_group_layout(0), entries: &[
                    BindGroupEntry { binding: 0, resource: inputs.camera.as_entire_binding() },
                    BindGroupEntry { binding: 66, resource: canopies.nodes.as_entire_binding() },
                ],
            }));
        }
        let Some(set) = self.set(side) else { return };
        let entry = |binding, view| BindGroupEntry { binding, resource: BindingResource::TextureView(view) };
        let [a, b, c, d] = &self.textures;
        let groups = set.iter().zip(PARTS).map(|(pipeline, part)| {
            let mut own = Vec::new();
            if part == Part::Canopy {
                own.push(BindGroupEntry { binding: 66, resource: canopies.nodes.as_entire_binding() });
                own.push(entry(64, &canopies.shape));
                if !side.casts() { own.push(entry(65, &canopies.kind)); }
            } else {
                own.push(BindGroupEntry { binding: 31, resource: arena.buffer.as_entire_binding() });
            }
            if !(side.casts() && part == Part::Canopy) { own.push(BindGroupEntry { binding: 30, resource: self.table.as_entire_binding() }); }
            if !(side.casts() && matches!(part, Part::Wood | Part::Canopy)) { own.push(BindGroupEntry { binding: 5, resource: inputs.cards.as_entire_binding() }); }
            if part != Part::Wood { own.push(BindGroupEntry { binding: 60, resource: BindingResource::Sampler(&self.sampler) }); }
            match part {
                Part::Wood | Part::Canopy => {}
                Part::Spray => own.push(entry(29, d)),
                Part::Picture | Part::DeepPicture => {
                    own.extend([entry(61, a), entry(63, c)]);
                    // Shadows only need the cover.
                    if !side.casts() { own.push(entry(62, b)); }
                }
            }
            match inputs.shadows {
                Some(maps) => world_group(device, pipeline, inputs.camera, maps, inputs.mirrors, inputs.grids, inputs.lights, inputs.light_cells,
                    inputs.probes, inputs.detail, inputs.optics, &own, Reads::Light),
                None => {
                    own.push(BindGroupEntry { binding: 0, resource: inputs.camera.as_entire_binding() });
                    device.create_bind_group(&BindGroupDescriptor { label: Some("plant shadows"), layout: &pipeline.get_bind_group_layout(0), entries: &own })
                }
            }
        }).collect();
        drop((arena, canopies));
        self.groups[side as usize] = Some(groups);
    }

    fn set(&self, side: Side) -> Option<&Set> {
        match side {
            Side::Scene => Some(&self.main),
            Side::Water => self.mirrored[0].as_ref(),
            Side::Ground => self.mirrored[1].as_ref(),
            _ => Some(&self.casters),
        }
    }

    pub fn draw(&self, pass: &mut RenderPass, side: Side, shared: &Streams) {
        let (Some(set), Some(groups)) = (self.set(side), &self.groups[side as usize]) else { return };
        let buckets = &self.lists[side as usize].buckets;
        let range = |b: &Bucket| b.first..b.first + b.shown.len() as u32;
        let (models, pictures) = buckets.split_at(buckets.len() - PICTURES);
        let mut bound = false;
        for part in 0..2 {
            let mut active = false;
            for (i, bucket) in models.iter().enumerate().filter(|(_, b)| !b.shown.is_empty()) {
                let vertices = self.shapes[i / MODELS].levels[i % MODELS][part].clone();
                if vertices.is_empty() { continue; }
                if !bound {
                    shared.bind(pass, false);
                    pass.set_vertex_buffer(2, self.shown.slice(..));
                    bound = true;
                }
                if !active {
                    pass.set_pipeline(&set[part]);
                    pass.set_bind_group(0, &groups[part], &[]);
                    active = true;
                }
                pass.draw(vertices, range(bucket));
            }
        }
        // Those with the depth of each leaf are closer, and what stands behind a canopy need not be drawn.
        let picture = |pass: &mut RenderPass, part: Part, bucket: &Bucket| {
            if bucket.shown.is_empty() { return; }
            pass.set_pipeline(&set[part as usize]);
            pass.set_bind_group(0, &groups[part as usize], &[]);
            pass.set_vertex_buffer(0, self.shown.slice(..));
            pass.set_index_buffer(self.corners.slice(..), IndexFormat::Uint16);
            pass.draw_indexed(if side.casts() { 24..42 } else { 0..24 }, 0, range(bucket));
        };
        picture(pass, Part::DeepPicture, &pictures[2]);
        picture(pass, Part::Picture, &pictures[1]);
        let patches = &self.lists[side as usize].patches;
        if patches.iter().any(|p| !p.0.is_empty()) {
            pass.set_pipeline(&set[Part::Canopy as usize]);
            pass.set_bind_group(0, &groups[Part::Canopy as usize], &[]);
            pass.set_vertex_buffer(0, self.visible.slice(..));
            pass.set_index_buffer(self.lattice.slice(..), IndexFormat::Uint16);
            for (i, (shown, first)) in patches.iter().enumerate().filter(|(_, p)| !p.0.is_empty()) {
                if let (3.., Side::Far, Some(group)) = (i, side, &self.solid_group) {
                    pass.set_pipeline(&self.solid);
                    pass.set_bind_group(0, group, &[]);
                }
                pass.draw_indexed(canopy::indices_of(i % 3), 0, *first..*first + shown.len() as u32);
            }
        }
        picture(pass, Part::Picture, &pictures[0]);
    }
}

fn shown_buffer(device: &Device, bytes: u64) -> Buffer {
    device.create_buffer(&BufferDescriptor {
        label: Some("visible plants"), size: bytes, mapped_at_creation: false, usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
    })
}

const _: () = assert!(SPRAYS <= 15);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shader_is_valid_and_its_table_has_the_size_of_the_upload() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        let module = naga::front::wgsl::parse_str(SHADER).unwrap_or_else(|e| panic!("{}", e.emit_to_string(SHADER)));
        if let Err(e) = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module) { panic!("{}", e.emit_to_string(SHADER)); }
        let span = |wanted: &str| module.types.iter().find_map(|(_, ty)| match &ty.inner {
            naga::TypeInner::Struct { span, .. } if ty.name.as_deref() == Some(wanted) => Some(*span as usize),
            _ => None,
        });
        assert_eq!(span("Form"), Some(size_of::<FormStyle>()));
        assert_eq!(span("Forms"), Some(16 + crate::foliage::MAX_FORMS * size_of::<FormStyle>()));
        assert_eq!(span("Plant"), Some(size_of::<Plant32>()));
    }

    #[test]
    fn a_canopy_reads_the_same_seeds_as_the_plants_that_it_replaces() {
        let plant = |id_index: u32, flags| Plant32 {
            id_index, form: 0, flags, at: [id_index as f32, 0., 0.], height_cm: 2000, major_cm: 800, minor_cm: 800, yaw_turn: 0, seed: 0x1234_5678 + id_index * 0x0101_0101,
        };
        let mut plants = [plant(0, PlantFlags::CANOPY), plant(1, 0), plant(2, PlantFlags::CANOPY)];
        let mut overhang = [plant(3, PlantFlags::CANOPY)];
        let crowns = crowns(&mut plants, &mut overhang);
        let seeds: Vec<_> = crowns.iter().map(|p| (p.id_index, p.seed)).collect();
        assert_eq!(seeds, [(0, 0x1234_0000), (2, 0x1436_0000), (3, 0x1537_0000)]);
        for p in plants.iter().filter(|p| p.flags & PlantFlags::CANOPY != 0).chain(&overhang) { assert!(seeds.contains(&(p.id_index, p.seed))); }
        assert_eq!(plants[1].seed, 0x1335_5779, "a plant outside the canopy keeps its own pixels");
    }

    fn stem(away: f32, high: f32, flags: u16) -> Stem { Stem { at: Vec3::new(away, 0., -0.5 * high), high, radius: 0.3 * high, form: 0, flags } }

    fn sight() -> Sight { Sight { eye: Vec3::ZERO, focal: 935., enough: [140., 100.] } }

    #[test]
    fn at_every_distance_the_shares_of_a_plant_cover_each_pixel_once() {
        for pictures in [true, false] {
            let mut before: Option<[f32; 5]> = None;
            for step in 1..6000 {
                let away = step as f32 * 0.1;
                let levels = detail(&stem(away, 14., 0), &sight(), pictures);
                let mut shares = [0.; 5];
                for (level, from, to) in levels { shares[level] += (to - from).max(0.); }
                assert!((shares.iter().sum::<f32>() - 1.).abs() < 1e-5, "{away}");
                // The parts of two levels meet at one number.
                assert_eq!(levels[0].1, levels[1].2);
                if let Some(before) = before {
                    for (a, b) in before.iter().zip(shares) { assert!((a - b).abs() < 0.05, "{away}: a level appears at once"); }
                }
                before = Some(shares);
            }
            assert_eq!(before.unwrap()[if pictures { 4 } else { 3 }], 1.);
        }
    }

    #[test]
    fn pictures_wait_until_a_plant_is_small_or_far_and_never_show_from_below() {
        let picture = |stem: Stem, sight: Sight| detail(&stem, &sight, true).iter().filter(|l| l.0 == MODELS).map(|l| l.2 - l.1).sum::<f32>();
        assert_eq!(picture(stem(95., 6., 0), sight()), 0.);
        assert_eq!(picture(stem(130., 6., 0), sight()), 1., "small plants change early");
        assert_eq!(picture(stem(130., 25., 0), sight()), 0., "large ones keep their model");
        assert_eq!(picture(stem(270., 25., 0), sight()), 1.);
        let mut high = stem(120., 6., 0);
        high.at.z = 60.;
        assert_eq!(picture(high, sight()), 0., "a plant high above the eye");
        high.at.z = -60.;
        assert_eq!(picture(high, sight()), 1.);
    }

    #[test]
    fn only_shrubs_without_a_mark_leave_when_they_are_dots() {
        let kept = |flags| detail(&stem(900., 0.8, flags), &sight(), false).iter().map(|l| (l.2 - l.1).max(0.)).sum::<f32>();
        assert!(kept(PlantFlags::SHRUB) < 0.1);
        assert_eq!([kept(0), kept(PlantFlags::SHRUB | PlantFlags::LANDMARK)], [1., 1.]);
    }

    #[test]
    fn smaller_pictures_keep_their_cover_and_the_colour_of_what_covers_them() {
        let pixels = [200, 100, 50, 255, 0, 0, 0, 0, 200, 100, 50, 255, 0, 0, 0, 0];
        let half = halve(&pixels, [2, 2], 4, |i| f32::from(pixels[i * 4 + 3]) / 255., &[3]);
        assert_eq!(half[3], 128);
        assert!(half[0] > 198 && half[1] > 98, "{half:?}");
    }
}
