//! Camera-independent fields, lighting and clear-air transport. Each generation
//! stays immutable until its consumers have crossed over to the next one.
use super::{Part, Timer, View, HDR, PARTS};
use crate::Medium;
use wgpu::*;

#[cfg(all(test, not(target_arch = "wasm32")))]
mod readback;
mod schedule;
use schedule::{OpticalState, Schedule};

const SHADER: &str = concat!(
    "@group(0) @binding(4) var smoothly: sampler;\n",
    include_str!("../optics/common.wgsl"),
    include_str!("../optics/sheets.wgsl"),
    include_str!("../optics/volume.wgsl"),
    include_str!("../optics/atmosphere.wgsl"),
    include_str!("../optics/noise.wgsl"),
    include_str!("../optics/environment.wgsl"),
);

struct Image {
    texture: Texture,
    view: TextureView,
    dimension: TextureViewDimension,
    layers: u32,
}

impl Image {
    fn level(&self, mip: u32, layer: u32, dimension: TextureViewDimension) -> TextureView {
        self.texture.create_view(&TextureViewDescriptor {
            dimension: Some(dimension),
            base_mip_level: mip,
            mip_level_count: Some(1),
            base_array_layer: layer,
            array_layer_count: (dimension != TextureViewDimension::D3).then_some(1),
            ..Default::default()
        })
    }

    fn extent(&self, level: u32) -> [u32; 3] {
        let dim = |d: u32| (d >> level).max(1);
        let t = &self.texture;
        [
            dim(t.width()),
            dim(t.height()),
            match self.dimension {
                TextureViewDimension::D3 => dim(t.depth_or_array_layers()),
                _ => self.layers,
            },
        ]
    }
}

fn read(binding: u32, view: &TextureView) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: BindingResource::TextureView(view) }
}

fn sample(binding: u32, sampler: &Sampler) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: BindingResource::Sampler(sampler) }
}

fn buffer(binding: u32, buffer: &Buffer) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: buffer.as_entire_binding() }
}

pub(crate) struct Optics {
    // Drop cached bind groups before their sampled and storage views.
    passes: Option<Passes>,
    pub quality: u32,
    pub bytes: u64,
    uniform: Buffer,
    projection: Option<[Buffer; 2]>,
    irradiance: Buffer,
    clamp: Sampler,
    longitude: Sampler,
    repeat: Sampler,
    shadow: Image,
    environment: Image,
    field: Image,
    body: Image,
    erosion: Image,
    trans: Image,
    multiple: Image,
    sky: Image,
    aerial: Image,
    schedule: Schedule,
}

