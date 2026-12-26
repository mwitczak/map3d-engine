//! Textures for surfaces seen up close, computed on the GPU when a frame first asks for them.

use super::{roots::Roots, wall_light::WallLight};
use wgpu::*;

const SIZE: u32 = 256;
/// Layers of noise before the materials in the first texture.
const NOISES: u32 = 2;
const LAYERS: u32 = 27;
const LEVELS: u32 = SIZE.ilog2() + 1;
/// Streets are mostly seen at a low angle, where a pixel is several times longer than wide.
/// Devices without support for this use less.
const ANISOTROPY: u16 = 8;

/// What the shaders of the scene read. It is always there, so that switching
/// the detail on or off never changes a pipeline.
pub(super) struct Detail {
    views: [TextureView; 2],
    sampler: Sampler,
    baked: bool,
    /// Where things stand on the ground.
    pub roots: Roots,
    /// The light between buildings.
    pub wall_light: WallLight,
}

/// Retain live handles when the first request for a material comes from a still.
/// Clones share the underlying GPU allocation.
#[cfg(any(target_arch = "wasm32", test))]
pub(super) struct SavedDetail {
    views: [TextureView; 2],
    baked: bool,
    roots: Roots,
}

#[cfg(any(target_arch = "wasm32", test))]
impl SavedDetail {
    pub fn new(detail: &Detail) -> Self {
        Self { views: detail.views.clone(), baked: detail.baked, roots: detail.roots.clone() }
    }

    pub fn added_bytes(&self, detail: &Detail) -> u64 {
        let mut bytes = detail.roots.added_bytes(&self.roots);
        if detail.baked && !self.baked {
            let pixels = (0..LEVELS).map(|lod| (SIZE >> lod).pow(2)).sum::<u32>();
            bytes += u64::from(pixels) * u64::from(2 * LAYERS + NOISES) * 4;
        }
        bytes
    }

    pub fn restore(self, detail: &mut Detail) {
        detail.views = self.views;
        detail.baked = self.baked;
        // A shared root texture may describe the exposure camera. Keep
        // its corresponding centre so the next live draw refreshes it.
        if detail.roots.view() != self.roots.view() { detail.roots = self.roots; }
    }
}

fn texture(device: &Device, size: u32, layers: u32, levels: u32, usage: TextureUsages) -> Texture {
    device.create_texture(&TextureDescriptor {
        label: Some("surface detail"), size: Extent3d { width: size, height: size, depth_or_array_layers: layers },
        mip_level_count: levels, sample_count: 1, dimension: TextureDimension::D2, format: TextureFormat::Rgba8Unorm,
        usage: TextureUsages::TEXTURE_BINDING | usage, view_formats: &[],
    })
}

/// The dimension is given, since a texture with one layer would otherwise become a plain picture.
fn view(texture: &Texture, first: u32, count: Option<u32>) -> TextureView {
    texture.create_view(&TextureViewDescriptor {
        dimension: Some(TextureViewDimension::D2Array), base_mip_level: first, mip_level_count: count, ..Default::default()
    })
}

/// The shader that fills the textures, with one pipeline for each step.
struct Baker<'a> { device: &'a Device, shader: ShaderModule }

