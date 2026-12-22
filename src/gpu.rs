use crate::{geometry::Vertex, tiles::TileStore, Camera, Frame, FrameDynamics, Result, Scene};
use crate::lighting::{self, Light, LIGHTS};
use crate::weather::{Precipitation, Weather};
use glam::{Mat4, Vec3};
use wgpu::*;

pub(crate) struct Engine {
    pub device: Device,
    pub queue: Queue,
    pipeline: RenderPipeline,
    camera: Buffer,
    group: BindGroup,
    shadow: RenderPipeline,
    precipitation: Precipitation,
    shadow_group: BindGroup,
    shadow_map: TextureView,
    lens: RenderPipeline,
    targets: Targets,
    samples: u32,
    pub size: Extent3d,
    scene: Option<TileStore<TileBuffer>>,
    actors: Vec<Vertex>,
    moving_lights: Vec<Light>,
    moving: Buffer,
}

const SHADOW: u32 = 1536;
const HDR: TextureFormat = TextureFormat::Rgba16Float;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct View {
    vp: [f32; 16],
    light_vp: [f32; 16],
    eye: [f32; 4],
    sun: [f32; 4],
    lens: [f32; 4],
    cutaway: [f32; 4],
    direct: [f32; 4],
    ambient: [f32; 4],
    lights: [Light; LIGHTS],
    weather: Weather,
}

struct Targets {
    depth: TextureView,
    hdr: TextureView,
    multisampled: Option<TextureView>,
    group: BindGroup,
}

impl Targets {
    fn new(device: &Device, size: Extent3d, lens: &RenderPipeline, camera: &Buffer, samples: u32) -> Self {
        let depth = attachment(device, size, TextureFormat::Depth32Float, samples);
        let hdr = attachment(device, size, HDR, 1);
        let multisampled = (samples > 1).then(|| attachment(device, size, HDR, samples));
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("lens"), layout: &lens.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                BindGroupEntry { binding: 1, resource: BindingResource::TextureView(&hdr) },
                BindGroupEntry { binding: 2, resource: BindingResource::TextureView(&depth) },
            ],
        });
        Self { depth, hdr, multisampled, group }
    }
}

fn attachment(device: &Device, size: Extent3d, format: TextureFormat, samples: u32) -> TextureView {
    device.create_texture(&TextureDescriptor {
        label: None, size, mip_level_count: 1, sample_count: samples,
        dimension: TextureDimension::D2, format,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING, view_formats: &[],
    }).create_view(&Default::default())
}

fn dynamic(device: &Device, size: u64) -> Buffer {
    device.create_buffer(&BufferDescriptor {
        label: Some("actors"), size, mapped_at_creation: false,
        usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
    })
}

// A staged or resident tile has one owner. On the web, dropping the wgpu
// handle alone leaves the allocation to JavaScript garbage collection.
pub(crate) struct TileBuffer(Buffer);

#[cfg(target_arch = "wasm32")]
impl Drop for TileBuffer {
    fn drop(&mut self) {
        self.0.destroy();
    }
}

fn upload_tile(device: &Device, queue: &Queue, vertices: Vec<Vertex>) -> Result<TileBuffer> {
    let bytes = bytemuck::cast_slice(&vertices);
    if bytes.len() as u64 > device.limits().max_buffer_size {
        return Err("tile exceeds GPU buffer limit".into());
    }
    let buffer = device.create_buffer(&BufferDescriptor {
        label: Some("tile"), size: (bytes.len() as u64).max(4), mapped_at_creation: false,
        usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
    });
    if !bytes.is_empty() { queue.write_buffer(&buffer, 0, bytes); }
    Ok(TileBuffer(buffer))
}

fn cutaway(c: &Camera) -> Result<[f32; 4]> {
    let Some(area) = &c.cutaway else { return Ok([0.; 4]); };
    let center = Vec3::from(area.center);
    if !center.is_finite() || !area.radius.is_finite() || area.radius <= 0. {
        return Err("invalid camera cutaway".into());
    }
    Ok(center.extend(area.radius).to_array())
}

fn matrix(c: &Camera, aspect: f32) -> Result<Mat4> {
    let (eye, target, up) = (Vec3::from(c.eye), Vec3::from(c.target), Vec3::from(c.up));
    if !(c.near > 0. && c.far > c.near && c.far.is_finite() &&
        c.fov_y > 0. && c.fov_y < std::f32::consts::PI && c.focus > 0. &&
        c.focus.is_finite() && (0.0..=24.0).contains(&c.blur)) {
        return Err("invalid camera range".into());
    }
    let direction = (target-eye).try_normalize().ok_or("invalid camera target")?;
    let up = up.try_normalize().ok_or("invalid camera up")?;
    if direction.cross(up).length_squared() < 1e-8 { return Err("parallel camera up".into()); }
    let view = Mat4::look_at_rh(eye, target, up);
    let matrix = Mat4::perspective_rh(c.fov_y, aspect, c.near, c.far) * view;
    if !matrix.is_finite() { return Err("invalid camera matrix".into()); }
    Ok(matrix)
}

