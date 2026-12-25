use super::{attachment, Inputs, HDR};
use crate::{Environment, RenderEffects};
use glam::{Vec2, Vec3};
use std::borrow::Cow;
use wgpu::*;

/// Haze that full rain and full snow add, per metre.
const RAIN_HAZE: f32 = 0.004;
const SNOW_HAZE: f32 = 0.003;
/// Width of the cloud pattern in metres. The shader holds the same number.
const PATTERN: f32 = 760.;
/// Skylight of a flash of full strength straight above, and the distance in metres at which half of it is left.
const FLASH: Vec3 = Vec3::new(0.5, 0.6, 0.85);
const FLASH_REACH: f32 = 1500.;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct Settings {
    light: [f32; 4],
    form: [f32; 4],
    storm: [f32; 4],
}

impl Settings {
    /// Nothing when the frame has neither light in the air nor clouds to draw. `sunny` and `lamps` tell what shines.
    pub fn new(effects: &RenderEffects, environment: Option<&Environment>, target: Vec3, sunny: bool, lamps: bool) -> Option<Self> {
        let shafts = effects.volumetrics.as_ref().filter(|v| (sunny && v.sun > 0.) || (lamps && v.lights > 0.));
        let deck = environment.and_then(|e| e.clouds.as_ref()).filter(|_| effects.sky > 0.);
        if shafts.is_none() && deck.is_none() { return None; }
        let fall = environment.map_or(0., |e| RAIN_HAZE * e.rain + SNOW_HAZE * e.snow);
        let at = deck.and_then(|d| d.flash_at).map_or(Vec2::new(target.x, target.y), Vec2::from);
        let switch = |on| f32::from(u8::from(on));
        Some(Self {
            light: shafts.map_or([0., 0., 0., 1.], |v| [v.sun, v.lights, v.density + fall, v.range]),
            form: [shafts.map_or(0., |v| v.anisotropy), switch(shafts.is_some()), switch(deck.is_some()), 0.],
            storm: deck.map_or([0.; 4], |d| [d.storm, d.flash, at.x, at.y]),
        })
    }

    pub fn air(&self) -> bool { self.form[1] > 0. }

    pub fn clouds(&self) -> bool { self.form[2] > 0. }
}

/// How far the clouds of the frame have moved in pattern widths, and their cover. Reflections and
/// shadows on the ground follow both. Nothing without a deck.
pub(super) fn pattern(environment: Option<&Environment>) -> Option<(Option<f32>, f32)> {
    environment?.clouds.as_ref().map(|d| (d.drift.map(|metres| metres / PATTERN), d.cover))
}

/// Skylight that lightning adds to the scene around the target.
pub(super) fn flash(environment: Option<&Environment>, target: Vec3) -> Vec3 {
    let Some(deck) = environment.and_then(|e| e.clouds.as_ref()) else { return Vec3::ZERO };
    let away = deck.flash_at.map_or(0., |at| Vec2::from(at).distance(Vec2::new(target.x, target.y)));
    FLASH * deck.flash / (1. + (away / FLASH_REACH).powi(2))
}

fn half(size: Extent3d) -> Extent3d {
    Extent3d { width: size.width.div_ceil(2), height: size.height.div_ceil(2), ..size }
}

/// Only the depth of the scene has several samples. The shadow maps have one.
fn source(samples: u32) -> Cow<'static, str> {
    const SOURCE: &str = concat!(include_str!("../world.wgsl"), include_str!("../detail.wgsl"), include_str!("../gi_probes.wgsl"),
        include_str!("../volumetrics.wgsl"), include_str!("../clouds.wgsl"));
    if samples == 1 { SOURCE.into() }
    else { SOURCE.replace("sceneDepth: texture_depth_2d", "sceneDepth: texture_depth_multisampled_2d").into() }
}

/// Light in the air and a deck of clouds, both drawn at half the output size and laid over the scene.
pub(super) struct Volumetrics {
    air: RenderPipeline,
    clouds: RenderPipeline,
    compose: RenderPipeline,
    settings: Buffer,
}

pub(super) struct Targets {
    air: TextureView,
    clouds: TextureView,
    groups: [BindGroup; 3],
}

