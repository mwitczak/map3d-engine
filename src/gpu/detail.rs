//! Textures for surfaces seen up close, computed on the GPU when a frame first asks for them.

use super::roots::Roots;
use wgpu::*;

const SIZE: u32 = 256;
const LAYERS: u32 = 10;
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

impl Detail {
    /// One pixel each, until a frame needs more.
    pub fn new(device: &Device) -> Self {
        Self {
            views: std::array::from_fn(|_| view(&texture(device, 1, 1, 1, TextureUsages::empty()), 0, None)),
            sampler: device.create_sampler(&SamplerDescriptor {
                label: Some("surface detail"),
                address_mode_u: AddressMode::Repeat, address_mode_v: AddressMode::Repeat,
                min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, mipmap_filter: FilterMode::Linear,
                anisotropy_clamp: ANISOTROPY, ..Default::default()
            }),
            baked: false,
            roots: Roots::new(device),
        }
    }

    /// Fill the textures once. True means that they are new, so that bind groups must follow.
    pub fn bake(&mut self, device: &Device, queue: &Queue) -> bool {
        if self.baked { return false; }
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("surface detail"), source: ShaderSource::Wgsl(include_str!("../detail_bake.wgsl").into()),
        });
        let [bake, halve] = ["bake", "halve"].map(|entry| device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some(entry), layout: None, module: &shader, entry_point: Some(entry),
            compilation_options: Default::default(), cache: None,
        }));
        let group = |pipeline: &ComputePipeline, first: u32, [a, b]: [&TextureView; 2]| device.create_bind_group(&BindGroupDescriptor {
            label: Some("surface detail"), layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: first, resource: BindingResource::TextureView(a) },
                BindGroupEntry { binding: first + 1, resource: BindingResource::TextureView(b) },
            ],
        });
        let textures = [(); 2].map(|()| texture(device, SIZE, LAYERS, LEVELS, TextureUsages::STORAGE_BINDING));
        let levels = textures.each_ref().map(|t| (0..LEVELS).map(|level| view(t, level, Some(1))).collect::<Vec<_>>());
        let mut encoder = device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_compute_pass(&Default::default());
            pass.set_pipeline(&bake);
            pass.set_bind_group(0, &group(&bake, 0, [&levels[0][0], &levels[1][0]]), &[]);
            pass.dispatch_workgroups(SIZE / 8, SIZE / 8, LAYERS);
            pass.set_pipeline(&halve);
            for pair in levels.iter().flat_map(|l| l.windows(2).enumerate()) {
                let (level, [finer, coarser]) = pair else { continue };
                let groups = (SIZE >> (level + 1)).div_ceil(8);
                pass.set_bind_group(0, &group(&halve, 2, [finer, coarser]), &[]);
                pass.dispatch_workgroups(groups, groups, LAYERS);
            }
        }
        queue.submit([encoder.finish()]);
        self.views = textures.map(|t| view(&t, 0, None));
        self.baked = true;
        true
    }

    /// Stand for all textures where a bind group has to notice new ones.
    pub fn changing(&self) -> [&TextureView; 2] { [&self.views[0], self.roots.view()] }

    pub fn entries(&self) -> [BindGroupEntry<'_>; 4] {
        let [color, shape] = self.views.each_ref().map(BindingResource::TextureView);
        let mut resources = [color, shape, BindingResource::Sampler(&self.sampler), BindingResource::TextureView(self.roots.view())].into_iter();
        std::array::from_fn(|i| BindGroupEntry { binding: 32 + i as u32, resource: resources.next().unwrap() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use naga::valid::{Capabilities, ValidationFlags, Validator};

    const BAKE: &str = include_str!("../detail_bake.wgsl");
    const SAMPLE: &str = include_str!("../detail.wgsl");

    /// The numbers between the brackets of a constant array.
    fn numbers(source: &str, name: &str) -> Vec<f32> {
        let start = source.split(&format!("const {name} = array<")).nth(1).unwrap();
        let body = start.split_once(">(").unwrap().1.split(");").next().unwrap();
        body.replace("vec4f(0)", "0, 0, 0, 0").replace("vec4f", "").split(',')
            .map(|v| v.trim().trim_matches(['(', ')']).trim().parse().unwrap()).collect()
    }

    #[test]
    fn the_bake_is_valid_without_optional_features() {
        let module = naga::front::wgsl::parse_str(BAKE).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        // Browsers only guarantee writing to storage textures.
        assert_eq!(BAKE.matches("texture_storage_2d_array<rgba8unorm, write>").count(), BAKE.matches("texture_storage").count());
        for entry in ["bake", "halve"] { assert!(module.entry_points.iter().any(|e| e.name == entry)); }
    }

    #[test]
    fn detail_never_takes_derivatives_inside_a_branch() {
        for call in ["textureSample(", "textureSampleBias(", "dpdx", "dpdy", "fwidth"] { assert!(!SAMPLE.contains(call), "{call}"); }
        assert_eq!(SAMPLE.matches("textureSampleGrad(").count(), 5);
    }

    #[test]
    fn both_shaders_agree_on_the_layers_and_their_size() {
        let (looks, tiles) = (numbers(SAMPLE, "DETAIL"), numbers(BAKE, "TILE"));
        assert_eq!((looks.len(), tiles.len()), (12 * 4, LAYERS as usize));
        // Bark has its own function, which reads the last layer.
        let mut seen: [bool; LAYERS as usize] = std::array::from_fn(|i| i == 8);
        assert!(include_str!("../world.wgsl").contains(&format!("const BARK_TILE: f32 = {:.1};", tiles[8])));
        for look in looks.chunks_exact(4).filter(|l| l[1] > 0.) {
            let layer = look[0] as usize;
            assert_eq!(look[1], tiles[layer], "layer {layer}");
            seen[layer] = true;
        }
        assert_eq!(seen, [true; LAYERS as usize]);
        for name in ["MEAN", "GAIN", "WARM"] { assert_eq!(numbers(BAKE, name).len(), LAYERS as usize); }
        for name in ["UNITS", "JOINTS", "STEEPNESS"] { assert_eq!(numbers(SAMPLE, name).len() % 12, 0); }
    }

    #[test]
    fn the_textures_take_seven_mebibytes_at_most_and_the_placeholders_eight_bytes() {
        let bytes = |size: u32, layers: u32, levels: u32| 2 * 4 * layers * (0..levels).map(|l| (size >> l).pow(2)).sum::<u32>();
        assert_eq!(LEVELS, 9);
        assert_eq!(bytes(SIZE, LAYERS, LEVELS), 6_990_480);
        assert_eq!(bytes(1, 1, 1), 8);
    }
}
