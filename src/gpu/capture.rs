//! An exclusive exposure on the live renderer. Geometry and immutable material
//! tables stay resident. The view, optical history, probe solve and timer belong
//! to the job until its last submission or cancellation.
#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]

use super::*;
use glam::Vec2;

const SOURCE: &str = include_str!("../capture.wgsl");
const SIZE: Extent3d = Extent3d { width: 1920, height: 1080, depth_or_array_layers: 1 };
const FORMAT: TextureFormat = TextureFormat::Rgba8UnormSrgb;
const PIXELS: u64 = SIZE.width as u64 * SIZE.height as u64;

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Options {
    samples: u32,
    seed: u32,
    sensor_height_m: f32,
    f_number: f32,
}

// A seeded rotation in each Halton dimension. Domain changes elsewhere never
// consume random numbers from the pixel, aperture or solar sequences.
fn halton(mut n: u32, base: u32, seed: u32) -> f32 {
    let mut bits = seed ^ base.wrapping_mul(0x9e37_79b9);
    bits = (bits ^ (bits >> 16)).wrapping_mul(0x7feb_352d);
    bits = (bits ^ (bits >> 15)).wrapping_mul(0x846c_a68b);
    let mut value = f64::from(bits ^ (bits >> 16)) / 4294967296.;
    let mut place = 1.;
    while n > 0 {
        place /= f64::from(base);
        value += place * f64::from(n % base);
        n /= base;
    }
    (value.fract() as f32).min(1. - f32::EPSILON)
}

fn disc(point: Vec2) -> Vec2 {
    let v = point * 2. - Vec2::ONE;
    if v == Vec2::ZERO {
        return v;
    }
    let (radius, angle) = if v.x.abs() > v.y.abs() { (v.x, v.y / v.x) } else { (v.y, 2. - v.x / v.y) };
    Vec2::from_angle(angle * std::f32::consts::FRAC_PI_4) * radius
}

impl Options {
    #[cfg(test)]
    pub(crate) fn new(samples: u32, seed: u32) -> Self {
        Self { samples, seed, sensor_height_m: 0.0088, f_number: 4. }
    }

    fn pair(self, index: u32, x: u32, y: u32) -> Vec2 {
        Vec2::new(halton(index, x, self.seed), halton(index, y, self.seed))
    }

    fn camera(self, index: u32, c: &Camera, size: Extent3d) -> (Vec3, Vec2) {
        let eye = Vec3::from(c.eye);
        let forward = (Vec3::from(c.target) - eye).normalize();
        let right = forward.cross(Vec3::from(c.up)).normalize();
        let up = right.cross(forward);
        let dimensions = Vec2::new(size.width as f32, size.height as f32);
        let delta = self.pair(index, 2, 3) - Vec2::splat(0.5);
        let pixel = Vec2::new(2., -2.) * delta / dimensions;
        let tangent = (0.5 * c.fov_y).tan();
        let focal = self.sensor_height_m / (2. * tangent);
        let aperture = disc(self.pair(index, 5, 7)) * (focal / (2. * self.f_number));
        let shifted = eye + right * aperture.x + up * aperture.y;
        // Correct for the actual representable translation in large worlds.
        let moved = shifted - eye;
        let plane = dimensions * (c.focus * tangent / dimensions.y);
        (shifted, pixel - Vec2::new(moved.dot(right), moved.dot(up)) / plane)
    }
}

/// GPU resources reused by the entire sequence. Only one submission is ever
/// outstanding, so the counter is safe to overwrite after its completion.
pub(crate) struct Shot {
    pub index: u32,
    pub samples: u32,
    pub jitter: f32,
    options: Options,
    output: Texture,
    view: TextureView,
    moments: Buffer,
    counter: Buffer,
    readback: Buffer,
    accumulate: ComputePipeline,
    resolve: RenderPipeline,
    mean: BindGroup,
}