/// Check a frame without a scene or GPU. Model lookup and device limits apply at draw time.
pub fn validate_frame(frame: &Frame, dynamics: Option<&FrameDynamics>) -> Result<()> {
    matrix(&frame.camera, 1.)?;
    cutaway(&frame.camera)?;
    for a in frame.ordered_actors(dynamics)?.into_values() {
        crate::geometry::InstanceState::from(a).validate()?;
    }
    Ok(())
}

pub(crate) fn extent(width: u32, height: u32) -> Result<Extent3d> {
    if width == 0 || height == 0 || width.max(height) > 8192 {
        return Err("expected dimensions in 1..8192".into());
    }
    Ok(Extent3d { width, height, depth_or_array_layers: 1 })
}

pub(crate) async fn adapter(instance: &Instance, surface: Option<&Surface<'_>>) -> Result<Adapter> {
    instance.request_adapter(&RequestAdapterOptions {
        compatible_surface: surface, ..Default::default()
    }).await.ok_or_else(|| "no compatible GPU adapter".into())
}

pub(crate) async fn request_device(adapter: &Adapter) -> Result<(Device, Queue)> {
    adapter.request_device(&DeviceDescriptor::default(), None)
        .await.map_err(|e| e.to_string())
}

fn lens_shader(samples: u32) -> std::borrow::Cow<'static, str> {
    let source = include_str!("lens.wgsl");
    // textureLoad uses level zero for a regular depth texture and sample
    // zero for MSAA. The photographic pass always reads resolved color.
    if samples == 1 { source.into() }
    else { source.replace("texture_depth_2d", "texture_depth_multisampled_2d").into() }
}

fn shadow_projection(center: Vec3, sun: Vec3, radius: f32) -> Mat4 {
    let up = if sun.z.abs() > 0.999 { Vec3::Y } else { Vec3::Z };
    let mut light = Mat4::orthographic_rh(-radius, radius, -radius, radius, 0.1, 4. * radius)
        * Mat4::look_to_rh(center + sun * (2. * radius), -sun, up);
    // Keep a fixed world point on the same texel grid while the camera
    // moves. Rounding the translation leaves the depth range untouched.
    let scale = SHADOW as f32 * 0.5;
    light.w_axis.x = (light.w_axis.x * scale).round() / scale;
    light.w_axis.y = (light.w_axis.y * scale).round() / scale;
    light
}

