use super::Depth;
use crate::atlas::{mips, LEVELS, SIDE};
use wgpu::*;

pub(super) struct Pages {
    #[cfg(target_arch = "wasm32")]
    texture: Texture,
    view: TextureView,
    sampler: Sampler,
    pub shader: ShaderModule,
}

#[cfg(target_arch = "wasm32")]
impl Drop for Pages {
    fn drop(&mut self) { self.texture.destroy(); }
}

pub(super) fn source(depth: Depth, sky: bool) -> String {
    super::world_source(depth, sky).replace(include_str!("../atlas_default.wgsl"), include_str!("../atlas.wgsl"))
}

impl Pages {
    #[cfg(target_arch = "wasm32")]
    pub fn bytes(&self) -> u64 {
        u64::from(self.texture.size().depth_or_array_layers) * crate::atlas::ATLAS_PAGE_BYTES
    }

    pub fn upload(device: &Device, queue: &Queue, raw: &[impl AsRef<[u8]>], depth: Depth, sky: bool,
                  previous: Option<&Self>) -> Option<Box<Self>> {
        if raw.is_empty() { return None; }
        let size = Extent3d { width: SIDE as u32, height: SIDE as u32, depth_or_array_layers: raw.len() as u32 };
        let texture = device.create_texture(&TextureDescriptor {
            label: Some("material colours"), size, mip_level_count: LEVELS, sample_count: 1,
            dimension: TextureDimension::D2, format: TextureFormat::Rgba8UnormSrgb,
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST, view_formats: &[],
        });
        for (index, bytes) in raw.iter().enumerate() {
            let pixels = mips(bytes.as_ref());
            let mut start = 0;
            let origin = Origin3d { x: 0, y: 0, z: index as u32 };
            for mip_level in 0..LEVELS {
                let side = size.width >> mip_level;
                let end = start + (side * side * 4) as usize;
                queue.write_texture(TexelCopyTextureInfo { texture: &texture, mip_level, origin, aspect: TextureAspect::All },
                    &pixels[start..end], TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(side * 4), rows_per_image: Some(side) },
                    Extent3d { width: side, height: side, depth_or_array_layers: 1 });
                start = end;
            }
        }
        let view = texture.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2Array), ..Default::default() });
        let (sampler, shader) = if let Some(previous) = previous {
            (previous.sampler.clone(), previous.shader.clone())
        } else {
            let sampler = device.create_sampler(&SamplerDescriptor {
                min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, mipmap_filter: FilterMode::Linear, ..Default::default()
            });
            let shader = device.create_shader_module(ShaderModuleDescriptor {
                label: Some("mapped meshes"), source: ShaderSource::Wgsl(source(depth, sky).into()),
            });
            (sampler, shader)
        };
        Some(Box::new(Self {
            #[cfg(target_arch = "wasm32")]
            texture,
            view, sampler, shader,
        }))
    }

    pub fn entries(&self) -> [BindGroupEntry<'_>; 2] {
        [BindGroupEntry { binding: 69, resource: BindingResource::TextureView(&self.view) },
         BindGroupEntry { binding: 70, resource: BindingResource::Sampler(&self.sampler) }]
    }
}

#[cfg(test)]
#[test]
fn mapped_mesh_fragments_add_one_texture_and_one_sampler() {
    use naga::valid::{Capabilities, ValidationFlags, Validator};
    for depth in [Depth::Forward, Depth::Reversed] {
        for sky in [true, false] {
            let code = source(depth, sky);
            let module = naga::front::wgsl::parse_str(&code).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&code)));
            let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
            for name in ["shade", "shadeCut", "shadeSplit", "shadeSplitCut"] {
                let i = module.entry_points.iter().position(|e| e.name == name).unwrap();
                let mut slots = Vec::new();
                let mut textures = 0;
                for (id, variable) in module.global_variables.iter() {
                    if info.get_entry_point(i)[id].is_empty() { continue; }
                    if matches!(&module.types[variable.ty].inner, naga::TypeInner::Image { .. }) { textures += 1; }
                    if let Some(binding) = &variable.binding { slots.push(binding.binding); }
                }
                slots.sort_unstable();
                assert_eq!(textures, 13, "{name}");
                assert_eq!(slots, [0,1,2,3,4,6,7,8,9,10,11,12,17,18,19,22,32,33,34,35,36,37,38,39,69,70], "{name}");
            }
        }
    }
}