impl Shot {
    fn new(device: &Device, options: Options, size: Extent3d) -> Self {
        let pixels = u64::from(size.width) * u64::from(size.height);
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("capture"),
            source: ShaderSource::Wgsl(SOURCE.into()),
        });
        let accumulate = device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some("accumulate"),
            layout: None,
            module: &shader,
            entry_point: Some("accumulate"),
            compilation_options: Default::default(),
            cache: None,
        });
        let resolve = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("resolveMean"),
            layout: None,
            vertex: VertexState {
                module: &shader,
                entry_point: Some("triangle"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some("resolveMean"),
                targets: &[Some(HDR.into())],
                compilation_options: Default::default(),
            }),
            primitive: PrimitiveState::default(),
            depth_stencil: None,
            multisample: Default::default(),
            multiview: None,
            cache: None,
        });
        let output = device.create_texture(&TextureDescriptor {
            label: Some("capture image"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: FORMAT,
            usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let buffer = |label, size, usage| {
            device.create_buffer(&BufferDescriptor { label: Some(label), size, usage, mapped_at_creation: false })
        };
        let moments = buffer("capture mean and M2", pixels * 16, BufferUsages::STORAGE | BufferUsages::COPY_SRC);
        let counter = buffer("capture counter", 16, BufferUsages::UNIFORM | BufferUsages::COPY_DST);
        let readback = buffer("capture readback", pixels * 4, BufferUsages::MAP_READ | BufferUsages::COPY_DST);
        let mean = device.create_bind_group(&BindGroupDescriptor {
            label: Some("capture mean"),
            layout: &resolve.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: 3, resource: moments.as_entire_binding() },
                BindGroupEntry { binding: 4, resource: counter.as_entire_binding() },
            ],
        });
        Self {
            index: 0,
            samples: options.samples,
            jitter: 0.,
            options,
            view: output.create_view(&Default::default()),
            output,
            moments,
            counter,
            readback,
            accumulate,
            resolve,
            mean,
        }
    }

    pub fn camera(&self, c: &Camera, size: Extent3d) -> (Vec3, Vec2) {
        self.options.camera(self.index, c, size)
    }

    pub fn sun(&self, direction: Vec3) -> Vec3 {
        let point = disc(self.options.pair(self.index, 11, 13)) * 0.00465;
        let (x, y) = direction.any_orthonormal_pair();
        (direction + x * point.x + y * point.y).normalize()
    }

    pub fn accumulate(&self, encoder: &mut CommandEncoder, engine: &Engine, color: &TextureView) {
        self.encode(encoder, &engine.device, engine.timer.as_ref(), color);
    }

    fn encode(&self, encoder: &mut CommandEncoder, device: &Device, timer: Option<&Timer>, color: &TextureView) {
        let size = self.output.size();
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("capture sample"),
            layout: &self.accumulate.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: 0, resource: BindingResource::TextureView(color) },
                BindGroupEntry { binding: 1, resource: self.moments.as_entire_binding() },
                BindGroupEntry { binding: 2, resource: self.counter.as_entire_binding() },
            ],
        });
        let last = self.index == self.samples;
        // The exposure is fixed, so the shot's private timer can use its slot.
        {
            let mut pass = encoder.begin_compute_pass(&ComputePassDescriptor {
                label: Some("accumulate"),
                timestamp_writes: timer.and_then(|t| t.compute(Part::Exposure, true, !last)),
            });
            pass.set_pipeline(&self.accumulate);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(size.width.div_ceil(8), size.height.div_ceil(8), 1);
        }
        if last {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("resolveMean"),
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: color,
                    resolve_target: None,
                    ops: Operations { load: LoadOp::Clear(Color::BLACK), store: StoreOp::Store },
                })],
                depth_stencil_attachment: None,
                occlusion_query_set: None,
                timestamp_writes: timer.and_then(|t| t.pass(Part::Exposure, false, true)),
            });
            pass.set_pipeline(&self.resolve);
            pass.set_bind_group(0, &self.mean, &[]);
            pass.draw(0..3, 0..1);
        }
    }

    pub fn copy(&self, encoder: &mut CommandEncoder) {
        if self.index == self.samples {
            encoder.copy_texture_to_buffer(
                self.output.as_image_copy(),
                TexelCopyBufferInfo {
                    buffer: &self.readback,
                    layout: TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(self.output.width() * 4),
                        rows_per_image: Some(self.output.height()),
                    },
                },
                self.output.size(),
            );
        } else {
            // A four-byte fence. No sample image crosses the device boundary.
            encoder.copy_buffer_to_buffer(&self.moments, 0, &self.readback, 0, 4);
        }
    }
}

impl Drop for Shot {
    fn drop(&mut self) {
        self.output.destroy();
        self.moments.destroy();
        self.counter.destroy();
        self.readback.destroy();
    }
}

