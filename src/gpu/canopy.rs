//! The closed canopies of all resident tiles: textures with a layer for each, a buffer with their nodes, and which patches of
//! them a view shows.
use crate::foliage::{Relief, CANOPY_NODES, CANOPY_SIDE, CANOPY_STEP, RELIEF_LEVELS};
use crate::geometry::Bounds;
use glam::Vec3;
use wgpu::*;

/// Metres across a patch and patches along a tile.
const PATCH: usize = 64;
const PATCHES: usize = CANOPY_SIDE / PATCH;
/// Places along a side of a patch, with both ends.
const SIDE: usize = PATCH / CANOPY_STEP + 1;
/// The canopy takes over from single plants between these distances. The shader has them too.
pub(super) const HANDOVER: [f32; 2] = [270., 330.];
/// The same for shadows.
pub(super) const CASTOVER: [f32; 2] = [140., 190.];
/// Trees hand over together in squares of this many metres.
pub(super) const CELL: f32 = 16.;
/// From here on every second node is enough, then every fourth. The shader has them too.
const PITCH: [f32; 2] = [550., 950.];
/// Tiles with a canopy at the same time, about 17 MiB. More of them keep their single plants.
const MOST: u32 = 32;
const NODE_BYTES: u64 = (CANOPY_NODES * CANOPY_NODES * 4) as u64;

/// A patch in a view: its south-western corner, the layer of its tile with the patch in bits 8 to 11 and the pitch from bit 12 on,
/// and the height from which distances count.
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct Patch { corner: [f32; 2], what: u32, base: f32 }

/// The canopy of one tile.
pub(super) struct Cover {
    pub layer: u32,
    /// Those with anything in them.
    patches: Vec<(u32, Bounds)>,
    /// Mean height of its ground.
    pub base: f32,
}

pub(super) struct Canopies {
    pub shape: TextureView,
    pub kind: TextureView,
    pub nodes: Buffer,
    textures: [Texture; 2],
    free: Vec<u32>,
    room: u32,
    /// Counts the stores so far. Bind groups must follow a new one.
    pub version: u32,
}

fn textures(device: &Device, layers: u32) -> [Texture; 2] {
    [TextureFormat::Rgba8Unorm, TextureFormat::Rg8Uint].map(|format| device.create_texture(&TextureDescriptor {
        label: Some("canopies"), size: Extent3d { width: CANOPY_SIDE as u32, height: CANOPY_SIDE as u32, depth_or_array_layers: layers },
        mip_level_count: RELIEF_LEVELS, sample_count: 1, dimension: TextureDimension::D2, format,
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST | TextureUsages::COPY_SRC, view_formats: &[],
    }))
}

fn node_buffer(device: &Device, layers: u32) -> Buffer {
    device.create_buffer(&BufferDescriptor {
        label: Some("canopy nodes"), size: u64::from(layers) * NODE_BYTES, mapped_at_creation: false,
        usage: BufferUsages::STORAGE | BufferUsages::COPY_DST | BufferUsages::COPY_SRC,
    })
}

fn view(texture: &Texture) -> TextureView { texture.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2Array), ..Default::default() }) }

/// GPU bytes of one canopy.
pub(super) const BYTES: u64 = {
    let (mut texels, mut level) = (0, 0);
    while level < RELIEF_LEVELS { texels += ((CANOPY_SIDE >> level) * (CANOPY_SIDE >> level)) as u64; level += 1; }
    texels * 6 + NODE_BYTES
};

impl Canopies {
    pub fn new(device: &Device) -> Self {
        let textures = textures(device, 1);
        Self { shape: view(&textures[0]), kind: view(&textures[1]), nodes: node_buffer(device, 1), textures, free: vec![0], room: 1, version: 0 }
    }

    pub fn bytes(&self) -> u64 { u64::from(self.room) * BYTES }

    fn grow(&mut self, device: &Device, queue: &Queue) {
        let room = (self.room * 2).clamp(4, MOST);
        let (next, nodes) = (textures(device, room), node_buffer(device, room));
        let mut encoder = device.create_command_encoder(&Default::default());
        for (from, to) in self.textures.iter().zip(&next) {
            for level in 0..RELIEF_LEVELS {
                let whole = |texture| TexelCopyTextureInfo { texture, mip_level: level, origin: Origin3d::ZERO, aspect: TextureAspect::All };
                let side = CANOPY_SIDE as u32 >> level;
                encoder.copy_texture_to_texture(whole(from), whole(to), Extent3d { width: side, height: side, depth_or_array_layers: self.room });
            }
        }
        encoder.copy_buffer_to_buffer(&self.nodes, 0, &nodes, 0, self.nodes.size());
        queue.submit(Some(encoder.finish()));
        self.free.extend((self.room..room).rev());
        (self.shape, self.kind, self.nodes, self.textures, self.room) = (view(&next[0]), view(&next[1]), nodes, next, room);
        self.version += 1;
    }

