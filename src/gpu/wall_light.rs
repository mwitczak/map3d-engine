//! What buildings do to the light around them. Each tile brings it ready made. Blocks of it lie in one texture around
//! the camera, which repeats across the world, so that a moving camera only replaces blocks far away from it.

use super::HDR;
use crate::{contract::{TileLight, LIGHT_LAYERS}, Camera};
use glam::{IVec2, Vec2, Vec3, Vec3Swizzles};
use std::sync::Arc;
use wgpu::*;

/// Metres to a side of a cell.
const CELL: f32 = 2.5;
/// Cells to a side of a block, and blocks to a side of the texture. The shader holds their product.
const BLOCK: i32 = 32;
const BLOCKS: i32 = 12;
const SIDE: u32 = (BLOCK * BLOCKS) as u32;
/// The ground and the colour of the walls, then the sky at each height.
const SLICES: u32 = 1 + LIGHT_LAYERS as u32;
/// Blocks that one frame writes. They hold 40 KiB each.
const PER_FRAME: usize = 6;
/// The middle of the texture lies up to this far ahead of the camera.
const AHEAD: f32 = 90.;
const TEXELS: usize = (BLOCK * BLOCK) as usize * SLICES as usize;

/// An edit gets a new number. Two levels of detail may share the same light during an exchange.
#[derive(Clone)]
pub(super) struct Light { number: u64, data: Arc<TileLight> }

impl Light {
    pub fn new(data: TileLight, previous: Option<&Self>) -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        if let Some(old) = previous {
            let TileLight { at, columns, rows, ground, walls, sky } = old.data.as_ref();
            if data.at == *at && data.columns == *columns && data.rows == *rows && data.walls == *walls
                && data.sky == *sky && data.ground == *ground {
                return old.clone();
            }
        }
        Self { number: NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed), data: Arc::new(data) }
    }

    /// The cells that it shares with a block: the first and the one after the last, both counted across the world.
    fn shared(&self, block: IVec2) -> Option<(IVec2, IVec2)> {
        let at = IVec2::from(self.data.at);
        let from = at.max(block * BLOCK);
        let to = (at + IVec2::new(self.data.columns as i32, self.data.rows as i32)).min((block + 1) * BLOCK);
        from.cmplt(to).all().then_some((from, to))
    }
}

/// What a part of the texture shows: its block, and a mark that is another one after each edit of its tiles.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Shown { block: IVec2, mark: u64 }

fn mark<'a>(block: IVec2, lights: impl Iterator<Item = &'a Light>) -> u64 {
    lights.filter(|l| l.shared(block).is_some()).fold(0, |mark, l| (mark ^ l.number).wrapping_mul(0x9e37_79b9_7f4a_7c15).rotate_left(29))
}

/// Decides which blocks the next frame writes.
#[derive(Default)]
struct Tracker {
    /// The block in the middle, once a frame has filled the texture.
    middle: Option<IVec2>,
    shown: Vec<Option<Shown>>,
    /// Blocks still to come, the nearest one last.
    waiting: Vec<IVec2>,
    stale: bool,
}

fn slot(block: IVec2) -> usize {
    let at = block.rem_euclid(IVec2::splat(BLOCKS));
    (at.y * BLOCKS + at.x) as usize
}

impl Tracker {
    fn plan<'a, I: Iterator<Item = &'a Light>>(&mut self, at: Vec2, lights: impl Fn() -> I) -> Vec<Shown> {
        let middle = (at / (CELL * BLOCK as f32)).round().as_ivec2();
        // After a jump the old blocks show another place.
        if self.middle.is_none_or(|old| (old - middle).abs().max_element() > BLOCKS / 4) {
            (self.middle, self.shown) = (None, vec![None; (BLOCKS * BLOCKS) as usize]);
        }
        let fresh = self.middle.is_none();
        if self.middle != Some(middle) || self.stale {
            let half = BLOCKS / 2;
            let wanted = (-half..half).flat_map(|y| (-half..half).map(move |x| middle + IVec2::new(x, y)));
            self.waiting = wanted.filter(|&block| self.shown[slot(block)] != Some(Shown { block, mark: mark(block, lights()) })).collect();
            let far = |block: &IVec2| ((block.as_vec2() + 0.5) * CELL * BLOCK as f32 - at).length_squared();
            self.waiting.sort_by(|a, b| far(b).total_cmp(&far(a)));
            (self.middle, self.stale) = (Some(middle), false);
        }
        let left = if fresh { 0 } else { self.waiting.len().saturating_sub(PER_FRAME) };
        let work: Vec<_> = self.waiting.drain(left..).map(|block| Shown { block, mark: mark(block, lights()) }).collect();
        for &shown in &work { self.shown[slot(shown.block)] = Some(shown); }
        work
    }
}