impl Optics {
    pub fn new(device: &Device, quality: u32) -> Self {
        use TextureViewDimension::{D2Array, D2, D3};
        let full = quality >= 2;
        let fast = quality == 1;
        let rgba = TextureFormat::Rgba8Unorm;
        let state_bytes = size_of::<OpticalState>() as u64;
        let mut bytes = state_bytes + 64;
        let projection = (quality == 2).then(|| {
            bytes += 2 * state_bytes;
            std::array::from_fn(|_| {
                device.create_buffer(&BufferDescriptor {
                    label: Some("frozen shadow projection"),
                    size: state_bytes,
                    mapped_at_creation: false,
                    usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
                })
            })
        });
        let mut image = |label, dimension, format, size: [u32; 3], mips| {
            let [width, height, depth_or_array_layers] = size;
            let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::STORAGE_BINDING | TextureUsages::COPY_DST;
            #[cfg(test)]
            let usage = usage | TextureUsages::COPY_SRC;
            let texture = device.create_texture(&TextureDescriptor {
                label: Some(label),
                size: Extent3d { width, height, depth_or_array_layers },
                dimension: if dimension == D3 { TextureDimension::D3 } else { TextureDimension::D2 },
                mip_level_count: mips,
                sample_count: 1,
                format,
                usage,
                view_formats: &[],
            });
            let view = texture.create_view(&TextureViewDescriptor { dimension: Some(dimension), ..Default::default() });
            let image = Image { texture, view, dimension, layers: depth_or_array_layers };
            for level in 0..mips {
                let [w, h, d] = image.extent(level);
                let n = if dimension == D3 { d } else { depth_or_array_layers };
                bytes += u64::from(w * h * n) * if format == HDR { 8 } else { 4 };
            }
            image
        };
        let sampler = |u, v| {
            device.create_sampler(&SamplerDescriptor {
                address_mode_u: u,
                address_mode_v: v,
                address_mode_w: v,
                min_filter: FilterMode::Linear,
                mag_filter: FilterMode::Linear,
                mipmap_filter: FilterMode::Linear,
                ..Default::default()
            })
        };
        let shadow = image(
            "solar columns",
            D2Array,
            rgba,
            match quality {
                1 => [256, 256, 3],
                2 => [512, 512, 4],
                3 => [1024, 1024, 2],
                _ => [1; 3],
            },
            1,
        );
        let field = if fast {
            Image { texture: shadow.texture.clone(), view: shadow.level(0, 1, D2Array), dimension: D2Array, layers: 1 }
        } else {
            image("cloud coverage", D2Array, rgba, if full { [512, 512, 2] } else { [1; 3] }, if full { 10 } else { 1 })
        };
        let mut this = Self {
            quality,
            projection,
            uniform: device.create_buffer(&BufferDescriptor {
                label: Some("weather"),
                size: state_bytes,
                mapped_at_creation: false,
                usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            }),
            irradiance: device.create_buffer(&BufferDescriptor {
                label: Some("hemisphere"),
                size: 64,
                mapped_at_creation: false,
                usage: BufferUsages::STORAGE | BufferUsages::UNIFORM,
            }),
            clamp: sampler(AddressMode::ClampToEdge, AddressMode::ClampToEdge),
            longitude: sampler(AddressMode::Repeat, AddressMode::ClampToEdge),
            repeat: sampler(AddressMode::Repeat, AddressMode::Repeat),
            shadow,
            field,
            environment: image(
                "sky for reflections",
                D2Array,
                HDR,
                match quality {
                    0 => [1; 3],
                    1 => [128, 64, 1],
                    _ => [256, 128, 2],
                },
                if full { 9 } else { 1 },
            ),
            body: image("cloud body", D3, rgba, if full { [128; 3] } else { [1; 3] }, if full { 8 } else { 1 }),
            erosion: image("cloud erosion", D3, rgba, if full { [32; 3] } else { [1; 3] }, if full { 6 } else { 1 }),
            trans: image("transmittance", D2, HDR, if full { [256, 64, 1] } else { [1; 3] }, 1),
            multiple: image("multiple scattering", D2, HDR, if full { [32, 32, 1] } else { [1; 3] }, 1),
            sky: image("sky view", D2, HDR, if full { [192, 108, 1] } else { [1; 3] }, 1),
            aerial: image("aerial perspective", D3, HDR, if full { [32; 3] } else { [1; 3] }, 1),
            bytes,
            passes: None,
            schedule: Schedule::default(),
        };
        if quality != 0 {
            this.passes = Some(Passes::new(device, &this));
        }
        this
    }

    pub fn fast_terrain(&self) -> Option<(&Texture, u32)> {
        (self.quality == 1).then_some((&self.shadow.texture, 2))
    }

