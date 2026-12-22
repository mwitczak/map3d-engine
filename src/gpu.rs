#[cfg(target_arch = "wasm32")]
use crate::{
    geometry::{pack_instance_groups, BinaryTileMeta},
    Cutaway,
};
use crate::{
    geometry::{Aabb, GpuInstance, GpuModelLibrary, GpuTileGeometry},
    tiles::TileStore,
    Camera, Frame, FrameDynamics, Result, Scene,
};
use glam::{Mat4, Vec3};
use std::ops::Range;
use wgpu::*;

pub(crate) struct GpuTile {
    mesh_pos: Option<Buffer>,
    mesh_attr: Option<Buffer>,
    mesh_count: u32,
    mesh_bounds: Aabb,
    inst_buf: Option<Buffer>,
    inst_groups: Vec<(u32, Range<u32>)>,
    inst_bounds: Aabb,
}

struct GpuModels {
    pos_buf: Option<Buffer>,
    attr_buf: Option<Buffer>,
    library: GpuModelLibrary,
}

struct Frustum {
    planes: [[f32; 4]; 6],
}

impl Frustum {
    fn from_vp(vp: Mat4) -> Self {
        let c = vp.to_cols_array_2d();
        let row = |r: usize| [c[0][r], c[1][r], c[2][r], c[3][r]];
        let add = |a: [f32; 4], b: [f32; 4]| [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
        let sub = |a: [f32; 4], b: [f32; 4]| [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]];
        let (r0, r1, r2, r3) = (row(0), row(1), row(2), row(3));
        Self {
            planes: [
                add(r3, r0), // left
                sub(r3, r0), // right
                add(r3, r1), // bottom
                sub(r3, r1), // top
                r2,          // near (WebGPU z >= 0)
                sub(r3, r2), // far  (WebGPU z <= w)
            ],
        }
    }

    fn intersects(&self, aabb: Aabb) -> bool {
        if aabb.is_empty() { return false; }
        for &[a, b, c, d] in &self.planes {
            let px = if a >= 0.0 { aabb.max.x } else { aabb.min.x };
            let py = if b >= 0.0 { aabb.max.y } else { aabb.min.y };
            let pz = if c >= 0.0 { aabb.max.z } else { aabb.min.z };
            if a * px + b * py + c * pz + d < 0.0 {
                return false;
            }
        }
        true
    }
}

pub(crate) struct Engine {
    pub device: Device,
    pub queue: Queue,
    pipeline: RenderPipeline,
    pipeline_cutaway: RenderPipeline,
    instanced: RenderPipeline,
    instanced_cutaway: RenderPipeline,
    camera: Buffer,
    group: BindGroup,
    shadow: RenderPipeline,
    shadow_instanced: RenderPipeline,
    shadow_group: BindGroup,
    shadow_map: TextureView,
    ao_pipeline: RenderPipeline,
    ao_bgl: BindGroupLayout,
    lens: RenderPipeline,
    lens_bgl: BindGroupLayout,
    linear_sampler: Sampler,
    targets: Targets,
    pub size: Extent3d,
    scene: Option<TileStore<GpuTile>>,
    models: Option<GpuModels>,
    actor_scratch: Vec<(u32, GpuInstance)>,
    actor_instances: Vec<GpuInstance>,
    actor_groups: Vec<(u32, Range<u32>)>,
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
}

struct Targets {
    depth: TextureView,
    hdr: TextureView,
    ao: TextureView,
    ao_group: BindGroup,
    lens_group: BindGroup,
}

impl Targets {
    fn new(
        device: &Device,
        size: Extent3d,
        ao_bgl: &BindGroupLayout,
        lens_bgl: &BindGroupLayout,
        camera: &Buffer,
        linear_sampler: &Sampler,
    ) -> Self {
        let depth = attachment(device, size, TextureFormat::Depth32Float);
        let hdr = attachment(device, size, HDR);
        let half = Extent3d {
            width: size.width.div_ceil(2),
            height: size.height.div_ceil(2),
            depth_or_array_layers: 1,
        };
        let ao = attachment(device, half, TextureFormat::R8Unorm);
        let ao_group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("ao"),
            layout: ao_bgl,
            entries: &[
                BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                BindGroupEntry { binding: 2, resource: BindingResource::TextureView(&depth) },
            ],
        });
        let lens_group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("lens"),
            layout: lens_bgl,
            entries: &[
                BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                BindGroupEntry { binding: 1, resource: BindingResource::TextureView(&hdr) },
                BindGroupEntry { binding: 2, resource: BindingResource::TextureView(&depth) },
                BindGroupEntry { binding: 3, resource: BindingResource::TextureView(&ao) },
                BindGroupEntry { binding: 4, resource: BindingResource::Sampler(linear_sampler) },
            ],
        });
        Self { depth, hdr, ao, ao_group, lens_group }
    }
}

