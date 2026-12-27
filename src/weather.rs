use crate::Environment;
use glam::Vec3;
use std::ops::Range;
use crate::{gpu::Optics, indirect};
use wgpu::*;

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
    layer: [f32; 4],
    seasons: [f32; 4],
}

impl Weather {
    pub fn new(environment: Option<&Environment>, seconds: f32, background: Vec3,
               seeds: [u32; 2], size: Extent3d, density: f32) -> Self {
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
            layer: environment.and_then(|e| e.height_fog.as_ref())
                .map_or([0., 0., density.round(), 0.], |f| [f.base, 1. / f.scale, density.round(), f.haze]),
            seasons: environment.and_then(|e| e.seasons.as_ref())
                .map_or([0.; 4], |s| [s.spring, s.summer, s.autumn, s.winter]),
        }
    }

    /// The V1 height layer is absent in V2. Reuse its first two lanes
    /// so the shadow casters and the colour pass see the same velocity.
    pub fn wind(&mut self, velocity: [f32;2]) { self.layer[..2].copy_from_slice(&velocity); }

    /// Wetness, snow cover and the weight of each season.
    pub fn cover(&self) -> [f32; 6] {
        let ([wet, snow, ..], [a, b, c, d]) = (self.surface, self.seasons);
        [wet, snow, a, b, c, d]
    }

    pub fn scale_pixels(&mut self, [x, y]: [f32; 2]) {
        self.drift[0] = x;
        self.drift[1] = y;
    }

    /// Standing water and ice. Puddles dry up with the ground around them.
    pub fn ground(environment: Option<&Environment>) -> [f32; 2] {
        environment.map_or([0.; 2], |e| [e.puddles * (5. * e.wetness).min(1.), e.ice_cover])
    }

    /// Whether anything lies on the ground: a film of water, puddles, snow or ice.
    pub fn settles(environment: &Environment) -> bool {
        environment.wetness > 0. || environment.ice_cover > 0. || environment.atmosphere.as_ref().is_some_and(|a| a.snow_cover > 0.)
    }

    /// Whether rain or snow falls in the frame.
    pub fn falls(&self) -> bool { !self.instances().is_empty() }

    pub(crate) fn instances(&self) -> Range<u32> {
        let rain = self.surface[2] > 0.;
        let snow = self.surface[3] > 0.;
        let field = FIELD * self.layer[2] as u32;
        match (rain, snow) {
            (false, false) => 0..0,
            (true, false) => 0..field,
            (false, true) => field..2 * field,
            (true, true) => 0..2 * field,
        }
    }
}

pub(crate) struct Air {
    sky: Layer,
    precipitation: Layer,
}

struct Layer {
    pipeline: RenderPipeline,
    group: BindGroup,
}

fn group(device: &Device, pipeline: &RenderPipeline, camera: &Buffer, shelter: Option<&TextureView>, optics: &Optics) -> BindGroup {
    let linear = device.create_sampler(&SamplerDescriptor {
        min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
    });
    device.create_bind_group(&BindGroupDescriptor {
        label: None, layout: &pipeline.get_bind_group_layout(0),
        entries: &[BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
            BindGroupEntry { binding: 4, resource: BindingResource::Sampler(&linear) }].into_iter()
            .chain(optics.entries().into_iter().filter(|e| if shelter.is_some() {
                matches!(e.binding, 12 | 38 | 39)
            } else {
                matches!(e.binding, 12 | 19 | 37 | 38 | 39 | 42 | 43)
            }))
            .chain(shelter.map(|map| BindGroupEntry { binding: 11, resource: BindingResource::TextureView(map) }))
            .collect::<Vec<_>>(),
    })
}