#[cfg(any(target_arch = "wasm32", test))]
#[path = "capture_job.rs"]
mod job;
#[cfg(any(target_arch = "wasm32", test))]
pub(crate) use job::Job;

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(target_arch = "wasm32"))]
    include!("capture_native.rs");

    #[cfg(not(target_arch = "wasm32"))]
    mod weather {
        include!("weather_view/native.rs");
    }

    #[test]
    fn accumulation_and_finish_share_a_valid_shader() {
        let module = naga::front::wgsl::parse_str(SOURCE).unwrap();
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::empty())
            .validate(&module)
            .unwrap();
        assert_eq!(module.entry_points.len(), 3);
    }

    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    #[ignore = "needs a GPU"]
    fn two_hdr_samples_give_the_linear_mean_and_luminance_m2() {
        let instance = Instance::default();
        let adapter = pollster::block_on(adapter(&instance, None)).unwrap();
        let (device, queue) = pollster::block_on(request_device(&adapter, false)).unwrap();
        let size = extent(64, 1).unwrap();
        let options = Options { samples: 2, seed: 1, sensor_height_m: 0.0088, f_number: 4. };
        let mut shot = Shot::new(&device, options, size);
        let image = device.create_texture(&TextureDescriptor {
            label: None,
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: HDR,
            usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = image.create_view(&Default::default());
        for level in [1., 3.] {
            shot.index += 1;
            queue.write_buffer(&shot.counter, 0, bytemuck::cast_slice(&[shot.index, size.width]));
            let mut encoder = device.create_command_encoder(&Default::default());
            let clear = Color { r: level, g: level, b: level, a: 1. };
            drop(encoder.begin_render_pass(&RenderPassDescriptor {
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: &view,
                    resolve_target: None,
                    ops: Operations { load: LoadOp::Clear(clear), store: StoreOp::Store },
                })],
                ..Default::default()
            }));
            shot.encode(&mut encoder, &device, None, &view);
            if shot.index == 2 {
                encoder.copy_buffer_to_buffer(&shot.moments, 0, &shot.readback, 0, 16);
                encoder.copy_texture_to_buffer(
                    image.as_image_copy(),
                    TexelCopyBufferInfo {
                        buffer: &shot.readback,
                        layout: TexelCopyBufferLayout { offset: 16, ..Default::default() },
                    },
                    extent(1, 1).unwrap(),
                );
            }
            queue.submit([encoder.finish()]);
        }
        let slice = shot.readback.slice(..24);
        crate::native::map_read(&device, &slice, || Ok(())).unwrap();
        {
            let bytes = slice.get_mapped_range();
            let moments: &[f32] = bytemuck::cast_slice(&bytes[..16]);
            assert!(moments.iter().all(|v| (v - 2.).abs() < 1e-5), "{moments:?}");
            // Half-float 2.0 in all colour channels, opaque alpha.
            assert_eq!(bytemuck::cast_slice::<u8, u16>(&bytes[16..]), &[0x4000, 0x4000, 0x4000, 0x3c00]);
        }
        shot.readback.unmap();
    }

    #[test]
    fn sampling_is_deterministic_and_the_aperture_preserves_focus() {
        let opts = Options { samples: 64, seed: 754, sensor_height_m: 0.024, f_number: 1.4 };
        let camera = Camera {
            eye: [3., 1., 0.],
            target: [3., 1., -5.],
            up: [0., 1., 0.],
            fov_y: 1.,
            focus: 7.,
            near: 0.1,
            far: 500.,
            blur: 0.,
            cutaway: None,
        };
        let half = 7. * 0.5_f32.tan();
        let size = Vec2::new(1920., 1080.);
        for n in 1..=opts.samples {
            let (origin, shift) = opts.camera(n, &camera, SIZE);
            let target = origin.truncate() + shift * size * (half / size.y);
            let pixel = (opts.pair(n, 2, 3) - Vec2::splat(0.5)) * Vec2::new(1., -1.);
            assert!(target.distance(Vec2::new(3., 1.) + pixel * (2. * half / size.y)) < 1e-6);
            assert_eq!(opts.camera(n, &camera, SIZE), (origin, shift));
            assert_ne!(opts.camera(n + 1, &camera, SIZE), (origin, shift));
            assert!(disc(opts.pair(n, 11, 13)).length() <= 1.);
        }
    }
}