/// A half float. Very small numbers become zero.
pub(super) fn half(v: f32) -> u16 {
    let bits = v.to_bits();
    let sign = (bits >> 16 & 0x8000) as u16;
    let magnitude = (bits & 0x7fff_ffff) + 0x1000;
    if magnitude < 113 << 23 { return sign; }
    sign | ((magnitude >> 13) - (112 << 10)).min(0x7bff) as u16
}

/// The texels of a block. Cells of no tile lie in the open, at the height of what is beside them.
fn texels<'a>(block: IVec2, origin: f32, lights: impl Iterator<Item = &'a Light>) -> Vec<[u16; 4]> {
    let side = BLOCK as usize;
    let mut cells = vec![[half(1.), 0, 0, 0]; TEXELS];
    let mut ground = vec![None; side * side];
    for light in lights {
        let Some((from, to)) = light.shared(block) else { continue };
        let data = &light.data;
        for y in from.y..to.y { for x in from.x..to.x {
            let source = (y - data.at[1]) as usize * data.columns as usize + (x - data.at[0]) as usize;
            let target = (y - block.y * BLOCK) as usize * side + (x - block.x * BLOCK) as usize;
            // Without ground it belongs to nothing here, and another tile may know more.
            if data.ground[source].is_none() { continue; }
            ground[target] = data.ground[source];
            let [_, r, g, b] = &mut cells[target];
            for (i, v) in [r, g, b].into_iter().enumerate() { *v = half(f32::from(data.walls[3 * source + i]) / 255.); }
            for layer in 0..LIGHT_LAYERS {
                let sky = &data.sky[3 * (LIGHT_LAYERS * source + layer)..][..3];
                let lean = |v: u8| half((f32::from(v) - 128.) / 127.);
                cells[(1 + layer) * side * side + target] = [half(f32::from(sky[0]) / 255.), lean(sky[1]), lean(sky[2]), 0];
            }
        } }
    }
    let known = ground.iter().flatten();
    let mean = known.clone().sum::<f32>() / known.count().max(1) as f32;
    for y in 0..side {
        let row = &ground[y * side..(y + 1) * side];
        let mut last = row.iter().flatten().next().copied().unwrap_or(mean);
        for x in 0..side {
            last = row[x].unwrap_or(last);
            cells[y * side + x][0] = half(last - origin);
        }
    }
    cells
}

/// The place that matters most: the camera target, or a point on the way to a distant one.
fn middle(c: &Camera) -> Vec2 {
    let (eye, target) = (Vec3::from(c.eye), Vec3::from(c.target));
    eye.xy() + (target - eye).xy().clamp_length_max(AHEAD)
}

pub(super) struct WallLight {
    texture: Option<Texture>,
    view: TextureView,
    tracker: Tracker,
    /// Heights count from here, which keeps them exact.
    origin: Option<f32>,
}

fn volume(device: &Device, side: u32, slices: u32) -> Texture {
    device.create_texture(&TextureDescriptor {
        label: Some("wall light"), size: Extent3d { width: side, height: side, depth_or_array_layers: slices },
        mip_level_count: 1, sample_count: 1, dimension: TextureDimension::D3, format: HDR,
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST, view_formats: &[],
    })
}

impl WallLight {
    /// One texel, until a frame needs more.
    pub fn new(device: &Device) -> Self {
        Self { view: volume(device, 1, 1).create_view(&Default::default()), texture: None, tracker: Tracker::default(), origin: None }
    }

