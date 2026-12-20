use crate::{geometry::{Library, Vertex}, Camera, Frame, Result, Scene};
use glam::{Mat4, Vec3};
use wgpu::{util::DeviceExt, *};

pub(crate) struct Engine {
    pub device: Device,
    pub queue: Queue,
    pipeline: RenderPipeline,
    camera: Buffer,
    group: BindGroup,
    depth: TextureView,
    pub size: Extent3d,
    scene: Option<(Library, Buffer, u32)>,
    actors: Vec<Vertex>,
    moving: Buffer,
}

fn depth(device: &Device, size: Extent3d) -> TextureView {
    device.create_texture(&TextureDescriptor {
        label: Some("depth"), size, mip_level_count: 1, sample_count: 1,
        dimension: TextureDimension::D2, format: TextureFormat::Depth32Float,
        usage: TextureUsages::RENDER_ATTACHMENT, view_formats: &[],
    }).create_view(&Default::default())
}

fn dynamic(device: &Device, size: u64) -> Buffer {
    device.create_buffer(&BufferDescriptor {
        label: Some("actors"), size, mapped_at_creation: false,
        usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
    })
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
    let view = Mat4::look_to_rh(eye, direction, up);
    let matrix = Mat4::perspective_rh(c.fov_y, aspect, c.near, c.far) * view;
    if !matrix.is_finite() { return Err("invalid camera matrix".into()); }
    Ok(matrix)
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

impl Engine {
    pub async fn new(adapter: &Adapter, format: TextureFormat, size: Extent3d) -> Result<Self> {
        let (device, queue) = adapter.request_device(&DeviceDescriptor::default(), None)
            .await.map_err(|e| e.to_string())?;
        let shader = device.create_shader_module(include_wgsl!("world.wgsl"));
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("world"), layout: None,
            vertex: VertexState {
                module: &shader, entry_point: "vs",
                buffers: &[VertexBufferLayout {
                    array_stride: std::mem::size_of::<Vertex>() as u64,
                    step_mode: VertexStepMode::Vertex,
                    attributes: &vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x3, 3 => Float32x2],
                }],
            },
            fragment: Some(FragmentState {
                module: &shader, entry_point: if format.is_srgb() { "linear" } else { "encoded" },
                targets: &[Some(format.into())],
            }),
            primitive: PrimitiveState::default(),
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth32Float, depth_write_enabled: true,
                depth_compare: CompareFunction::Less, stencil: Default::default(), bias: Default::default(),
            }),
            multisample: Default::default(), multiview: None,
        });
        let camera = device.create_buffer(&BufferDescriptor {
            label: Some("camera"), size: 64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: None, layout: &pipeline.get_bind_group_layout(0),
            entries: &[BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }],
        });
        Ok(Self {
            depth: depth(&device, size), moving: dynamic(&device, 256),
            device, queue, pipeline, camera, group, size, scene: None, actors: Vec::new(),
        })
    }

    pub fn resize(&mut self, size: Extent3d) {
        self.size = size;
        self.depth = depth(&self.device, size);
    }

    pub fn load(&mut self, scene: Scene) -> Result<()> {
        let (library, vertices) = Library::build(scene)?;
        let bytes = bytemuck::cast_slice(&vertices);
        if bytes.len() as u64 > self.device.limits().max_buffer_size {
            return Err("scene exceeds GPU buffer limit".into());
        }
        let buffer = self.device.create_buffer_init(&util::BufferInitDescriptor {
            label: Some("scene"), contents: if bytes.is_empty() { &[0;4] } else { bytes },
            usage: BufferUsages::VERTEX,
        });
        self.scene = Some((library, buffer, vertices.len() as u32));
        Ok(())
    }

    pub fn draw(&mut self, frame: &Frame, output: &TextureView) -> Result<()> {
        let (lib, buffer, count) = self.scene.as_ref().ok_or("load a scene first")?;
        if !frame.seconds.is_finite() || frame.seconds < 0. { return Err("invalid time".into()); }
        let vp = matrix(&frame.camera, self.size.width as f32 / self.size.height as f32)?;
        lib.actors(frame, &mut self.actors)?;
        self.queue.write_buffer(&self.camera, 0, bytemuck::bytes_of(&vp.to_cols_array()));
        let bytes = bytemuck::cast_slice(&self.actors);
        if bytes.len() as u64 > self.device.limits().max_buffer_size {
            return Err("actors exceed GPU buffer limit".into());
        }
        if bytes.len() as u64 > self.moving.size() {
            self.moving = dynamic(&self.device, bytes.len() as u64);
        }
        if !bytes.is_empty() { self.queue.write_buffer(&self.moving, 0, bytes); }
        let mut encoder = self.device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("world"), color_attachments: &[Some(RenderPassColorAttachment {
                    view: output, resolve_target: None, ops: Operations {
                        load: LoadOp::Clear(Color { r:0.65, g:0.81, b:0.94, a:1. }), store: StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &self.depth, depth_ops: Some(Operations {
                        load: LoadOp::Clear(1.), store: StoreOp::Store,
                    }), stencil_ops: None,
                }), timestamp_writes: None, occlusion_query_set: None,
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.group, &[]);
            pass.set_vertex_buffer(0, buffer.slice(..));
            pass.draw(0..*count, 0..1);
            if !bytes.is_empty() {
                pass.set_vertex_buffer(0, self.moving.slice(..));
                pass.draw(0..self.actors.len() as u32, 0..1);
            }
        }
        self.queue.submit(Some(encoder.finish()));
        Ok(())
    }
}