impl Air {
    pub fn new(device: &Device, shader: &ShaderModule, camera: &Buffer, shelter: &TextureView, format: TextureFormat, samples: u32, split: bool, optics: &Optics) -> Self {
        let color = ColorTargetState {
            format, blend: Some(BlendState::ALPHA_BLENDING), write_mask: ColorWrites::ALL,
        };
        let surface = ColorTargetState {
            format: indirect::SURFACE, write_mask: ColorWrites::COLOR, ..color.clone()
        };
        let layer = |vertex, fragment, compare| {
            // Only the falling particles use alpha as opacity. The sky can
            // carry the solar disc in alpha without blending it into RGB.
            let mut output = color.clone();
            if vertex == "horizon" { output.blend = None; }
            let targets = [Some(output), Some(surface.clone())];
            let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some(vertex), layout: None,
                vertex: VertexState {
                    module: shader, entry_point: Some(vertex), buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(FragmentState {
                    module: shader, entry_point: Some(fragment),
                    compilation_options: Default::default(),
                    targets: &targets[..1 + usize::from(split)],
                }),
                primitive: PrimitiveState {
                    topology: PrimitiveTopology::TriangleStrip, ..Default::default()
                },
                depth_stencil: Some(DepthStencilState {
                    format: TextureFormat::Depth32Float, depth_write_enabled: false,
                    depth_compare: compare, stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: MultisampleState { count: samples, ..Default::default() }, multiview: None, cache: None,
            });
            let group = group(device, &pipeline, camera, (vertex == "fall").then_some(shelter), optics);
            Layer { pipeline, group }
        };
        Self {
            sky: layer("horizon", if split { "skySplit" } else { "skyColor" }, CompareFunction::LessEqual),
            precipitation: layer("fall", if split { "dropSplit" } else { "dropColor" }, CompareFunction::Less),
        }
    }

    /// Point the precipitation at a new map of what covers the ground.
    pub fn bind(&mut self, device: &Device, camera: &Buffer, shelter: &TextureView, optics: &Optics) {
        self.sky.group = group(device, &self.sky.pipeline, camera, None, optics);
        self.precipitation.group = group(device, &self.precipitation.pipeline, camera, Some(shelter), optics);
    }

    pub fn draw_sky(&self, pass: &mut RenderPass<'_>) {
        pass.set_pipeline(&self.sky.pipeline);
        pass.set_bind_group(0, &self.sky.group, &[]);
        pass.draw(0..3, 0..1);
    }

    pub fn draw_precipitation(&self, pass: &mut RenderPass<'_>, weather: &Weather) {
        let instances = weather.instances();
        if instances.is_empty() { return; }
        pass.set_pipeline(&self.precipitation.pipeline);
        pass.set_bind_group(0, &self.precipitation.group, &[]);
        pass.draw(0..4, instances);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Atmosphere, FrameInput};

    #[test]
    fn puddles_need_wet_ground_and_ice_does_not() {
        let input: FrameInput = serde_json::from_str(include_str!("../fixtures/dynamic.json")).unwrap();
        let mut e = input.dynamics.unwrap().environment.unwrap();
        assert_eq!(Weather::ground(Some(&e)), [0.; 2], "both are off by default");
        assert_eq!(Weather::ground(None), [0.; 2]);
        (e.puddles, e.ice_cover, e.wetness) = (0.8, 0.5, 1.);
        assert_eq!(Weather::ground(Some(&e)), [0.8, 0.5]);
        e.wetness = 0.1;
        assert_eq!(Weather::ground(Some(&e)), [0.4, 0.5]);
        e.wetness = 0.;
        assert_eq!(Weather::ground(Some(&e)), [0., 0.5]);
    }

    #[test]
    fn dry_rain_snow_and_mixed_frames_use_independent_instance_ranges() {
        let input: FrameInput = serde_json::from_str(include_str!("../fixtures/dynamic.json")).unwrap();
        let mut e = input.dynamics.unwrap().environment.unwrap();
        let volume = |environment: Option<&Environment>, seconds| {
            Weather::new(environment, seconds, Vec3::ONE, [2, 3], crate::gpu::extent(256, 128).unwrap(), 1.)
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