fn attachment(device: &Device, size: Extent3d, format: TextureFormat) -> TextureView {
    device.create_texture(&TextureDescriptor {
        label: None, size, mip_level_count: 1, sample_count: 1,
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

fn upload_bytes(device: &Device, queue: &Queue, label: &str, bytes: &[u8]) -> Result<Option<Buffer>> {
    if bytes.is_empty() { return Ok(None); }
    if bytes.len() as u64 > device.limits().max_buffer_size {
        return Err("tile exceeds GPU buffer limit".into());
    }
    let buffer = device.create_buffer(&BufferDescriptor {
        label: Some(label), size: bytes.len() as u64, mapped_at_creation: false,
        usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
    });
    queue.write_buffer(&buffer, 0, bytes);
    Ok(Some(buffer))
}

fn upload_gpu_tile(device: &Device, queue: &Queue, geo: GpuTileGeometry) -> Result<GpuTile> {
    let mesh_count = geo.mesh_positions.len() as u32;
    let mesh_pos = upload_bytes(device, queue, "tile_pos", bytemuck::cast_slice(&geo.mesh_positions))?;
    let mesh_attr = upload_bytes(device, queue, "tile_attr", bytemuck::cast_slice(&geo.mesh_attrs))?;
    let inst_buf = upload_bytes(device, queue, "tile_inst", bytemuck::cast_slice(&geo.instances))?;
    Ok(GpuTile {
        mesh_pos, mesh_attr, mesh_count, mesh_bounds: geo.mesh_bounds,
        inst_buf, inst_groups: geo.inst_groups, inst_bounds: geo.inst_bounds,
    })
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

impl Engine {
    pub fn new(device: Device, queue: Queue, format: TextureFormat, size: Extent3d) -> Result<Self> {
        let shader = device.create_shader_module(include_wgsl!("world.wgsl"));
        let hdr_targets = [Some(HDR.into())];
        let shadow_bgl = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("shadow_bgl"),
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: ShaderStages::VERTEX,
                ty: BindingType::Buffer {
                    ty: BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let world_bgl = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("world_bgl"),
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: ShaderStages::VERTEX | ShaderStages::FRAGMENT,
                    ty: BindingType::Buffer {
                        ty: BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Depth,
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 2,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Sampler(SamplerBindingType::Comparison),
                    count: None,
                },
            ],
        });
        let shadow_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("shadow_layout"),
            bind_group_layouts: &[&shadow_bgl],
            push_constant_ranges: &[],
        });
        let world_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("world_layout"),
            bind_group_layouts: &[&world_bgl],
            push_constant_ranges: &[],
        });
        let pos_attrs = vertex_attr_array![0 => Float32x3];
        let shade_attrs = vertex_attr_array![1 => Snorm16x4, 2 => Unorm16x4];
        let inst_shadow_attrs = vertex_attr_array![3 => Float32x4, 4 => Float32x4];
        let inst_main_attrs = vertex_attr_array![3 => Float32x4, 4 => Float32x4, 5 => Float32x4];
        let pos_layout = VertexBufferLayout {
            array_stride: 12,
            step_mode: VertexStepMode::Vertex,
            attributes: &pos_attrs,
        };
        let attr_layout = VertexBufferLayout {
            array_stride: 16,
            step_mode: VertexStepMode::Vertex,
            attributes: &shade_attrs,
        };
        let inst_shadow_layout = VertexBufferLayout {
            array_stride: 48,
            step_mode: VertexStepMode::Instance,
            attributes: &inst_shadow_attrs,
        };
        let inst_main_layout = VertexBufferLayout {
            array_stride: 48,
            step_mode: VertexStepMode::Instance,
            attributes: &inst_main_attrs,
        };
        let make_geo = |label, layout, vs_entry, fs_entry: Option<&str>, buffers: &[VertexBufferLayout], cull_mode, bias| {
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(layout),
                vertex: VertexState {
                    module: &shader,
                    entry_point: Some(vs_entry),
                    compilation_options: Default::default(),
                    buffers,
                },
                fragment: fs_entry.map(|entry| FragmentState {
                    module: &shader,
                    entry_point: Some(entry),
                    targets: &hdr_targets,
                    compilation_options: Default::default(),
                }),
                primitive: PrimitiveState { cull_mode, ..Default::default() },
                depth_stencil: Some(DepthStencilState {
                    format: TextureFormat::Depth32Float,
                    depth_write_enabled: true,
                    depth_compare: CompareFunction::Less,
                    stencil: Default::default(),
                    bias,
                }),
                multisample: Default::default(),
                multiview: None,
                cache: None,
            })
        };
        let shadow_bias = DepthBiasState { constant: 2, slope_scale: 1.5, clamp: 0. };
        let shadow = make_geo("sun", &shadow_layout, "shadow", None, &[pos_layout.clone()], None, shadow_bias);
        let shadow_instanced = make_geo(
            "sun_instanced", &shadow_layout, "shadow_instanced", None,
            &[pos_layout.clone(), inst_shadow_layout], Some(Face::Back), shadow_bias,
        );
        let pipeline = make_geo(
            "world", &world_layout, "vs", Some("shade"),
            &[pos_layout.clone(), attr_layout.clone()], None, Default::default(),
        );
        let pipeline_cutaway = make_geo(
            "world_cutaway", &world_layout, "vs", Some("shade_cutaway"),
            &[pos_layout.clone(), attr_layout.clone()], None, Default::default(),
        );
        let instanced = make_geo(
            "instanced", &world_layout, "vs_instanced", Some("shade"),
            &[pos_layout.clone(), attr_layout.clone(), inst_main_layout.clone()],
            Some(Face::Back), Default::default(),
        );
        let instanced_cutaway = make_geo(
            "instanced_cutaway", &world_layout, "vs_instanced", Some("shade_cutaway"),
            &[pos_layout, attr_layout, inst_main_layout],
            Some(Face::Back), Default::default(),
        );
        let post = device.create_shader_module(include_wgsl!("lens.wgsl"));
        let ao_bgl = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("ao_bgl"),
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Buffer {
                        ty: BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 2,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Depth,
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
            ],
        });
        let ao_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("ao_layout"),
            bind_group_layouts: &[&ao_bgl],
            push_constant_ranges: &[],
        });
        let ao_pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("ao"),
            layout: Some(&ao_layout),
            vertex: VertexState {
                module: &post, entry_point: Some("fullscreen"), buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(FragmentState {
                module: &post, entry_point: Some("ao_pass"),
                compilation_options: Default::default(),
                targets: &[Some(TextureFormat::R8Unorm.into())],
            }),
            primitive: PrimitiveState::default(), depth_stencil: None,
            multisample: Default::default(), multiview: None, cache: None,
        });
        let lens_bgl = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("lens_bgl"),
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Buffer {
                        ty: BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Float { filterable: false },
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 2,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Depth,
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 3,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Float { filterable: true },
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 4,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Sampler(SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let lens_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("lens_layout"),
            bind_group_layouts: &[&lens_bgl],
            push_constant_ranges: &[],
        });
        let lens = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("lens"), layout: Some(&lens_layout),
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
            label: None, layout: &shadow_bgl,
            entries: &[BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }],
        });
        let shadow_map = attachment(&device, extent(SHADOW, SHADOW)?, TextureFormat::Depth32Float);
        let sampler = device.create_sampler(&SamplerDescriptor {
            compare: Some(CompareFunction::LessEqual),
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
        });
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: None, layout: &world_bgl,
            entries: &[
                BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                BindGroupEntry { binding: 1, resource: BindingResource::TextureView(&shadow_map) },
                BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&sampler) },
            ],
        });
        let linear_sampler = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
        });
        let targets = Targets::new(&device, size, &ao_bgl, &lens_bgl, &camera, &linear_sampler);
        Ok(Self {
            targets, moving: dynamic(&device, 256),
            shadow, shadow_instanced, shadow_group, shadow_map,
            ao_pipeline, ao_bgl, lens, lens_bgl, linear_sampler,
            device, queue, pipeline, pipeline_cutaway, instanced, instanced_cutaway,
            camera, group, size, scene: None, models: None,
            actor_scratch: Vec::new(), actor_instances: Vec::new(), actor_groups: Vec::new(),
        })
    }

    pub fn resize(&mut self, size: Extent3d) {
        self.size = size;
        self.targets = Targets::new(
            &self.device, size, &self.ao_bgl, &self.lens_bgl, &self.camera, &self.linear_sampler,
        );
    }

    pub fn load(&mut self, scene: Scene) -> Result<()> {
        let mut models_out: Option<GpuModels> = None;
        let device = &self.device;
        let queue = &self.queue;
        let store = TileStore::load_with(
            scene,
            |library, tile| {
                if models_out.is_none() {
                    let model_lib = library.build_gpu_models()?;
                    let pos_buf = upload_bytes(device, queue, "models_pos", bytemuck::cast_slice(&model_lib.positions))?;
                    let attr_buf = upload_bytes(device, queue, "models_attr", bytemuck::cast_slice(&model_lib.attrs))?;
                    models_out = Some(GpuModels { pos_buf, attr_buf, library: model_lib });
                }
                let models = models_out.as_ref().unwrap();
                let geo = library.gpu_tile(tile, &models.library)?;
                let count = geo.logical_vertices;
                let features = geo.features;
                let upload_geo = GpuTileGeometry { features: Vec::new(), logical_vertices: count, ..geo };
                Ok((upload_geo, count, features))
            },
            |geo| upload_gpu_tile(device, queue, geo),
        )?;
        // Ensure model library exists even if the scene has zero tiles.
        if models_out.is_none() {
            let model_lib = store.library.build_gpu_models()?;
            let pos_buf = upload_bytes(device, queue, "models_pos", bytemuck::cast_slice(&model_lib.positions))?;
            let attr_buf = upload_bytes(device, queue, "models_attr", bytemuck::cast_slice(&model_lib.attrs))?;
            models_out = Some(GpuModels { pos_buf, attr_buf, library: model_lib });
        }
        self.scene = Some(store);
        self.models = models_out;
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn model_names_json(&self) -> Result<String> {
        let models = self.models.as_ref().ok_or("load a scene first")?;
        let mut names = vec![""; models.library.models.len()];
        for (name, &idx) in &models.library.by_name {
            names[idx as usize] = name.as_str();
        }
        serde_json::to_string(&names).map_err(|e| e.to_string())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn prepare_tile(&self, pending: &mut crate::tiles::Pending<GpuTile>, tile: crate::Tile) -> Result<()> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let models = self.models.as_ref().ok_or("load a scene first")?;
        let device = &self.device;
        let queue = &self.queue;
        scene.stage_with(
            pending,
            tile,
            |library, tile| {
                let geo = library.gpu_tile(tile, &models.library)?;
                let count = geo.logical_vertices;
                let features = geo.features;
                let upload_geo = GpuTileGeometry { features: Vec::new(), logical_vertices: count, ..geo };
                Ok((upload_geo, count, features))
            },
            |geo| upload_gpu_tile(device, queue, geo),
        )
    }

    #[cfg(target_arch = "wasm32")]
    pub fn prepare_tile_binary(
        &self,
        pending: &mut crate::tiles::Pending<GpuTile>,
        meta: &BinaryTileMeta,
        mesh_vertices: &[f32],
        mesh_indices: &[u32],
    ) -> Result<()> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let models = self.models.as_ref().ok_or("load a scene first")?;
        let geo = scene.library.gpu_tile_binary(meta, mesh_vertices, mesh_indices, &models.library)?;
        let count = geo.logical_vertices;
        let features = geo.features;
        scene.preflight(pending, count, &features)?;
        let gpu_tile = upload_gpu_tile(
            &self.device, &self.queue,
            GpuTileGeometry { features: Vec::new(), logical_vertices: count, ..geo },
        )?;
        scene.stage_prebuilt(pending, meta.id.clone(), gpu_tile, count, features)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn commit_tile(&mut self, pending: crate::tiles::Pending<GpuTile>) -> Result<()> {
        self.scene.as_mut().ok_or("load a scene first")?.commit(pending)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn remove_tile(&mut self, id: &str) -> Result<bool> {
        self.scene.as_mut().ok_or("load a scene first")?.remove(id)
    }

    pub fn draw(&mut self, frame: &Frame, dynamics: Option<&FrameDynamics>, output: &TextureView) -> Result<()> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let models = self.models.as_ref().ok_or("load a scene first")?;
        scene.library.validate_and_collect_actors(
            frame, dynamics, &models.library,
            &mut self.actor_scratch, &mut self.actor_instances, &mut self.actor_groups,
        )?;
        self.render_frame(&frame.camera, output)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn draw_binary(&mut self, camera_data: &[f32], actors_data: &[f32], output: &TextureView) -> Result<()> {
        let models = self.models.as_ref().ok_or("load a scene first")?;
        if camera_data.len() != 20 { return Err("invalid camera buffer".into()); }
        if actors_data.len() % 11 != 0 { return Err("invalid actors buffer".into()); }
        let seconds = camera_data[14];
        if !seconds.is_finite() || seconds < 0. { return Err("invalid time".into()); }
        let cutaway_opt = if camera_data[15] > 0.5 {
            Some(Cutaway {
                center: [camera_data[16], camera_data[17], camera_data[18]],
                radius: camera_data[19],
            })
        } else {
            None
        };
        let camera = Camera {
            eye: [camera_data[0], camera_data[1], camera_data[2]],
            target: [camera_data[3], camera_data[4], camera_data[5]],
            up: [camera_data[6], camera_data[7], camera_data[8]],
            fov_y: camera_data[9],
            near: camera_data[10],
            far: camera_data[11],
            focus: camera_data[12],
            blur: camera_data[13],
            cutaway: cutaway_opt,
        };
        let count = actors_data.len() / 11;
        self.actor_scratch.clear();
        self.actor_scratch.reserve(count);
        for chunk in actors_data.chunks_exact(11) {
            let idx_f = chunk[0];
            if !idx_f.is_finite() || idx_f < 0.0 || idx_f.fract() != 0.0 {
                return Err("unknown model".into());
            }
            let model_idx = idx_f as usize;
            if model_idx >= models.library.models.len() { return Err("unknown model".into()); }
            let at = [chunk[1], chunk[2], chunk[3]];
            let yaw = chunk[4];
            let scale = [chunk[5], chunk[6], chunk[7]];
            let tint = [chunk[8], chunk[9], chunk[10]];
            if !Vec3::from(at).is_finite()
                || !yaw.is_finite()
                || !scale.iter().all(|v| v.is_finite() && *v > 0.0)
                || !tint.iter().all(|v| (0.0..=1.0).contains(v))
            {
                return Err("invalid transform or tint".into());
            }
            self.actor_scratch.push((model_idx as u32, GpuInstance::new(at, yaw, scale, tint, true)));
        }
        pack_instance_groups(
            std::mem::take(&mut self.actor_scratch),
            &mut self.actor_instances,
            &mut self.actor_groups,
        );
        self.render_frame(&camera, output)
    }

    fn render_frame(&mut self, c: &Camera, output: &TextureView) -> Result<()> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let models = self.models.as_ref().ok_or("load a scene first")?;
        let vp = matrix(c, self.size.width as f32 / self.size.height as f32)?;
        // Dynamics are validated input. Lighting and model appearance remain fixed in 2.0.
        let sun = Vec3::new(-0.45, -0.65, 0.86).normalize();
        let radius = (c.focus * 1.3).clamp(16., 350.);
        let center = Vec3::from(c.target);
        let eye = Vec3::from(c.eye);
        let light = Mat4::orthographic_rh(-radius, radius, -radius, radius, 0.1, 4.*radius)
            * Mat4::look_at_rh(center + sun * (2.*radius), center, Vec3::Z);
        let focal_pixels = self.size.height as f32 * 0.5 / (0.5 * c.fov_y).tan();
        let cut = cutaway(c)?;
        let use_cutaway = c.cutaway.is_some();
        let uniforms = View {
            vp: vp.to_cols_array(), light_vp: light.to_cols_array(),
            eye: eye.extend(focal_pixels).to_array(),
            sun: sun.extend(radius / SHADOW as f32).to_array(),
            lens: [c.near, c.far, c.focus, c.blur],
            cutaway: cut,
        };
        self.queue.write_buffer(&self.camera, 0, bytemuck::bytes_of(&uniforms));
        let inst_bytes: &[u8] = bytemuck::cast_slice(&self.actor_instances);
        if inst_bytes.len() as u64 > self.device.limits().max_buffer_size {
            return Err("actors exceed GPU buffer limit".into());
        }
        if inst_bytes.len() as u64 > self.moving.size() {
            let new_size = (inst_bytes.len() as u64).next_power_of_two().max(256);
            self.moving = dynamic(&self.device, new_size);
        }
        if !inst_bytes.is_empty() { self.queue.write_buffer(&self.moving, 0, inst_bytes); }

        let view_frustum = Frustum::from_vp(vp);
        let light_frustum = Frustum::from_vp(light);
        let mut encoder = self.device.create_command_encoder(&Default::default());

        // Pass 1: Shadow pass (position-only stream, frustum-culled to light box).
        {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("shadow"),
                color_attachments: &[],
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &self.shadow_map,
                    depth_ops: Some(Operations { load: LoadOp::Clear(1.), store: StoreOp::Store }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&self.shadow);
            pass.set_bind_group(0, &self.shadow_group, &[]);
            for (tile, range) in scene.ranges() {
                if !light_frustum.intersects(tile.mesh_bounds) { continue; }
                let range = range.start..range.end.min(tile.mesh_count);
                if range.is_empty() { continue; }
                if let Some(pos) = &tile.mesh_pos {
                    pass.set_vertex_buffer(0, pos.slice(..));
                    pass.draw(range, 0..1);
                }
            }
            if let Some(mpos) = &models.pos_buf {
                pass.set_pipeline(&self.shadow_instanced);
                pass.set_bind_group(0, &self.shadow_group, &[]);
                pass.set_vertex_buffer(0, mpos.slice(..));
                for tile in scene.tile_values() {
                    if !light_frustum.intersects(tile.inst_bounds) { continue; }
                    if let Some(ibuf) = &tile.inst_buf {
                        pass.set_vertex_buffer(1, ibuf.slice(..));
                        for &(model_idx, ref inst_range) in &tile.inst_groups {
                            let vrange = models.library.models[model_idx as usize].range.clone();
                            if !vrange.is_empty() { pass.draw(vrange, inst_range.clone()); }
                        }
                    }
                }
                if !inst_bytes.is_empty() {
                    pass.set_vertex_buffer(1, self.moving.slice(..));
                    for &(model_idx, ref inst_range) in &self.actor_groups {
                        let vrange = models.library.models[model_idx as usize].range.clone();
                        if !vrange.is_empty() { pass.draw(vrange, inst_range.clone()); }
                    }
                }
            }
        }

        // Pass 2: Main HDR pass (frustum-culled, sorted front-to-back, Early-Z when cutaway is off).
        let colors = [Some(RenderPassColorAttachment {
            view: &self.targets.hdr, resolve_target: None, ops: Operations {
                load: LoadOp::Clear(Color { r:0.65, g:0.81, b:0.94, a:1. }), store: StoreOp::Store,
            },
        })];
        {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("geometry"),
                color_attachments: &colors,
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &self.targets.depth,
                    depth_ops: Some(Operations { load: LoadOp::Clear(1.), store: StoreOp::Store }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            let mesh_pipe = if use_cutaway { &self.pipeline_cutaway } else { &self.pipeline };
            pass.set_pipeline(mesh_pipe);
            pass.set_bind_group(0, &self.group, &[]);
            let mut visible_meshes: Vec<(&GpuTile, Range<u32>, f32)> = scene.ranges()
                .filter(|(tile, _)| view_frustum.intersects(tile.mesh_bounds))
                .filter_map(|(tile, range)| {
                    let range = range.start..range.end.min(tile.mesh_count);
                    (!range.is_empty()).then(|| (tile, range, tile.mesh_bounds.dist_sq(eye)))
                })
                .collect();
            visible_meshes.sort_by(|a, b| a.2.total_cmp(&b.2));
            for (tile, range, _) in visible_meshes {
                if let (Some(pos), Some(attr)) = (&tile.mesh_pos, &tile.mesh_attr) {
                    pass.set_vertex_buffer(0, pos.slice(..));
                    pass.set_vertex_buffer(1, attr.slice(..));
                    pass.draw(range, 0..1);
                }
            }
            if let (Some(mpos), Some(mattr)) = (&models.pos_buf, &models.attr_buf) {
                let inst_pipe = if use_cutaway { &self.instanced_cutaway } else { &self.instanced };
                pass.set_pipeline(inst_pipe);
                pass.set_bind_group(0, &self.group, &[]);
                pass.set_vertex_buffer(0, mpos.slice(..));
                pass.set_vertex_buffer(1, mattr.slice(..));
                let mut visible_inst: Vec<(&GpuTile, f32)> = scene.tile_values()
                    .filter(|tile| tile.inst_buf.is_some() && view_frustum.intersects(tile.inst_bounds))
                    .map(|tile| (tile, tile.inst_bounds.dist_sq(eye)))
                    .collect();
                visible_inst.sort_by(|a, b| a.1.total_cmp(&b.1));
                for (tile, _) in visible_inst {
                    if let Some(ibuf) = &tile.inst_buf {
                        pass.set_vertex_buffer(2, ibuf.slice(..));
                        for &(model_idx, ref inst_range) in &tile.inst_groups {
                            let vrange = models.library.models[model_idx as usize].range.clone();
                            if !vrange.is_empty() { pass.draw(vrange, inst_range.clone()); }
                        }
                    }
                }
                if !inst_bytes.is_empty() {
                    // Actors are never clipped by camera cutaway, so always use the Early-Z pipeline.
                    if use_cutaway {
                        pass.set_pipeline(&self.instanced);
                        pass.set_bind_group(0, &self.group, &[]);
                        pass.set_vertex_buffer(0, mpos.slice(..));
                        pass.set_vertex_buffer(1, mattr.slice(..));
                    }
                    pass.set_vertex_buffer(2, self.moving.slice(..));
                    for &(model_idx, ref inst_range) in &self.actor_groups {
                        let vrange = models.library.models[model_idx as usize].range.clone();
                        if !vrange.is_empty() { pass.draw(vrange, inst_range.clone()); }
                    }
                }
            }
        }

        // Pass 3: Half-resolution ambient occlusion pass.
        {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("ao"),
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: &self.targets.ao, resolve_target: None, ops: Operations {
                        load: LoadOp::Clear(Color::WHITE), store: StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None, timestamp_writes: None, occlusion_query_set: None,
            });
            pass.set_pipeline(&self.ao_pipeline);
            pass.set_bind_group(0, &self.targets.ao_group, &[]);
            pass.draw(0..3, 0..1);
        }

        // Pass 4: Composite, DoF and ACES tonemap.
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
            pass.set_bind_group(0, &self.targets.lens_group, &[]);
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

    #[test]
    fn frustum_culls_outside_aabbs_and_keeps_visible_ones() {
        let vp = Mat4::orthographic_rh(-10.0, 10.0, -10.0, 10.0, 1.0, 100.0)
            * Mat4::look_at_rh(Vec3::new(0.0, 0.0, 50.0), Vec3::ZERO, Vec3::Y);
        let frustum = Frustum::from_vp(vp);
        let mut inside = Aabb::EMPTY;
        inside.expand(Vec3::new(-1.0, -1.0, -1.0));
        inside.expand(Vec3::new(1.0, 1.0, 1.0));
        assert!(frustum.intersects(inside));
        let mut outside_x = Aabb::EMPTY;
        outside_x.expand(Vec3::new(12.0, -1.0, -1.0));
        outside_x.expand(Vec3::new(15.0, 1.0, 1.0));
        assert!(!frustum.intersects(outside_x));
        let mut behind = Aabb::EMPTY;
        behind.expand(Vec3::new(-1.0, -1.0, 60.0));
        behind.expand(Vec3::new(1.0, 1.0, 70.0));
        assert!(!frustum.intersects(behind));
        assert!(!frustum.intersects(Aabb::EMPTY));
    }
}
