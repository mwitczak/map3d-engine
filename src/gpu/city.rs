use super::{Frustum, GpuVertex, TileBuffer, TileStore, HDR};
use crate::lighting::{Light, LightGrid, StreetGrid, MAX_LIGHTS};
use std::ops::Range;
use wgpu::*;

pub(super) fn window_ranges(vertices: &[GpuVertex]) -> (Vec<Range<u32>>, bool) {
    let mut runs: Vec<Range<u32>> = Vec::new();
    let mut panels = false;
    for (i, face) in vertices.chunks_exact(3).enumerate() {
        panels |= face[0].window_panel();
        if !face[0].lit_room() { continue; }
        let i = i as u32;
        if let Some(last) = runs.last_mut().filter(|last| i <= last.end + 8) {
            last.end = i + 1;
        } else {
            runs.push(i..i + 1);
        }
    }
    (runs, panels)
}

pub(super) fn outside(settings: Option<&crate::CityLights>) -> [f32; 4] {
    let Some(s) = settings.filter(|s| s.outside_lm_per_m2 > 0.) else { return [0.; 4] };
    let rgb = glam::Vec3::from(s.color);
    let rgb = rgb / rgb.max_element();
    let y = rgb.dot(glam::Vec3::new(0.2126, 0.7152, 0.0722));
    (rgb * (s.outside_lm_per_m2 / y)).extend(s.outside_lm_per_m2).to_array()
}

fn source(samples: u32) -> String {
    const SOURCE: &str = concat!(include_str!("../camera_depth.wgsl"), include_str!("../city.wgsl"));
    let points = super::depth_shader(SOURCE, samples);
    if samples == 1 { super::overlay::after_world(&points) }
    else { super::overlay::after_world(&points.replace("const CITY_SAMPLES = 1;", "const CITY_SAMPLES = 4;")) }
}

fn pipeline(device: &Device, shader: &ShaderModule, vertex: &'static str, fragment: &'static str,
            buffers: &[VertexBufferLayout]) -> RenderPipeline {
    let blend = BlendState {
        color: BlendComponent { src_factor: BlendFactor::One, dst_factor: BlendFactor::One, operation: BlendOperation::Add },
        alpha: BlendComponent::REPLACE,
    };
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(vertex), layout: None,
        vertex: VertexState { module: shader, entry_point: Some(vertex), buffers, compilation_options: Default::default() },
        fragment: Some(FragmentState {
            module: shader, entry_point: Some(fragment), compilation_options: Default::default(),
            targets: &[Some(ColorTargetState { format: HDR, blend: Some(blend), write_mask: ColorWrites::COLOR })],
        }),
        primitive: PrimitiveState { topology: PrimitiveTopology::TriangleStrip, ..Default::default() },
        multisample: Default::default(), depth_stencil: None, multiview: None, cache: None,
    })
}

struct Pass {
    samples: u32,
    lamps: RenderPipeline,
    rooms: RenderPipeline,
    air: RenderPipeline,
}

impl Pass {
    fn new(device: &Device, samples: u32, depth: super::Depth) -> Self {
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("city lights"), source: ShaderSource::Wgsl(depth.shader(source(samples))),
        });
        let positions = VertexBufferLayout {
            array_stride: 36, step_mode: VertexStepMode::Instance,
            attributes: &const { vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x3] },
        };
        let styles = VertexBufferLayout {
            array_stride: 48, step_mode: VertexStepMode::Instance,
            attributes: &[
                VertexAttribute { format: VertexFormat::Uint8x4, offset: 4, shader_location: 3 },
                VertexAttribute { format: VertexFormat::Uint8x4, offset: 12, shader_location: 4 },
            ],
        };
        Self {
            samples,
            lamps: pipeline(device, &shader, "lampPoint", "pointColor", &[]),
            rooms: pipeline(device, &shader, "roomPoint", "pointColor", &[positions, styles]),
            air: pipeline(device, &shader, "horizon", "cityAir", &[]),
        }
    }
}

struct Groups {
    air: BindGroup,
    lamps: BindGroup,
    rooms: BindGroup,
}

#[derive(Default)]
pub(super) struct City {
    pass: Option<Pass>,
    groups: Option<Groups>,
    streets: Option<StreetGrid>,
    uploaded_at: Option<usize>,
    regular_cache: Option<(bool, usize)>,
}