impl Baker<'_> {
    fn pipeline(&self, entry: &str) -> ComputePipeline {
        self.device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some(entry), layout: None, module: &self.shader, entry_point: Some(entry),
            compilation_options: Default::default(), cache: None,
        })
    }

    fn run(&self, pass: &mut ComputePass, pipeline: &ComputePipeline, entries: &[(u32, BindingResource)], [x, y, z]: [u32; 3]) {
        let entries: Vec<_> = entries.iter().map(|(binding, resource)| BindGroupEntry { binding: *binding, resource: resource.clone() }).collect();
        let group = self.device.create_bind_group(&BindGroupDescriptor {
            label: Some("surface detail"), layout: &pipeline.get_bind_group_layout(0), entries: &entries,
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(x, y, z);
    }

    /// Fill the layers of noise, then all smaller sizes of the given textures.
    fn finish(&self, pass: &mut ComputePass, textures: &[(&[TextureView], u32)]) {
        let color = textures[0].0;
        self.run(pass, &self.pipeline("vary"), &[(0, BindingResource::TextureView(&color[0]))], [SIZE / 8, SIZE / 8, NOISES]);
        let halve = self.pipeline("halve");
        for (levels, layers) in textures {
            for (level, pair) in levels.windows(2).enumerate() {
                let [finer, coarser] = pair else { continue };
                let groups = (SIZE >> (level + 1)).div_ceil(8);
                self.run(pass, &halve, &[(2, BindingResource::TextureView(finer)), (3, BindingResource::TextureView(coarser))], [groups, groups, *layers]);
            }
        }
    }
}

impl Detail {
    /// The noise, and one pixel for each other texture until a frame needs more.
    pub fn new(device: &Device, queue: &Queue) -> Self {
        let color = texture(device, SIZE, NOISES, LEVELS, TextureUsages::STORAGE_BINDING);
        let levels: Vec<_> = (0..LEVELS).map(|level| view(&color, level, Some(1))).collect();
        let baker = Self::baker(device);
        let mut encoder = device.create_command_encoder(&Default::default());
        baker.finish(&mut encoder.begin_compute_pass(&Default::default()), &[(&levels, NOISES)]);
        queue.submit([encoder.finish()]);
        Self {
            views: [view(&color, 0, None), view(&texture(device, 1, 1, 1, TextureUsages::empty()), 0, None)],
            sampler: device.create_sampler(&SamplerDescriptor {
                label: Some("surface detail"),
                address_mode_u: AddressMode::Repeat, address_mode_v: AddressMode::Repeat,
                min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, mipmap_filter: FilterMode::Linear,
                anisotropy_clamp: ANISOTROPY, ..Default::default()
            }),
            baked: false,
            roots: Roots::new(device),
            wall_light: WallLight::new(device),
        }
    }

    fn baker(device: &Device) -> Baker<'_> {
        Baker { device, shader: device.create_shader_module(ShaderModuleDescriptor {
            label: Some("surface detail"), source: ShaderSource::Wgsl(include_str!("../detail_bake.wgsl").into()),
        }) }
    }

    /// Fill the textures once. True means that they are new, so that bind groups must follow.
    pub fn bake(&mut self, device: &Device, queue: &Queue) -> bool {
        if self.baked { return false; }
        let baker = Self::baker(device);
        let sizes = [NOISES + LAYERS, LAYERS];
        let textures = sizes.map(|layers| texture(device, SIZE, layers, LEVELS, TextureUsages::STORAGE_BINDING));
        let levels = textures.each_ref().map(|t| (0..LEVELS).map(|level| view(t, level, Some(1))).collect::<Vec<_>>());
        let measured = device.create_buffer(&BufferDescriptor {
            label: Some("surface detail"), size: u64::from(LAYERS) * 32, usage: BufferUsages::STORAGE, mapped_at_creation: false,
        });
        // 14 MiB that are only needed until the work is done.
        let sketched = device.create_buffer(&BufferDescriptor {
            label: Some("surface detail"), size: u64::from(LAYERS * SIZE * SIZE) * 8, usage: BufferUsages::STORAGE, mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_compute_pass(&Default::default());
            baker.run(&mut pass, &baker.pipeline("sketch"), &[(5, sketched.as_entire_binding())], [SIZE / 8, SIZE / 8, LAYERS]);
            baker.run(&mut pass, &baker.pipeline("measure"), &[(4, measured.as_entire_binding()), (5, sketched.as_entire_binding())], [LAYERS, 1, 1]);
            baker.run(&mut pass, &baker.pipeline("bake"), &[(0, BindingResource::TextureView(&levels[0][0])),
                (1, BindingResource::TextureView(&levels[1][0])), (4, measured.as_entire_binding()), (5, sketched.as_entire_binding())], [SIZE / 8, SIZE / 8, LAYERS]);
            baker.finish(&mut pass, &[(&levels[0], sizes[0]), (&levels[1], sizes[1])]);
        }
        queue.submit([encoder.finish()]);
        self.views = textures.map(|t| view(&t, 0, None));
        self.baked = true;
        true
    }

    /// Stand for all textures where a bind group has to notice new ones.
    pub fn changing(&self) -> [&TextureView; 3] { [&self.views[0], self.roots.view(), self.wall_light.view()] }

    pub fn entries(&self) -> [BindGroupEntry<'_>; 5] {
        let [color, shape] = self.views.each_ref().map(BindingResource::TextureView);
        let mut resources = [color, shape, BindingResource::Sampler(&self.sampler), BindingResource::TextureView(self.roots.view()),
            BindingResource::TextureView(self.wall_light.view())].into_iter();
        std::array::from_fn(|i| BindGroupEntry { binding: 32 + i as u32, resource: resources.next().unwrap() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Finish;
    use naga::valid::{Capabilities, ValidationFlags, Validator};

    const BAKE: &str = include_str!("../detail_bake.wgsl");
    const SAMPLE: &str = include_str!("../detail.wgsl");

    /// The rows of a constant array, each with the numbers in it.
    fn rows(source: &str, name: &str) -> Vec<Vec<f32>> {
        let start = source.split(&format!("const {name} = array<")).nth(1).unwrap();
        let body = start.split_once(">(").unwrap().1.split("\n);").next().unwrap();
        body.lines().map(|l| l.split("//").next().unwrap().trim()).filter(|l| !l.is_empty())
            .map(|l| l.replace("Recipe", "").replace("vec4f(0)", "0, 0, 0, 0").replace("vec4f", "").split(',')
                .filter_map(|v| v.trim().trim_matches(['(', ')']).trim().parse().ok()).collect()).collect()
    }

    fn numbers(source: &str, name: &str) -> Vec<f32> {
        let start = source.split(&format!("const {name} = array<")).nth(1).unwrap();
        start.split_once(">(").unwrap().1.split(");").next().unwrap().split(',').map(|v| v.trim().parse().unwrap()).collect()
    }

    #[test]
    fn the_bake_is_valid_without_optional_features() {
        let module = naga::front::wgsl::parse_str(BAKE).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        // Browsers only guarantee writing to storage textures.
        assert_eq!(BAKE.matches("texture_storage_2d_array<rgba8unorm, write>").count(), BAKE.matches("texture_storage").count());
        for entry in ["sketch", "measure", "vary", "bake", "halve"] { assert!(module.entry_points.iter().any(|e| e.name == entry)); }
    }

    #[test]
    fn detail_never_takes_derivatives_inside_a_branch() {
        for call in ["textureSample(", "textureSampleBias(", "dpdx", "dpdy", "fwidth"] { assert!(!SAMPLE.contains(call), "{call}"); }
        assert_eq!(SAMPLE.matches("textureSampleGrad(").count(), 5);
    }

    #[test]
    fn both_shaders_agree_on_the_layers_and_their_size() {
        let (looks, tiles) = (rows(SAMPLE, "RECIPES"), numbers(BAKE, "TILE"));
        let variants = Finish::Planks.variant() as usize;
        assert_eq!((looks.len(), tiles.len()), (12 + variants, LAYERS as usize));
        // Bark has its own function, which reads its layer.
        let mut seen: [bool; LAYERS as usize] = std::array::from_fn(|i| i == 8);
        let world = include_str!("../world.wgsl");
        assert!(world.contains(&format!("const BARK_TILE: f32 = {:.1};", tiles[8])));
        for look in looks.iter().filter(|l| l.len() > 1) {
            assert_eq!(look.len(), 16);
            let layer = look[0] as usize;
            assert_eq!(look[1], tiles[layer], "layer {layer}");
            assert!(!std::mem::replace(&mut seen[layer], true) || matches!(layer, 1), "only bricks and tiles share fired clay");
        }
        assert_eq!(seen, [true; LAYERS as usize]);
        assert_eq!(numbers(BAKE, "CONTRAST").len(), LAYERS as usize);
        assert!(BAKE.contains(&format!("const NOISES = {NOISES}u;")) && SAMPLE.contains(&format!("const NOISES: i32 = {NOISES};")));
        // What a variant falls back to is the tag that its vertices hold.
        let families = numbers(world, "FAMILY");
        assert_eq!((families.len(), numbers(world, "PATCHED").len()), (variants, variants));
        for finish in [Finish::Meadow, Finish::Lawn, Finish::Crops, Finish::Wetland, Finish::Stubble, Finish::ForestFloor, Finish::Gravel,
            Finish::Dirt, Finish::WornAsphalt, Finish::Cobblestone, Finish::PavingBlocks, Finish::WeatheredConcrete, Finish::WeatheredPlaster,
            Finish::WeatheredBrick, Finish::Corrugated, Finish::RoofingFelt, Finish::Planks] {
            assert_eq!(families[finish.variant() as usize - 1], f32::from(finish.tag()), "{finish:?}");
            assert!(looks[11 + finish.variant() as usize].len() > 1 && (looks[11 + finish.variant() as usize][10] == 0. || finish.has_rows() || finish == Finish::Corrugated));
        }
    }

    #[test]
    fn the_textures_take_nineteen_mebibytes_at_most_and_the_noise_less_than_one() {
        let bytes = |size: u32, layers: u32, levels: u32| 4 * layers * (0..levels).map(|l| (size >> l).pow(2)).sum::<u32>();
        assert_eq!(LEVELS, 9);
        assert_eq!(bytes(SIZE, NOISES + LAYERS, LEVELS) + bytes(SIZE, LAYERS, LEVELS), 19_573_344);
        assert_eq!(bytes(SIZE, NOISES, LEVELS) + bytes(1, 1, 1), 699_052);
    }
}
