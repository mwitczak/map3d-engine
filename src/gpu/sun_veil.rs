use crate::{Frame, Medium};
use super::source::SUN_VEIL;
use glam::{Mat4, Vec3};
use wgpu::*;

const OPEN_SECONDS: f32 = 0.08;

pub(super) fn project(vp: Mat4, sun: Vec3, strength: f32) -> [f32; 4] {
    if strength <= 0. || sun.z <= 0. { return [0.; 4]; }
    let clip = vp * sun.extend(0.);
    if clip.w <= clip.x.abs().max(clip.y.abs()) { return [0.; 4]; }
    let rows = vp.transpose();
    let x = rows.x_axis.truncate().length();
    let y = rows.y_axis.truncate().length();
    let margin = ((clip.w - clip.x.abs()) / x.hypot(1.)).min((clip.w - clip.y.abs()) / y.hypot(1.));
    let t = (margin / 3_f32.to_radians().sin()).min(1.);
    let edge = t * t * (3. - 2. * t);
    [clip.x / x, -clip.y / y, clip.w, strength * edge]
}

#[derive(Clone, Copy, PartialEq)]
struct Sample {
    seconds: f32,
    eye: Vec3,
    forward: Vec3,
    sun: Vec3,
    fov: f32,
    medium: Option<(u32, u32, f64)>,
}

impl Sample {
    fn step(self, old: Self) -> f32 {
        let dt = self.seconds - old.seconds;
        if self == old { return 0.; }
        let continuous = match (self.medium, old.medium) {
            (Some((seed, index, now)), Some((before, last, then))) =>
                seed == before && index >= last && (0.0..=0.25).contains(&(now - then)),
            (None, None) => true,
            _ => false,
        };
        if !continuous || dt <= 0. || dt > 0.25 || self.fov != old.fov
            || self.eye.distance(old.eye) > 80. || self.forward.dot(old.forward) < 0.94
            || self.sun.distance(old.sun) > 0.02
        {
            return 1.;
        }
        -(-dt / OPEN_SECONDS).exp_m1()
    }
}

struct Reduction {
    pipeline: ComputePipeline,
    group: BindGroup,
}

#[derive(Clone, Copy)]
struct Previous {
    sample: Sample,
    tick: u32,
    range: [f32; 2],
    visible: bool,
}

impl Previous {
    fn advance(self, old: Option<Self>, reset: bool, coupled: bool) -> (f32, bool) {
        let step = old.map_or(1., |prev| self.sample.step(prev.sample));
        let restart = coupled && (reset || step == 1. ||
            old.is_some_and(|prev| self.tick < prev.tick || self.range != prev.range));
        let open = if !self.visible { 0. }
            else if reset || restart || old.is_none_or(|prev| !prev.visible) { 1. }
            else { step };
        (open, restart)
    }
}

pub(super) struct Veil {
    pub state: Buffer,
    last: Option<Previous>,
    reduction: Option<Reduction>,
}

impl Veil {
    pub fn new(device: &Device) -> Self {
        let state = device.create_buffer(&BufferDescriptor {
            label: Some("solar visibility"), size: 16, mapped_at_creation: false,
            usage: BufferUsages::STORAGE | BufferUsages::UNIFORM,
        });
        Self { state, last: None, reduction: None }
    }

    pub fn unbind(&mut self) {
        self.last = None;
        self.reduction = None;
    }

    pub fn follow(&mut self, frame: &Frame, forward: Vec3, sun: Vec3, medium: Option<&Medium>,
                  active: bool, coupled: bool) -> (f32, bool) {
        if !active && !coupled {
            self.last = None;
            return (0., false);
        }
        let camera = &frame.camera;
        let eye = Vec3::from(camera.eye);
        let sample = Sample {
            seconds: frame.seconds, eye, forward,
            sun, fov: camera.fov_y, medium: medium.map(|m| (m.seed, m.sample_index, m.time_s)),
        };
        let current = Previous { sample, tick: frame.tick, range: [camera.near, camera.far], visible: active };
        current.advance(self.last.replace(current), medium.is_some_and(|m| m.reset), coupled)
    }