impl Engine {
    pub fn new(device: Device, queue: Queue, format: TextureFormat, size: Extent3d, samples: u32) -> Result<Self> {
        if !matches!(samples, 1 | 4) { return Err("expected 1 or 4 samples".into()); }
        let shader = device.create_shader_module(include_wgsl!("world.wgsl"));
        let targets = [Some(HDR.into())];
        let geometry = |shadow: bool| device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some(if shadow { "sun" } else { "world" }), layout: None,
            vertex: VertexState {
                module: &shader, entry_point: Some(if shadow { "shadow" } else { "vs" }),
                compilation_options: Default::default(),
                buffers: &[VertexBufferLayout {
                    array_stride: std::mem::size_of::<Vertex>() as u64,
                    step_mode: VertexStepMode::Vertex,
                    attributes: &vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x3, 3 => Float32x2, 4 => Uint8x4],
                }],
            },
            fragment: (!shadow).then_some(FragmentState {
                module: &shader, entry_point: Some("shade"), targets: &targets,
                compilation_options: Default::default(),
            }),
            primitive: PrimitiveState::default(),
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth32Float, depth_write_enabled: true,
                depth_compare: CompareFunction::Less, stencil: Default::default(),
                bias: if shadow { DepthBiasState { constant: 2, slope_scale: 1.5, clamp: 0. } }
                    else { Default::default() },
            }),
            multisample: MultisampleState {
                count: if shadow { 1 } else { samples }, ..Default::default()
            }, multiview: None, cache: None,
        });
        let pipeline = geometry(false);
        let shadow = geometry(true);
        let post = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("lens"), source: ShaderSource::Wgsl(lens_shader(samples)),
        });
        let lens = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("lens"), layout: None,
            vertex: VertexState {
                module: &post, entry_point: Some("fullscreen"), buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(FragmentState {
                module: &post, entry_point: Some(if format.is_srgb() { "linearOutput" } else { "encodedOutput" }),
                compilation_options: Default::default(),
                targets: &[Some(format.into())],
            }),
            primitive: PrimitiveState::default(), depth_stencil: None,
            multisample: Default::default(), multiview: None, cache: None,
        });
        let camera = device.create_buffer(&BufferDescriptor {
            label: Some("camera"), size: std::mem::size_of::<View>() as u64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let shadow_group = device.create_bind_group(&BindGroupDescriptor {
            label: None, layout: &shadow.get_bind_group_layout(0),
            entries: &[BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }],
        });
        let shadow_map = attachment(&device, extent(SHADOW, SHADOW)?, TextureFormat::Depth32Float, 1);
        let sampler = device.create_sampler(&SamplerDescriptor {
            compare: Some(CompareFunction::LessEqual),
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
        });
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: None, layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                BindGroupEntry { binding: 1, resource: BindingResource::TextureView(&shadow_map) },
                BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&sampler) },
            ],
        });
        Ok(Self {
            targets: Targets::new(&device, size, &lens, &camera, samples), moving: dynamic(&device, 256),
            shadow, shadow_group, shadow_map, lens,
            precipitation: Precipitation::new(&device, &shader, &camera, HDR, samples),
            device, queue, pipeline, camera, group, size, samples, scene: None, actors: Vec::new(),
            moving_lights: Vec::new(),
        })
    }

    #[cfg(target_arch = "wasm32")]
    pub fn resize(&mut self, size: Extent3d) {
        self.size = size;
        self.targets = Targets::new(&self.device, size, &self.lens, &self.camera, self.samples);
    }

    pub fn load(&mut self, scene: Scene) -> Result<()> {
        self.scene = Some(TileStore::load(scene, |v| upload_tile(&self.device, &self.queue, v))?);
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn prepare_tile(&self, pending: &mut crate::tiles::Pending<TileBuffer>, tile: crate::Tile) -> Result<()> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        scene.stage(pending, tile, |v| upload_tile(&self.device, &self.queue, v))
    }

    #[cfg(target_arch = "wasm32")]
    pub fn commit_tile(&mut self, pending: crate::tiles::Pending<TileBuffer>) -> Result<()> {
        self.scene.as_mut().ok_or("load a scene first")?.commit(pending)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn remove_tile(&mut self, id: &str) -> Result<bool> {
        self.scene.as_mut().ok_or("load a scene first")?.remove(id)
    }

    pub fn draw(&mut self, frame: &Frame, dynamics: Option<&FrameDynamics>, output: &TextureView) -> Result<()> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let vp = matrix(&frame.camera, self.size.width as f32 / self.size.height as f32)?;
        let c = &frame.camera;
        let environment = dynamics.and_then(|d| d.environment.as_ref());
        self.moving_lights.clear();
        let sources = environment.is_some_and(|e| e.night > 0.).then_some(&mut self.moving_lights);
        scene.library.actors(frame, dynamics, &mut self.actors, sources)?;
        let sky = lighting::sky(environment);
        let sun = sky.direction;
        let radius = (c.focus * 1.3).clamp(16., 350.);
        let center = Vec3::from(c.target);
        let (lights, count) = if sky.night > 0. {
            lighting::nearest(center, scene.lights().chain(&self.moving_lights))
        } else {
            ([Light::default(); LIGHTS], 0)
        };
        let light = shadow_projection(center, sun, radius);
        let focal_pixels = self.size.height as f32 * 0.5 / (0.5 * c.fov_y).tan();
        let uniforms = View {
            vp: vp.to_cols_array(), light_vp: light.to_cols_array(),
            eye: Vec3::from(c.eye).extend(focal_pixels).to_array(),
            sun: sun.extend(radius / SHADOW as f32).to_array(),
            lens: [c.near, c.far, c.focus, c.blur],
            cutaway: cutaway(c)?,
            direct: sky.direct.extend(sky.night).to_array(),
            ambient: sky.ambient.extend(count as f32).to_array(),
            lights,
            weather: Weather::new(environment, frame.seconds, sky.background,
                scene.library.weather_seeds(), self.size),
        };
        self.queue.write_buffer(&self.camera, 0, bytemuck::bytes_of(&uniforms));
        let bytes = bytemuck::cast_slice(&self.actors);
        if bytes.len() as u64 > self.device.limits().max_buffer_size {
            return Err("actors exceed GPU buffer limit".into());
        }
        if bytes.len() as u64 > self.moving.size() {
            self.moving = dynamic(&self.device, bytes.len() as u64);
        }
        if !bytes.is_empty() { self.queue.write_buffer(&self.moving, 0, bytes); }
        let mut encoder = self.device.create_command_encoder(&Default::default());
        let msaa = self.targets.multisampled.as_ref();
        let colors = [Some(RenderPassColorAttachment {
            view: msaa.unwrap_or(&self.targets.hdr),
            resolve_target: msaa.map(|_| &self.targets.hdr), ops: Operations {
                load: LoadOp::Clear(Color {
                    r: sky.background.x as f64, g: sky.background.y as f64,
                    b: sky.background.z as f64, a: 1.,
                }), store: if self.samples > 1 { StoreOp::Discard } else { StoreOp::Store },
            },
        })];
        for (pipeline, group, depth, attachments, clip) in [
            (&self.shadow, &self.shadow_group, &self.shadow_map, &colors[..0], light),
            (&self.pipeline, &self.group, &self.targets.depth, &colors[..], vp),
        ] {
            if attachments.is_empty() && sky.direct == Vec3::ZERO { continue; }
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("geometry"), color_attachments: attachments,
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: depth, depth_ops: Some(Operations {
                        load: LoadOp::Clear(1.), store: StoreOp::Store,
                    }), stencil_ops: None,
                }), timestamp_writes: None, occlusion_query_set: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, group, &[]);
            for (buffer, range) in scene.visible(clip) {
                pass.set_vertex_buffer(0, buffer.0.slice(..));
                pass.draw(range, 0..1);
            }
            if !bytes.is_empty() {
                pass.set_vertex_buffer(0, self.moving.slice(..));
                // Instance 1 identifies moving geometry for the camera cutaway.
                pass.draw(0..self.actors.len() as u32, 1..2);
            }
            if !attachments.is_empty() {
                self.precipitation.draw(&mut pass, &uniforms.weather);
            }
        }
        {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("photo"), color_attachments: &[Some(RenderPassColorAttachment {
                    view: output, resolve_target: None, ops: Operations {
                        load: LoadOp::Clear(Color::BLACK), store: StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None, timestamp_writes: None, occlusion_query_set: None,
            });
            pass.set_pipeline(&self.lens);
            pass.set_bind_group(0, &self.targets.group, &[]);
            pass.draw(0..3, 0..1);
        }
        self.queue.submit(Some(encoder.finish()));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shadow_translation_moves_by_whole_texels() {
        let radius = 48.;
        let texel = 2. * radius / SHADOW as f32;
        let projection = |fraction| shadow_projection(Vec3::X * (texel * fraction), Vec3::Z, radius);
        assert_eq!(projection(0.), projection(0.45));
        let step = (projection(0.55).w_axis.x - projection(0.).w_axis.x).abs();
        assert_eq!(step, 2. / SHADOW as f32);
    }

    #[test]
    fn multisampled_depth_is_readable_in_the_lens_pass() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        let source = lens_shader(4);
        assert!(source.contains("texture_depth_multisampled_2d"));
        let module = naga::front::wgsl::parse_str(&source).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
    }

    #[test]
    fn shader_uniform_sizes_match_the_uploaded_view() {
        for source in [include_str!("world.wgsl"), include_str!("lens.wgsl")] {
            let module = naga::front::wgsl::parse_str(source).unwrap();
            let span = module.types.iter().find_map(|(_, ty)| match &ty.inner {
                naga::TypeInner::Struct { span, .. } if ty.name.as_deref() == Some("View") => Some(*span),
                _ => None,
            });
            assert_eq!(span, Some(std::mem::size_of::<View>() as u32));
        }
    }

    #[test]
    fn cutaway_is_opt_in_and_requires_a_finite_positive_radius() {
        let frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        let mut c = frame.camera;
        assert_eq!(cutaway(&c).unwrap(), [0.; 4]);
        assert!(serde_json::to_value(&c).unwrap().get("cutaway").is_none());
        c.cutaway = Some(crate::Cutaway { center: [1., -2., 3.], radius: 2. });
        assert_eq!(cutaway(&c).unwrap(), [1., -2., 3., 2.]);
        for radius in [0., -1., f32::INFINITY, f32::NAN] {
            c.cutaway.as_mut().unwrap().radius = radius;
            assert_eq!(cutaway(&c).unwrap_err(), "invalid camera cutaway");
        }
        c.cutaway = Some(crate::Cutaway { center: [0., 0., f32::NAN], radius: 1. });
        assert_eq!(cutaway(&c).unwrap_err(), "invalid camera cutaway");
    }
}