impl City {
    pub fn prepare_pass(&mut self, device: &Device, samples: u32, depth: super::Depth) {
        if self.pass.as_ref().is_none_or(|p| p.samples != samples) {
            self.pass = Some(Pass::new(device, samples, depth));
            self.groups = None;
        }
    }

    pub fn emission(&self, city: [f32; 4]) -> [f32; 4] {
        self.streets.as_ref().filter(|_| city[2] > 0.).map_or([0.; 4], |g| g.emission)
    }

    pub fn unbind(&mut self) {
        self.groups = None;
    }

    pub fn invalidate(&mut self) {
        self.streets = None;
        self.uploaded_at = None;
        self.regular_cache = None;
        self.groups = None;
    }

    #[allow(clippy::too_many_arguments)]
    pub fn prepare(&mut self, device: &Device, queue: &Queue, scene: &TileStore<TileBuffer>,
                   settings: Option<&crate::CityLights>, center: glam::Vec3, moving: &[Light],
                   regular: &mut LightGrid, data: &mut Buffer, cells: &mut Buffer, rebind: &mut bool)
                   -> ([f32; 4], [f32; 4], usize) {
        if let Some(s) = settings {
            if self.streets.as_ref().is_none_or(|g| g.quality != s.quality) {
                self.streets = Some(StreetGrid::build(s.quality, scene.lights()));
                self.uploaded_at = None;
                self.regular_cache = None;
            }
        } else {
            self.uploaded_at = None;
        }
        let streets = self.streets.as_ref().filter(|_| settings.is_some());
        let street_count = streets.map_or(0, |g| g.lights.len());
        let points = street_count + streets.map_or(0, |g| g.windows.len());
        let can_reuse = moving.is_empty() && self.regular_cache == Some((settings.is_some(), regular.lights.len()));
        let n = if can_reuse {
            regular.lights.len()
        } else {
            let mut indexed = street_count;
            let mut candidates = 0usize;
            let fixed = scene.lights().filter(|l| {
                if indexed > 0 && l.street() { indexed -= 1; return false; }
                let keep = settings.is_some() || !l.city_only();
                if keep && l.position[3] > 0. { candidates += 1; }
                keep
            });
            let built = regular.build(center, fixed.chain(moving));
            if moving.is_empty() && candidates <= MAX_LIGHTS {
                self.regular_cache = Some((settings.is_some(), built));
            } else {
                self.regular_cache = None;
            }
            built
        };
        let enabled = settings.filter(|s| points > 0 || s.outside_lm_per_m2 > 0.
            || regular.lights.iter().any(|l| l.forward[3] > 0.5)
            || scene.buffers().any(|b| b.panels || !b.windows.is_empty()));
        let mut city = enabled.map_or([0.; 4], |s| [1. + s.quality as u8 as f32, 0., street_count as f32, n as f32]);
        let mut grid = [0.; 4];
        if n + points == 0 { return (city, grid, 0); }
        let records = if points > 0 { MAX_LIGHTS + points } else { n };
        let words = streets.map_or(0, |g| g.cells.len());
        let data_bytes = (records * size_of::<Light>()) as u64;
        let cell_bytes = ((words + regular.cells.len()) * size_of::<u32>()) as u64;
        let mut uploaded_regular = can_reuse;
        if data_bytes > data.size() {
            *data = super::storage_buffer(device, "lights", if points > 0 { data_bytes } else { 2 * data_bytes });
            *rebind = true;
            self.uploaded_at = None;
            self.groups = None;
            uploaded_regular = false;
        }
        if cell_bytes > cells.size() {
            let size = if words > 0 { ((words + regular.cells.len().next_power_of_two()) * 4) as u64 } else { 2 * cell_bytes };
            *cells = super::storage_buffer(device, "light cells", size);
            *rebind = true;
            self.uploaded_at = None;
            self.groups = None;
            uploaded_regular = false;
        }
        if n > 0 && !uploaded_regular {
            queue.write_buffer(data, 0, bytemuck::cast_slice(&regular.lights));
            queue.write_buffer(cells, 0, bytemuck::cast_slice(&regular.cells));
        }
        if let Some(g) = streets.filter(|_| points > 0) {
            let start = cells.size() as usize / 4 - words;
            if self.uploaded_at != Some(start) {
                if street_count > 0 {
                    queue.write_buffer(data, (MAX_LIGHTS * size_of::<Light>()) as u64, bytemuck::cast_slice(&g.lights));
                    queue.write_buffer(cells, (start * 4) as u64, bytemuck::cast_slice(&g.cells));
                }
                if !g.windows.is_empty() {
                    let offset = (MAX_LIGHTS + street_count) * size_of::<Light>();
                    queue.write_buffer(data, offset as u64, bytemuck::cast_slice(&g.windows));
                }
                self.uploaded_at = Some(start);
            }
            city[1] = start as f32;
            grid = g.grid;
        }
        (city, grid, n + street_count)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw(&mut self, device: &Device, encoder: &mut CommandEncoder, samples: u32, depth: super::Depth,
                camera: &Buffer, lights: &Buffer, cells: &Buffer, optics: &super::Optics, targets: &super::Targets,
                view: &super::View, scene: &TileStore<TileBuffer>, clip: &Frustum) {
        if view.city[0] == 0. { return; }
        let street = view.city[2] as u32;
        let points = street + self.streets.as_ref().map_or(0, |g| g.windows.len() as u32);
        let regular = view.city[3] as u32;
        let has_air = street > 0 || view.upward[3] > 0.;
        let has_lamps = points + regular > 0;
        let has_rooms = scene.visible_tiles(clip).any(|tile| !tile.windows.is_empty());
        if !has_air && !has_lamps && !has_rooms { return; }
        self.prepare_pass(device, samples, depth);
        let pipelines = self.pass.as_ref().unwrap();
        let groups = self.groups.get_or_insert_with(|| {
            let optics = optics.entries();
            let make = |pipeline: &RenderPipeline, extra: &[BindGroupEntry]| {
                let mut entries = vec![
                    BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                    BindGroupEntry { binding: 67, resource: BindingResource::TextureView(&targets.depth) },
                    optics[3].clone(),
                ];
                entries.extend_from_slice(extra);
                device.create_bind_group(&BindGroupDescriptor {
                    label: Some("city lights"), layout: &pipeline.get_bind_group_layout(0),
                    entries: &entries,
                })
            };
            Groups {
                air: make(&pipelines.air, &[
                    BindGroupEntry { binding: 8, resource: cells.as_entire_binding() },
                    optics[7].clone(), optics[8].clone(),
                ]),
                lamps: make(&pipelines.lamps, &[BindGroupEntry { binding: 7, resource: lights.as_entire_binding() }]),
                rooms: make(&pipelines.rooms, &[]),
            }
        });
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("city lights"), color_attachments: &[Some(RenderPassColorAttachment {
                view: targets.color(), resolve_target: None, ops: Operations { load: LoadOp::Load, store: StoreOp::Store },
            })],
            depth_stencil_attachment: None, timestamp_writes: None, occlusion_query_set: None,
        });
        if has_air {
            pass.set_pipeline(&pipelines.air);
            pass.set_bind_group(0, &groups.air, &[]);
            pass.draw(0..3, 0..1);
        }
        if has_lamps {
            pass.set_pipeline(&pipelines.lamps);
            pass.set_bind_group(0, &groups.lamps, &[]);
            if regular > 0 { pass.draw(0..4, 0..regular); }
            if points > 0 { pass.draw(0..4, MAX_LIGHTS as u32..MAX_LIGHTS as u32 + points); }
        }
        if has_rooms {
            pass.set_pipeline(&pipelines.rooms);
            pass.set_bind_group(0, &groups.rooms, &[]);
            for tile in scene.visible_tiles(clip).filter(|tile| !tile.windows.is_empty()) {
                tile.streams.bind(&mut pass, false);
                for range in &tile.windows { pass.draw(0..4, range.clone()); }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn city_shaders_accept_single_and_multisampled_depth() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        for shader in [1, 4].into_iter().flat_map(|samples| crate::gpu::Depth::variants(source(samples))) {
            let module = naga::front::wgsl::parse_str(&shader).unwrap();
            Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        }
    }

    #[test]
    fn outside_city_colour_preserves_luminous_exitance() {
        assert_eq!(outside(None), [0.; 4]);
        for color in [[1., 0.53, 0.2], [0., 0., 0.3]] {
            let [r, g, b, y] = outside(Some(&crate::CityLights {
                color, quality: crate::CityQuality::High, outside_lm_per_m2: 0.5,
            }));
            assert!((r * 0.2126 + g * 0.7152 + b * 0.0722 - y).abs() < 1e-6);
        }
    }
}