impl Volumetrics {
    pub fn new(device: &Device, samples: u32) -> Self {
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("volumetrics"), source: ShaderSource::Wgsl(source(samples)),
        });
        let constants = [("depthSamples".into(), f64::from(samples))].into();
        let pass = |name, blend| device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some(name), layout: None,
            vertex: VertexState {
                module: &shader, entry_point: Some("horizon"), buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(FragmentState {
                module: &shader, entry_point: Some(name),
                targets: &[Some(ColorTargetState { format: HDR, blend, write_mask: ColorWrites::ALL })],
                compilation_options: PipelineCompilationOptions { constants: &constants, ..Default::default() },
            }),
            primitive: PrimitiveState::default(), depth_stencil: None,
            multisample: Default::default(), multiview: None, cache: None,
        });
        let over = BlendState {
            color: BlendComponent { src_factor: BlendFactor::One, dst_factor: BlendFactor::SrcAlpha, operation: BlendOperation::Add },
            alpha: BlendComponent { src_factor: BlendFactor::Zero, dst_factor: BlendFactor::One, operation: BlendOperation::Add },
        };
        Self {
            air: pass("lightAir", None), clouds: pass("lightClouds", None), compose: pass("composeAir", Some(over)),
            settings: device.create_buffer(&BufferDescriptor {
                label: Some("volumetrics"), size: size_of::<Settings>() as u64, mapped_at_creation: false,
                usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            }),
        }
    }

    pub fn write(&self, queue: &Queue, settings: &Settings) {
        queue.write_buffer(&self.settings, 0, bytemuck::bytes_of(settings));
    }

    pub fn targets(&self, device: &Device, size: Extent3d, world: Inputs, [far, near, spot, _]: [&TextureView; 4],
                   depth: &TextureView) -> Targets {
        let [air, clouds] = [(); 2].map(|()| attachment(device, half(size), HDR, 1));
        let comparison = device.create_sampler(&SamplerDescriptor {
            compare: Some(CompareFunction::LessEqual),
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
        });
        // Automatic layouts hold only the bindings that a pass reads.
        let group = |pipeline: &RenderPipeline, own: &[(u32, BindingResource)]| {
            let shared = [(0, world.camera.as_entire_binding()), (13, BindingResource::TextureView(depth)),
                (14, self.settings.as_entire_binding())];
            let entries: Vec<_> = shared.iter().chain(own)
                .map(|(binding, resource)| BindGroupEntry { binding: *binding, resource: resource.clone() }).collect();
            device.create_bind_group(&BindGroupDescriptor {
                label: Some("volumetrics"), layout: &pipeline.get_bind_group_layout(0), entries: &entries,
            })
        };
        let view = BindingResource::TextureView;
        let groups = [
            group(&self.air, &[(1, view(far)), (2, BindingResource::Sampler(&comparison)), (7, world.lights.as_entire_binding()),
                (8, world.light_cells.as_entire_binding()), (9, view(near)), (10, view(spot))]),
            group(&self.clouds, &[]),
            group(&self.compose, &[(15, view(&air)), (16, view(&clouds))]),
        ];
        Targets { air, clouds, groups }
    }

    fn pass(encoder: &mut CommandEncoder, pipeline: &RenderPipeline, group: &BindGroup, view: &TextureView,
            load: LoadOp<Color>, timestamp_writes: Option<RenderPassTimestampWrites>) {
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("volumetrics"), color_attachments: &[Some(RenderPassColorAttachment {
                view, resolve_target: None, ops: Operations { load, store: StoreOp::Store },
            })],
            depth_stencil_attachment: None, timestamp_writes, occlusion_query_set: None,
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, group, &[]);
        pass.draw(0..3, 0..1);
    }

    pub fn draw_clouds(&self, encoder: &mut CommandEncoder, t: &Targets, times: Option<RenderPassTimestampWrites>) {
        Self::pass(encoder, &self.clouds, &t.groups[1], &t.clouds, LoadOp::Clear(Color::TRANSPARENT), times);
    }

    /// Light the air if the frame asks for it, then lay everything over the scene in `color`.
    pub fn draw<'a>(&self, encoder: &mut CommandEncoder, t: &Targets, color: &TextureView, air: bool,
                    timing: impl Fn(bool, bool) -> Option<RenderPassTimestampWrites<'a>>) {
        if air { Self::pass(encoder, &self.air, &t.groups[0], &t.air, LoadOp::Clear(Color::TRANSPARENT), timing(true, false)); }
        Self::pass(encoder, &self.compose, &t.groups[2], color, LoadOp::Load, timing(!air, true));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn environment(clouds: serde_json::Value) -> Environment {
        let input: crate::FrameInput = serde_json::from_str(include_str!("../../fixtures/dynamic.json")).unwrap();
        let mut e = input.dynamics.unwrap().environment.unwrap();
        e.clouds = serde_json::from_value(clouds).unwrap();
        e
    }

    fn effects(value: serde_json::Value) -> RenderEffects { serde_json::from_value(value).unwrap() }

    const TARGET: Vec3 = Vec3::new(30., -40., 5.);

    #[test]
    fn frames_without_the_options_or_without_light_need_no_passes() {
        let (dry, deck) = (environment(json!(null)), environment(json!({})));
        let plain = effects(json!({"sky": 1, "clouds": 1, "cloudDepth": 1, "fogGlow": 1}));
        assert_eq!(Settings::new(&plain, None, TARGET, true, true), None);
        assert_eq!(Settings::new(&plain, Some(&dry), TARGET, true, true), None);
        assert_eq!(pattern(Some(&dry)), None);
        assert_eq!(flash(Some(&dry), TARGET), Vec3::ZERO);
        assert_eq!(Settings::new(&effects(json!({})), Some(&deck), TARGET, true, true), None, "clouds need a sky");
        let shafts = effects(json!({"volumetrics": {}}));
        assert_eq!(Settings::new(&shafts, None, TARGET, false, false), None, "nothing shines");
        assert!(Settings::new(&shafts, None, TARGET, true, false).unwrap().air());
        assert!(Settings::new(&shafts, None, TARGET, false, true).unwrap().air());
        let lamps = effects(json!({"volumetrics": {"sun": 0}}));
        assert_eq!(Settings::new(&lamps, None, TARGET, true, false), None);
        let sun = effects(json!({"volumetrics": {"lights": 0}}));
        assert_eq!(Settings::new(&sun, None, TARGET, false, true), None);
    }

    #[test]
    fn settings_hold_the_options_and_the_haze_of_rain_and_snow() {
        let mut e = environment(json!({"storm": 0.7, "flash": 0.4, "flashAt": [900, -300]}));
        (e.rain, e.snow) = (0.5, 1.);
        let fx = effects(json!({"sky": 1, "volumetrics": {"sun": 2, "lights": 0.5, "density": 0.01, "anisotropy": 0.3, "range": 90}}));
        let both = Settings::new(&fx, Some(&e), TARGET, true, true).unwrap();
        assert_eq!(both.light, [2., 0.5, 0.01 + (0.5 * RAIN_HAZE + SNOW_HAZE), 90.]);
        assert_eq!(both.form, [0.3, 1., 1., 0.]);
        assert_eq!(both.storm, [0.7, 0.4, 900., -300.]);
        let deck = Settings::new(&effects(json!({"sky": 0.5})), Some(&e), TARGET, true, true).unwrap();
        assert!(deck.clouds() && !deck.air());
        e.clouds.as_mut().unwrap().flash_at = None;
        assert_eq!(Settings::new(&fx, Some(&e), TARGET, true, true).unwrap().storm[2..], [30., -40.]);
    }

    #[test]
    fn the_deck_moves_the_shared_pattern_and_a_far_flash_is_dim() {
        assert_eq!(pattern(Some(&environment(json!({"cover": 0.3})))), Some((None, 0.3)));
        assert_eq!(pattern(Some(&environment(json!({"drift": 1520})))), Some((Some(2.), 0.6)));
        assert!(include_str!("../world.wgsl").contains(&format!("at / {PATTERN:.1} + vec2f(drift")));
        let light = |clouds| flash(Some(&environment(clouds)), TARGET);
        assert_eq!(light(json!({})), Vec3::ZERO);
        assert_eq!(light(json!({"flash": 1})), FLASH);
        assert!((light(json!({"flash": 1, "flashAt": [30. + FLASH_REACH, -40.]})) - 0.5 * FLASH).length() < 1e-5);
    }

    #[test]
    fn the_shaders_are_valid_and_match_the_uploaded_settings() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        for samples in [1, 4] {
            let source = source(samples);
            assert_eq!(source.matches("texture_depth_multisampled_2d").count(), usize::from(samples == 4));
            let module = naga::front::wgsl::parse_str(&source).unwrap();
            let span = module.types.iter().find_map(|(_, ty)| match &ty.inner {
                naga::TypeInner::Struct { span, .. } if ty.name.as_deref() == Some("Volume") => Some(*span),
                _ => None,
            });
            assert_eq!(span, Some(size_of::<Settings>() as u32));
            Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        }
    }

    #[test]
    fn beams_in_the_air_have_the_shape_of_those_on_surfaces() {
        let shape = |text: &str| ["smoothstep(0.22, 0.81, l.z)", "smoothstep(0.76, 0.95, dot(-l, lamp.forward.xyz))"].map(|s| text.contains(s));
        assert_eq!(shape(include_str!("../world.wgsl")), [true; 2]);
        assert_eq!(shape(include_str!("../volumetrics.wgsl")), [true; 2]);
    }
}