    /// Whether another canopy fits.
    pub fn has_room(&self) -> bool { !self.free.is_empty() || self.room < MOST }

    /// Upload a canopy, or return nothing if there is no room for more.
    pub fn add(&mut self, device: &Device, queue: &Queue, west: f32, south: f32, nodes: &[u8], relief: &Relief) -> Option<Cover> {
        if !self.has_room() { return None; }
        if self.free.is_empty() { self.grow(device, queue); }
        let layer = self.free.pop()?;
        for (texture, levels, bytes) in [(&self.textures[0], &relief.shape, 4), (&self.textures[1], &relief.kind, 2)] {
            for (level, texels) in levels.iter().enumerate() {
                let side = CANOPY_SIDE as u32 >> level;
                queue.write_texture(TexelCopyTextureInfo { texture, mip_level: level as u32, origin: Origin3d { x: 0, y: 0, z: layer }, aspect: TextureAspect::All },
                    texels, TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(side * bytes), rows_per_image: Some(side) },
                    Extent3d { width: side, height: side, depth_or_array_layers: 1 });
            }
        }
        queue.write_buffer(&self.nodes, u64::from(layer) * NODE_BYTES, nodes);
        let (patches, base) = patches(west, south, nodes);
        Some(Cover { layer, patches, base })
    }

    pub fn remove(&mut self, cover: &Cover) { self.free.push(cover.layer); }
}

/// The patches of a canopy that hold anything, and the mean height of the ground.
fn patches(west: f32, south: f32, nodes: &[u8]) -> (Vec<(u32, Bounds)>, f32) {
    let node = |i: usize, j: usize| {
        let b = &nodes[(j * CANOPY_NODES + i) * 4..][..4];
        (f32::from(i16::from_le_bytes([b[0], b[1]])) * 0.05, f32::from(b[2]) * 0.25)
    };
    let mut out = Vec::new();
    let mut sum = 0.;
    for v in 0..PATCHES {
        for u in 0..PATCHES {
            let (mut low, mut high, mut any) = (f32::INFINITY, f32::NEG_INFINITY, false);
            for j in 0..SIDE {
                for i in 0..SIDE {
                    let (ground, over) = node(u * (SIDE - 1) + i + 1, v * (SIDE - 1) + j + 1);
                    (low, high, any) = (low.min(ground), high.max(ground + over), any || over > 0.);
                    sum += ground;
                }
            }
            if !any { continue; }
            let corner = Vec3::new(west + (u * PATCH) as f32, south + (v * PATCH) as f32, 0.);
            let side = PATCH as f32;
            out.push(((v * PATCHES + u) as u32, Bounds { min: corner + low * Vec3::Z, max: corner + Vec3::new(side, side, high) }));
        }
    }
    (out, sum / (PATCHES * PATCHES * SIDE * SIDE) as f32)
}

/// Triangles of a patch at every pitch, one after another, as places in a square of `SIDE`.
pub(super) fn indices() -> Vec<u16> {
    let mut out = Vec::new();
    for step in [1, 2, 4] {
        for j in (0..SIDE - 1).step_by(step) {
            for i in (0..SIDE - 1).step_by(step) {
                let at = |u: usize, v: usize| ((j + v * step) * SIDE + i + u * step) as u16;
                // The diagonal runs to the north-east, as in the square of twice the size.
                out.extend([at(0, 0), at(1, 0), at(1, 1), at(0, 0), at(1, 1), at(0, 1)]);
            }
        }
    }
    out
}

/// Where the triangles of a pitch are among all of them.
pub(super) fn indices_of(pitch: usize) -> std::ops::Range<u32> {
    let count = |pitch: usize| { let cells = ((SIDE - 1) >> pitch) as u32; cells * cells * 6 };
    let first = (0..pitch).map(count).sum();
    first..first + count(pitch)
}

/// The share of a square that its canopy shows. `at` is any place in it.
pub(super) fn handed_over(at: Vec3, eye: Vec3, base: f32, range: [f32; 2]) -> f32 {
    let middle = |v: f32| ((v / CELL).floor() + 0.5) * CELL;
    super::foliage::smoothstep(range[0], range[1], Vec3::new(middle(at.x), middle(at.y), base).distance(eye))
}