    pub fn bind(&mut self, device: &Device, camera: &Buffer, color: &TextureView) {
        if self.reduction.is_some() { return; }
        let module = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("solar visibility"),
            source: ShaderSource::Wgsl(SUN_VEIL.into()),
        });
        let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some("solar visibility"), layout: None, module: &module,
            entry_point: Some("measureSun"), compilation_options: Default::default(), cache: None,
        });
        let sampler = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
        });
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("solar visibility"), layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                BindGroupEntry { binding: 1, resource: BindingResource::TextureView(color) },
                BindGroupEntry { binding: 4, resource: BindingResource::Sampler(&sampler) },
                BindGroupEntry { binding: 12, resource: self.state.as_entire_binding() },
            ],
        });
        self.reduction = Some(Reduction { pipeline, group });
    }

    pub fn draw(&self, encoder: &mut CommandEncoder, timestamp_writes: Option<ComputePassTimestampWrites>) {
        let reduction = self.reduction.as_ref().expect("visible sun");
        let mut pass = encoder.begin_compute_pass(&ComputePassDescriptor { label: Some("sun veil"), timestamp_writes });
        pass.set_pipeline(&reduction.pipeline);
        pass.set_bind_group(0, &reduction.group, &[]);
        pass.dispatch_workgroups(1, 1, 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_visible_sun_passes_and_the_frame_edge_is_soft() {
        let eye = Vec3::new(0., -3., 1.);
        let vp = Mat4::perspective_rh(40_f32.to_radians(), 2., 0.01, 500.)
            * Mat4::look_at_rh(eye, eye + Vec3::Y, Vec3::Z);
        let light = |h: f32| Vec3::new(0., h.to_radians().cos(), h.to_radians().sin());
        assert_eq!(project(vp, light(5.), 0.), [0.; 4]);
        for dir in [light(-5.), light(21.), light(175.), Vec3::X] {
            assert_eq!(project(vp, dir, 1.), [0.; 4]);
        }
        let p = project(vp, light(5.), 0.5);
        assert!(p[1] < 0. && p[2] > 0. && p[3] == 0.5);
        assert!((project(vp, light(18.5), 1.)[3] - 0.5).abs() < 0.001);
    }

    #[test]
    fn hold_repeats_and_restart_on_edits_seeks_gaps_and_cuts() {
        let a = Sample { seconds: 1., eye: Vec3::ZERO, forward: Vec3::Y, sun: Vec3::Z,
            fov: 1., medium: Some((7, 42, 1.)) };
        let b = Sample { seconds: 1.08, ..a };
        assert_eq!(a.step(a), 0.);
        assert!((b.step(a) - (1. - (-1_f32).exp())).abs() < 1e-6);
        for c in [Sample { eye: Vec3::X, ..a }, Sample { seconds: 0.98, ..a },
            Sample { seconds: 1.26, ..a }, Sample { forward: Vec3::X, ..b },
            Sample { medium: Some((7, 30, 1.)), ..b }, Sample { medium: Some((7, 43, 0.9)), ..b },
            Sample { medium: None, ..b }] {
            assert_eq!(c.step(a), 1.);
        }
    }

    #[test]
    fn close_view_cuts_also_restart_history_when_the_sun_is_hidden() {
        let sample = Sample { seconds: 1., eye: Vec3::ZERO, forward: Vec3::Y, sun: Vec3::Z, fov: 1., medium: None };
        let old = Previous { sample, tick: 20, range: [0.03, 6000.], visible: false };
        let next = Previous { sample: Sample { seconds: 1.04, eye: Vec3::Y, ..sample }, tick: 21, ..old };
        assert_eq!(next.advance(Some(old), false, true), (0., false));
        assert_eq!(next.advance(Some(old), true, true), (0., true));
        for cut in [Previous { tick: 0, ..next }, Previous { range: [0.1, 200.], ..next },
            Previous { sample: Sample { seconds: 1.3, ..sample }, ..next },
            Previous { sample: Sample { forward: Vec3::X, ..next.sample }, ..next }] {
            assert_eq!(cut.advance(Some(old), false, true), (0., true));
            assert_eq!(cut.advance(Some(old), false, false), (0., false));
        }
        assert_eq!(Previous { visible: true, ..next }.advance(Some(old), false, true), (1., false));
    }

    #[test]
    fn validate_solar_reduction() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        let module = naga::front::wgsl::parse_str(SUN_VEIL).unwrap_or_else(|e| panic!("{}", e.emit_to_string(SUN_VEIL)));
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
    }
}