    pub fn entries(&self) -> [BindGroupEntry<'_>; 13] {
        [
            read(12, &self.shadow.view),
            read(19, &self.environment.view),
            sample(37, &self.longitude),
            buffer(38, &self.uniform),
            buffer(39, &self.irradiance),
            read(40, &self.body.view),
            read(41, &self.erosion.view),
            read(42, &self.field.view),
            sample(43, &self.repeat),
            read(44, &self.trans.view),
            read(45, &self.multiple.view),
            read(46, &self.sky.view),
            read(47, &self.aerial.view),
        ]
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn draw(
        &mut self,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        view: &View,
        medium: Option<&Medium>,
        terrain: &super::terrain::Terrain,
        source: [f32; 3],
        timer: Option<&Timer>,
        drawn: &mut [bool; PARTS],
    ) {
        let (Some(m), Some(p)) = (medium, &mut self.passes) else { return };
        let plan =
            self.schedule.prepare(self.quality, view, m, terrain.transform, terrain.receiver_z(view.eye), source);
        queue.write_buffer(&self.uniform, 0, bytemuck::bytes_of(&plan.state));
        let mut run = |part: Part, steps: &[&Step]| {
            for (i, step) in steps.iter().enumerate() {
                drawn[part as usize] = true;
                let mut pass = encoder.begin_compute_pass(&ComputePassDescriptor {
                    label: Some(step.name),
                    timestamp_writes: timer.and_then(|t| t.compute(part, i == 0, i + 1 == steps.len())),
                });
                pass.set_pipeline(&step.pipeline);
                pass.set_bind_group(0, &step.group, &[]);
                let [x, y, z] = step.groups;
                pass.dispatch_workgroups(x, y, z);
            }
        };
        let mut updates = Vec::new();
        if plan.field {
            updates.extend(&p.field);
        }
        if plan.noise {
            updates.extend(&p.noise);
        }
        if plan.air {
            updates.extend(&p.air);
        }
        if plan.sky {
            updates.extend(&p.sky);
        }
        if plan.aerial {
            updates.extend(&p.aerial);
        }
        run(Part::AtmosphereLut, &updates);
        updates.clear();
        for job in plan.shadow.into_iter().flatten() {
            if let Some(projection) = &self.projection {
                queue.write_buffer(&projection[job.slice / 2], 0, bytemuck::bytes_of(&job.projection(plan.state)));
            }
            p.shadow[job.slice].groups[1] = job.groups;
        }
        for job in plan.shadow.into_iter().flatten() {
            updates.push(&p.shadow[job.slice]);
        }
        run(Part::CloudShadow, &updates);
        if let Some(slice) = plan.environment {
            updates.clear();
            updates.extend(&p.environment[slice]);
            run(Part::SkyEnvironment, &updates);
        }
    }
}

struct Step {
    name: &'static str,
    pipeline: ComputePipeline,
    group: BindGroup,
    groups: [u32; 3],
}

struct Passes {
    field: Vec<Step>,
    noise: Vec<Step>,
    air: Vec<Step>,
    sky: Option<Step>,
    aerial: Option<Step>,
    shadow: Vec<Step>,
    environment: Vec<Vec<Step>>,
}

impl Passes {
    fn new(device: &Device, o: &Optics) -> Self {
        use TextureViewDimension::{D2Array, D2, D3};
        let full = o.quality >= 2;
        let module = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("weather optics"),
            source: ShaderSource::Wgsl(SHADER.into()),
        });
        let mut pipelines = std::collections::HashMap::new();
        // Subresource views keep the producer disjoint from any sampled mip or array layer.
        let mut make = |name: &'static str, inputs: &[u32], extra: &[BindGroupEntry], size: [u32; 3]| {
            let pipeline = pipelines
                .entry(name)
                .or_insert_with(|| {
                    device.create_compute_pipeline(&ComputePipelineDescriptor {
                        label: Some(name),
                        layout: None,
                        module: &module,
                        entry_point: Some(name),
                        compilation_options: Default::default(),
                        cache: None,
                    })
                })
                .clone();
            let entries: Vec<_> = o
                .entries()
                .into_iter()
                .chain([sample(4, &o.clamp), buffer(53, &o.irradiance)])
                .filter(|entry| inputs.contains(&entry.binding))
                .chain(extra.iter().cloned())
                .collect();
            let group = device.create_bind_group(&BindGroupDescriptor {
                label: Some(name),
                layout: &pipeline.get_bind_group_layout(0),
                entries: &entries,
            });
            let groups = if extra.iter().any(|entry| entry.binding == 50) {
                size.map(|n| n.div_ceil(4))
            } else {
                [size[0].div_ceil(8), size[1].div_ceil(8), size[2]]
            };
            Step { name, pipeline, group, groups }
        };
        let field_view = |mip| {
            o.field.texture.create_view(&TextureViewDescriptor {
                dimension: Some(D2Array),
                base_mip_level: mip,
                mip_level_count: Some(1),
                base_array_layer: u32::from(!full),
                array_layer_count: Some(if full { 2 } else { 1 }),
                ..Default::default()
            })
        };
        let mut field = vec![make("bakeField", &[38], &[read(51, &field_view(0))], o.field.extent(0))];
        for mip in 1..o.field.texture.mip_level_count() {
            field.push(make(
                "mipField",
                &[43],
                &[read(42, &field_view(mip - 1)), read(51, &field_view(mip))],
                o.field.extent(mip),
            ));
        }
        let mut noise = Vec::new();
        let mut air = Vec::new();
        if full {
            for volume in [&o.body, &o.erosion] {
                let level = |mip| volume.level(mip, 0, D3);
                noise.push(make("bakeNoise", &[38], &[read(50, &level(0))], volume.extent(0)));
                for mip in 1..volume.texture.mip_level_count() {
                    noise.push(make(
                        "mipNoise",
                        &[43],
                        &[read(40, &level(mip - 1)), read(50, &level(mip))],
                        volume.extent(mip),
                    ));
                }
            }
            air.push(make("transmittance", &[38], &[read(48, &o.trans.view)], o.trans.extent(0)));
            air.push(make("multiScatter", &[4, 38, 44], &[read(48, &o.multiple.view)], o.multiple.extent(0)));
        }
        let sky = full.then(|| make("skyView", &[4, 38, 44, 45], &[read(48, &o.sky.view)], o.sky.extent(0)));
        let aerial =
            full.then(|| make("aerialPerspective", &[4, 38, 44, 45], &[read(49, &o.aerial.view)], [32, 32, 1]));
        let shadow = (0..if full { o.shadow.layers } else { 1 })
            .map(|layer| {
                let name = match o.quality {
                    1 => "projectFast",
                    2 if layer < 2 => "projectNear",
                    3 if layer == 0 => "projectNear",
                    _ => "projectFar",
                };
                let view = o.shadow.level(0, layer, D2);
                let side = o.shadow.texture.width();
                if let Some(projection) = &o.projection {
                    make(
                        name,
                        &[40, 42, 43],
                        &[buffer(38, &projection[layer as usize / 2]), read(52, &view)],
                        [side, side, 1],
                    )
                } else {
                    make(
                        name,
                        if full { &[38, 40, 42, 43] } else { &[38, 42, 43] },
                        &[read(52, &view)],
                        [side, side, 1],
                    )
                }
            })
            .collect();
        let environment = (0..o.environment.layers)
            .map(|layer| {
                let target = |level| o.environment.level(level, layer, D2);
                let size = |level| {
                    let [x, y, _] = o.environment.extent(level);
                    [x, y, 1]
                };
                let mut passes = vec![if full {
                    make("environment", &[4, 38, 40, 42, 43, 44, 46], &[read(48, &target(0))], size(0))
                } else {
                    make("fastEnvironment", &[38, 42, 43], &[read(48, &target(0))], size(0))
                }];
                for level in 1..o.environment.texture.mip_level_count() {
                    let prev = o.environment.level(level - 1, layer, D2Array);
                    passes.push(make(
                        "mipEnvironment",
                        &[37],
                        &[read(19, &prev), read(48, &target(level))],
                        size(level),
                    ));
                }
                passes.push(if full {
                    make("integrateIrradiance", &[4, 19, 37, 38, 44, 53], &[], [1; 3])
                } else {
                    make("fastIrradiance", &[19, 37, 38, 53], &[], [1; 3])
                });
                passes
            })
            .collect();
        Self { field, noise, air, sky, aerial, shadow, environment }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn optical_tables_use_webgpu_bindings_and_matching_state() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        let module = naga::front::wgsl::parse_str(SHADER).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        for (name, expected) in [("OpticalState", size_of::<OpticalState>()), ("Hemisphere", 64)] {
            let (_, record) = module.types.iter().find(|(_, t)| t.name.as_deref() == Some(name)).unwrap();
            let naga::TypeInner::Struct { span, .. } = record.inner else { panic!("expected struct") };
            assert_eq!(span as usize, expected);
        }
    }
}
