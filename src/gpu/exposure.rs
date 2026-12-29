use super::HDR;
use crate::AutoExposure;
use wgpu::*;

const RANGE: [f32; 2] = [-10., 6.];
const KEY: f32 = 0.18;
const GAP: f32 = 2.;
const STRIDE: u32 = 4;
const GROUP: u32 = 8 * STRIDE;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Settings {
    range: [f32; 4],
    aim: [f32; 4],
}

fn step(last: Option<f32>, seconds: f32, speed: f32) -> f32 {
    match last.map(|last| seconds - last) {
        Some(passed) if (0.0..=GAP).contains(&passed) => (1. - (-2. * speed * passed).exp()).min(0.999),
        _ => 1.,
    }
}

fn settings(options: &AutoExposure, step: f32) -> Settings {
    Settings {
        range: [RANGE[0], RANGE[1], options.low, options.high],
        aim: [KEY.log2() + options.compensation, options.min_ev, options.max_ev, step],
    }
}

pub(super) struct Meter {
    measure: ComputePipeline,
    adapt: ComputePipeline,
    settings: Buffer,
    bins: Buffer,
    pub correction: Buffer,
    adapting: BindGroup,
    last: Option<f32>,
    bounds: Option<[f32; 2]>,
}

impl Meter {
    pub fn new(device: &Device, correction: Buffer) -> Self {
        let shader = device.create_shader_module(include_wgsl!("../exposure.wgsl"));
        let pipeline = |name| device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some(name), layout: None, module: &shader, entry_point: Some(name),
            compilation_options: Default::default(), cache: None,
        });
        let buffer = |label, size, usage| device.create_buffer(&BufferDescriptor {
            label: Some(label), size, usage, mapped_at_creation: false,
        });
        let (measure, adapt) = (pipeline("measure"), pipeline("adapt"));
        let settings = buffer("exposure settings", size_of::<Settings>() as u64, BufferUsages::UNIFORM | BufferUsages::COPY_DST);
        let bins = buffer("exposure bins", 256 * 4, BufferUsages::STORAGE);
        let adapting = device.create_bind_group(&BindGroupDescriptor {
            label: Some("exposure"), layout: &adapt.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: 0, resource: settings.as_entire_binding() },
                BindGroupEntry { binding: 2, resource: bins.as_entire_binding() },
                BindGroupEntry { binding: 3, resource: correction.as_entire_binding() },
            ],
        });
        Self { measure, adapt, settings, bins, correction, adapting, last: None, bounds: None }
    }

    pub fn restart(&mut self) {
        self.last = None;
        self.bounds = None;
    }

    pub fn source(&self, device: &Device, color: &TextureView) -> BindGroup {
        device.create_bind_group(&BindGroupDescriptor {
            label: Some("exposure"), layout: &self.measure.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: 0, resource: self.settings.as_entire_binding() },
                BindGroupEntry { binding: 1, resource: BindingResource::TextureView(color) },
                BindGroupEntry { binding: 2, resource: self.bins.as_entire_binding() },
            ],
        })
    }

    pub fn follow(&mut self, queue: &Queue, options: &AutoExposure, seconds: f32) -> bool {
        let s = step(self.last, seconds, options.speed);
        let bounds = [options.min_ev, options.max_ev];
        if s == 0. && self.bounds == Some(bounds) {
            self.last = Some(seconds);
            return false;
        }
        let settings = settings(options, s);
        queue.write_buffer(&self.settings, 0, bytemuck::bytes_of(&settings));
        self.last = Some(seconds);
        self.bounds = Some(bounds);
        true
    }

    pub fn draw(&self, encoder: &mut CommandEncoder, source: &BindGroup, size: Extent3d,
                timestamp_writes: Option<ComputePassTimestampWrites>) {
        let mut pass = encoder.begin_compute_pass(&ComputePassDescriptor { label: Some("exposure"), timestamp_writes });
        pass.set_pipeline(&self.measure);
        pass.set_bind_group(0, source, &[]);
        pass.dispatch_workgroups(size.width.div_ceil(GROUP), size.height.div_ceil(GROUP), 1);
        pass.set_pipeline(&self.adapt);
        pass.set_bind_group(0, &self.adapting, &[]);
        pass.dispatch_workgroups(1, 1, 1);
    }
}

pub(super) fn correction(device: &Device) -> Buffer {
    device.create_buffer(&BufferDescriptor {
        label: Some("exposure"), size: 16, usage: BufferUsages::STORAGE, mapped_at_creation: false,
    })
}

const _: () = assert!(matches!(HDR, TextureFormat::Rgba16Float), "the shader leaves out what this format cannot hold");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_picture_starts_at_once_and_a_repeated_one_stays() {
        assert_eq!(step(None, 5., 1.), 1.);
        assert_eq!(step(Some(5.), 4., 1.), 1., "back in time");
        assert_eq!(step(Some(5.), 9., 1.), 1., "a long gap");
        assert_eq!(step(Some(5.), 5., 1.), 0.);
        assert_eq!(step(Some(5.), 5.5, 0.), 0., "no speed holds the first picture");
        assert!(step(Some(0.), 2., 20.) < 1.);
    }

    fn followed(rate: f32, speed: f32, seconds: f32, wanted: impl Fn(f32) -> f32) -> Vec<f32> {
        let (mut first, mut shown) = (0f32, 0f32);
        (1..=(seconds * rate) as u32).map(|i| {
            let step = step(Some((i - 1) as f32 / rate), i as f32 / rate, speed);
            first += step * (wanted(i as f32 / rate) - first).clamp(-1.5, 1.5);
            shown += step * (first - shown);
            shown
        }).collect()
    }

    #[test]
    fn the_correction_does_not_depend_on_the_frame_rate_and_ignores_a_flash() {
        assert!(include_str!("../exposure.wgsl").contains("const PULL = 1.5;"));
        let (slow, fast) = (followed(30., 1.5, 6., |_| 2.), followed(120., 1.5, 6., |_| 2.));
        assert!((slow[29] - fast[119]).abs() < 0.05, "{} {}", slow[29], fast[119]);
        assert!(slow.iter().chain(&fast).all(|v| (0.0..=2.0).contains(v)) && slow.last().unwrap() > &1.99);
        let flash = followed(60., 1.5, 3., |t| if t < 0.12 { -5. } else { 0. });
        assert!(flash.iter().all(|v| v.abs() < 0.25), "{flash:?}");
    }

    #[test]
    fn settings_hold_the_limits_and_the_compensated_key() {
        let options: AutoExposure = serde_json::from_str(r#"{"compensation": 1, "minEv": -3}"#).unwrap();
        let Settings { range, aim } = settings(&options, 0.25);
        assert_eq!(range, [-10., 6., 0.1, 0.9]);
        assert!((aim[0] - 0.36f32.log2()).abs() < 1e-6);
        assert_eq!(aim[1..], [-3., 2., 0.25]);
        assert_eq!(size_of::<Settings>(), 32);
    }

    #[test]
    fn the_stride_matches_the_shader() {
        assert!(include_str!("../exposure.wgsl").contains(&format!("const STRIDE = {STRIDE}u;")));
    }
}
