use crate::Environment;
use glam::Vec3;
use std::ops::Range;
use wgpu::*;

// One possible drop per 3 × 3 × 5 metre cell, with separate fields for
// rain and snow. Use world coordinates so neighbouring tiles share a sky.
const SIDE: u32 = 20;
const LAYERS: u32 = 12;
const FIELD: u32 = SIDE * SIDE * LAYERS;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Weather {
    surface: [f32; 4],
    fog: [f32; 4],
    drift: [f32; 4],
    field: [u32; 4],
}

impl Weather {
    pub fn new(environment: Option<&Environment>, seconds: f32, background: Vec3,
               seeds: [u32; 2], size: Extent3d) -> Self {
        let air = environment.and_then(|e| e.atmosphere.as_ref());
        let fog = air.map_or(0., |a| a.fog);
        let wind = air.map_or(0., |a| a.wind);
        let cover = air.map_or(0., |a| a.snow_cover);
        let surface = environment.map_or([0.; 4], |e| [e.wetness, cover, e.rain, e.snow]);
        Self {
            surface,
            fog: background.extend(fog * fog / 25.).to_array(),
            drift: [2. / size.width as f32, 2. / size.height as f32, seconds % 4., wind],
            field: [seeds[0], seeds[1], SIDE, LAYERS],
        }
    }

    fn instances(&self) -> Range<u32> {
        let rain = self.surface[2] > 0.;
        let snow = self.surface[3] > 0.;
        match (rain, snow) {
            (false, false) => 0..0,
            (true, false) => 0..FIELD,
            (false, true) => FIELD..2 * FIELD,
            (true, true) => 0..2 * FIELD,
        }
    }
}

pub(crate) struct Precipitation {
    pipeline: RenderPipeline,
    group: BindGroup,
}

impl Precipitation {
    pub fn new(device: &Device, shader: &ShaderModule, camera: &Buffer, format: TextureFormat, samples: u32) -> Self {
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("precipitation"), layout: None,
            vertex: VertexState {
                module: shader, entry_point: Some("fall"), buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(FragmentState {
                module: shader, entry_point: Some("dropColor"),
                compilation_options: Default::default(),
                targets: &[Some(ColorTargetState {
                    format, blend: Some(BlendState::ALPHA_BLENDING), write_mask: ColorWrites::ALL,
                })],
            }),
            primitive: PrimitiveState {
                topology: PrimitiveTopology::TriangleStrip, ..Default::default()
            },
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth32Float, depth_write_enabled: false,
                depth_compare: CompareFunction::Less, stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: MultisampleState { count: samples, ..Default::default() }, multiview: None, cache: None,
        });
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: None, layout: &pipeline.get_bind_group_layout(0),
            entries: &[BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }],
        });
        Self { pipeline, group }
    }

    pub fn draw(&self, pass: &mut RenderPass<'_>, weather: &Weather) {
        let instances = weather.instances();
        if instances.is_empty() { return; }
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.draw(0..4, instances);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Atmosphere, FrameInput};

    #[test]
    fn dry_rain_snow_and_mixed_frames_use_independent_instance_ranges() {
        let input: FrameInput = serde_json::from_str(include_str!("../fixtures/dynamic.json")).unwrap();
        let mut e = input.dynamics.unwrap().environment.unwrap();
        let volume = |environment: Option<&Environment>, seconds| {
            Weather::new(environment, seconds, Vec3::ONE, [2, 3], crate::gpu::extent(256, 128).unwrap())
        };
        let empty = volume(None, 0.);
        assert!(empty.instances().is_empty());
        assert_eq!(empty.surface, [0.; 4]);
        let rain = volume(Some(&e), 1.5);
        assert_eq!(rain.instances(), 0..FIELD);
        assert_eq!(rain.surface, [0.4, 0., 0.2, 0.]);
        assert_eq!(rain.fog[3], 0.);
        e.snow = 0.8;
        e.atmosphere = Some(Atmosphere { wind: 1., snow_cover: 0.9, sun_scale: 0.5, fog: 0.5 });
        let both = volume(Some(&e), 1.5);
        assert_eq!(both.instances(), 0..2 * FIELD);
        assert_eq!(both.surface, [0.4, 0.9, 0.2, 0.8]);
        assert_eq!(both.fog, [1., 1., 1., 0.01]);
        assert_eq!(both.drift, [2. / 256., 2. / 128., 1.5, 1.]);
        assert_eq!(both.field, [2, 3, SIDE, LAYERS]);
        assert_eq!(bytemuck::bytes_of(&both), bytemuck::bytes_of(&volume(Some(&e), 5.5)));
        e.rain = 0.;
        assert_eq!(volume(Some(&e), 0.).instances(), FIELD..2 * FIELD);
        e.snow = 0.;
        let damp = volume(Some(&e), f32::MAX);
        assert!(damp.instances().is_empty() && damp.drift[2].is_finite());
        assert_eq!(damp.surface, [0.4, 0.9, 0., 0.]);
    }
}