    pub fn view(&self) -> &TextureView { &self.view }

    /// Tiles came or went.
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn touch(&mut self) { self.tracker.stale = true; }

    /// Another scene was loaded, so that nothing in the texture is true any more.
    pub fn restart(&mut self) { (self.tracker, self.origin) = (Tracker::default(), None); }

    /// Create the texture once. True means that it is new, so that bind groups must follow.
    pub fn provide(&mut self, device: &Device) -> bool {
        if self.texture.is_some() { return false; }
        let texture = volume(device, SIDE, SLICES);
        self.view = texture.create_view(&Default::default());
        self.texture = Some(texture);
        self.restart();
        true
    }

    /// Write the blocks that are missing and tell the shader where the light ends. A camera that stays within a
    /// block costs nothing.
    pub fn update<'a, I: Iterator<Item = &'a Light>>(&mut self, queue: &Queue, camera: &Camera, [shelter, bounce]: [f32; 2],
                                                     lights: impl Fn() -> I) -> [[f32; 4]; 2] {
        let at = middle(camera);
        if let Some(texture) = &self.texture {
            if self.origin.is_none() && !lights().any(|_| true) { return [[0.; 4]; 2]; }
            let origin = *self.origin.get_or_insert_with(|| lights().flat_map(|l| &l.data.ground).flatten().next().copied().unwrap_or(0.));
            for shown in self.tracker.plan(at, &lights) {
                let texels = texels(shown.block, origin, lights());
                let corner = shown.block.rem_euclid(IVec2::splat(BLOCKS)) * BLOCK;
                queue.write_texture(TexelCopyTextureInfo {
                    texture, mip_level: 0, origin: Origin3d { x: corner.x as u32, y: corner.y as u32, z: 0 }, aspect: TextureAspect::All,
                }, bytemuck::cast_slice(&texels), TexelCopyBufferLayout {
                    offset: 0, bytes_per_row: Some(8 * BLOCK as u32), rows_per_image: Some(BLOCK as u32),
                }, Extent3d { width: BLOCK as u32, height: BLOCK as u32, depth_or_array_layers: SLICES });
            }
        }
        [[at.x, at.y, self.origin.unwrap_or(0.), shelter], [0., 0., 0., bounce]]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn light(at: [i32; 2], columns: u32, rows: u32) -> Light {
        let count = (columns * rows) as usize;
        let light = TileLight {
            at, columns, rows, ground: (0..count).map(|i| (i % 5 != 4).then_some(10.)).collect(),
            walls: [255, 0, 51].repeat(count), sky: [51, 255, 1].repeat(LIGHT_LAYERS * count),
        };
        light.check().unwrap();
        Light::new(light, None)
    }

    #[test]
    fn changing_detail_preserves_blocks_but_moving_or_relighting_rewrites_them() {
        let first = light([1, 1], 3, 5);
        let mut tracker = Tracker::default();
        tracker.plan(Vec2::ZERO, || std::iter::once(&first));
        let replacement = Light::new((*first.data).clone(), Some(&first));
        tracker.stale = true;
        assert!(Arc::ptr_eq(&first.data, &replacement.data));
        assert!(tracker.plan(Vec2::ZERO, || std::iter::once(&replacement)).is_empty());
        for edit in 0..5 {
            let mut data = (*first.data).clone();
            match edit {
                0 => data.at[1] += 1,
                1 => std::mem::swap(&mut data.columns, &mut data.rows),
                2 => data.ground[4] = Some(0.),
                3 => data.walls[0] -= 1,
                _ => *data.sky.last_mut().unwrap() += 1,
            }
            data.check().unwrap();
            let changed = Light::new(data, Some(&first));
            assert_ne!(changed.number, first.number);
            tracker.stale = true;
            let plan = tracker.plan(Vec2::ZERO, || std::iter::once(&changed));
            assert_eq!(plan.iter().map(|s| s.block).collect::<Vec<_>>(), [IVec2::ZERO]);
        }
    }

    fn float(v: u16) -> f32 {
        if v & 0x7fff == 0 { return 0.; }
        f32::from_bits((u32::from(v) & 0x8000) << 16 | ((u32::from(v) & 0x7fff) << 13) + (112 << 23))
    }

    #[test]
    fn half_floats_keep_what_they_hold() {
        for v in [0f32, 1., -1., 0.2, 0.7843, 123.4, -512.7, 60000.] { assert!((float(half(v)) - v).abs() <= v.abs() / 2048., "{v} {}", float(half(v))); }
        assert_eq!([half(0.), half(1.), half(-2.), half(1e-9), half(1e9)], [0, 0x3c00, 0xc000, 0, 0x7bff]);
    }

    #[test]
    fn a_block_takes_its_cells_from_every_tile_and_the_rest_is_open() {
        // The border of the tiles crosses the block that begins at cell -32.
        let lights = [light([-40, -32], 20, 8), light([-20, -32], 4, 8)];
        let cells = texels(IVec2::new(-1, -1), 4., lights.iter());
        let layer = (BLOCK * BLOCK) as usize;
        let at = |x: i32, y: i32, slice: usize| cells[slice * layer + ((y + 32) * 32 + x + 32) as usize].map(float);
        for x in [-32, -22, -20, -17] {
            assert_eq!(at(x, -30, 0)[..2], [6., 1.], "{x}");
            assert!((at(x, -30, 0)[3] - 0.2).abs() < 1e-3 && (at(x, -30, 4)[0] - 0.2).abs() < 1e-3);
            assert_eq!(at(x, -30, 4)[1..3], [1., -1.]);
        }
        for (x, y) in [(-21, -30), (-16, -30), (-1, -1), (-30, -20)] {
            assert_eq!([at(x, y, 1), at(x, y, 0)], [[1., 0., 0., 0.], [6., 0., 0., 0.]]);
        }
    }

    #[test]
    fn blocks_are_written_once_until_the_camera_or_a_tile_moves() {
        let mut lights = vec![light([-100, -100], 200, 200)];
        let mut tracker = Tracker::default();
        let all = (BLOCKS * BLOCKS) as usize;
        assert_eq!(tracker.plan(Vec2::ZERO, || lights.iter()).len(), all);
        for x in 0..39 { assert!(tracker.plan(Vec2::new(x as f32, 5.), || lights.iter()).is_empty()); }
        // A step to the east brings one column, a few blocks per frame.
        let steps: Vec<_> = (0..4).map(|_| tracker.plan(Vec2::new(60., 0.), || lights.iter())).collect();
        assert_eq!(steps.iter().map(Vec::len).collect::<Vec<_>>(), [6, 6, 0, 0]);
        assert!(steps.iter().flatten().all(|s| s.block.x == BLOCKS / 2));
        // A new tile changes the blocks that it touches, the nearest one first.
        lights.push(light([0, 0], 40, 8));
        assert!(tracker.plan(Vec2::new(60., 0.), || lights.iter()).is_empty());
        tracker.stale = true;
        let blocks: Vec<_> = tracker.plan(Vec2::new(60., 0.), || lights.iter()).iter().map(|s| s.block).collect();
        assert_eq!(blocks, [IVec2::new(1, 0), IVec2::new(0, 0)]);
        // A jump fills everything at once.
        assert_eq!(tracker.plan(Vec2::new(5000., 0.), || lights.iter()).len(), all);
    }

    #[test]
    fn the_light_ends_before_the_texture_does_and_the_shader_agrees() {
        let source = include_str!("../world.wgsl");
        assert!(source.contains(&format!("const WALL_LIGHT_SPAN: f32 = {:.1};", CELL * SIDE as f32)));
        assert!(source.contains(&format!("const WALL_LIGHT_SLICES: f32 = {SLICES}.0;")));
        assert!(source.contains("smoothstep(380.0, 440.0, distance)"));
        // The middle can be half a block away from the camera.
        assert!(0.5 * CELL * (SIDE as f32 - BLOCK as f32) >= 440.);
    }
}