impl Cover {
    /// Hand over every patch that may show with its pitch and whether it has no single plants left.
    pub fn each(&self, west: f32, south: f32, eye: Vec3, base: f32, range: [f32; 2], mut show: impl FnMut(usize, bool, &Bounds, Patch)) {
        for (number, around) in &self.patches {
            let flat = |v: Vec3| Vec3::new(v.x, v.y, base);
            let far = (flat(around.min) - eye).abs().max((flat(around.max) - eye).abs()).length() + CELL;
            if far < range[0] { continue; }
            let near = eye.clamp(flat(around.min), flat(around.max)).distance(eye);
            let pitch = PITCH.iter().filter(|p| near >= **p).count();
            let corner = [west + (*number as usize % PATCHES * PATCH) as f32, south + (*number as usize / PATCHES * PATCH) as f32];
            show(pitch, near - CELL > range[1], around, Patch { corner, what: self.layer | number << 8 | (pitch as u32) << 12, base });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_pitch_covers_a_patch_once_and_shares_the_corners_of_the_next() {
        let all = indices();
        assert_eq!(indices_of(2).end as usize, all.len());
        let mut before: Option<std::collections::BTreeSet<u16>> = None;
        for pitch in 0..3 {
            let part = &all[indices_of(pitch).start as usize..indices_of(pitch).end as usize];
            let area: i32 = part.chunks_exact(3).map(|t| {
                let [a, b, c] = [t[0], t[1], t[2]].map(|v| (i32::from(v) % SIDE as i32, i32::from(v) / SIDE as i32));
                (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0)
            }).inspect(|double| assert!(*double > 0)).sum();
            assert_eq!(area, 2 * ((SIDE - 1) * (SIDE - 1)) as i32);
            let own: std::collections::BTreeSet<_> = part.iter().copied().collect();
            if let Some(before) = before { assert!(own.is_subset(&before)); }
            before = Some(own);
        }
    }

    #[test]
    #[ignore = "needs a GPU"]
    fn a_full_store_turns_canopies_away_and_never_grows_past_its_limit() {
        let (device, queue) = pollster::block_on(async {
            let adapter = crate::gpu::adapter(&Instance::default(), None).await.unwrap();
            crate::gpu::request_device(&adapter, false).await.unwrap()
        });
        let (nodes, relief) = (vec![0; NODE_BYTES as usize], Relief::new(0., 0., &[], &[]));
        let mut store = Canopies::new(&device);
        let covers: Vec<_> = (0..MOST).map(|_| store.add(&device, &queue, 0., 0., &nodes, &relief).unwrap()).collect();
        assert_eq!(covers.iter().map(|c| c.layer).collect::<std::collections::BTreeSet<_>>(), (0..MOST).collect());
        let full = (store.room, store.version, store.bytes());
        assert_eq!((full.0, full.2), (MOST, u64::from(MOST) * BYTES));
        assert!(!store.has_room() && store.add(&device, &queue, 0., 0., &nodes, &relief).is_none());
        assert_eq!((store.room, store.version, store.bytes()), full);
        store.remove(&covers[7]);
        assert_eq!(store.add(&device, &queue, 0., 0., &nodes, &relief).unwrap().layer, covers[7].layer);
        assert_eq!((store.room, store.version, store.bytes()), full);
    }

    #[test]
    fn patches_show_from_the_handover_on_and_get_coarser_together() {
        let mut nodes = vec![0; NODE_BYTES as usize];
        for n in nodes.chunks_exact_mut(4) { n.copy_from_slice(&[20, 0, 80, 255]); }
        let (patches, base) = patches(0., 0., &nodes);
        assert_eq!((patches.len(), base), (16, 1.));
        assert_eq!((patches[5].1.min, patches[5].1.max), (Vec3::new(64., 64., 1.), Vec3::new(128., 128., 21.)));
        let cover = Cover { layer: 3, patches, base };
        let shown = |eye: Vec3| { let mut out = Vec::new(); cover.each(0., 0., eye, base, HANDOVER, |pitch, _, _, p| out.push((pitch, p.what))); out };
        assert!(shown(Vec3::new(128., 128., 40.)).is_empty(), "single trees nearby");
        assert_eq!(shown(Vec3::new(128., 128., 400.)).len(), 16);
        assert!(shown(Vec3::new(128., 128., 700.)).iter().all(|p| p.0 == 1 && p.1 & 255 == 3 && p.1 >> 12 == 1));
        assert!(shown(Vec3::new(-1200., 128., 10.)).iter().all(|p| p.0 == 2));
        // A square shows either its trees or the canopy, and all of its trees agree.
        assert_eq!(handed_over(Vec3::new(1., 1., 5.), Vec3::new(8., 8., 101.), 1., HANDOVER), 0.);
        assert_eq!(handed_over(Vec3::new(1., 1., 5.), Vec3::new(8., 8., 401.), 1., HANDOVER), 1.);
        let half = |x| handed_over(Vec3::new(x, 1., 5.), Vec3::new(308., 8., 1.), 1., HANDOVER);
        assert!(half(0.) == half(15.9) && half(0.) > 0. && half(0.) < 1. && half(16.1) < half(15.9));
    }
}
