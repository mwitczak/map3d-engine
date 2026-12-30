use crate::{foliage::{self, Foliage}, geometry::{GpuVertex, TileBuild}, gpu, surface, tiles::Edit, FrameInput, SceneInput, Tile, TileInput};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{future_to_promise, js_sys::{Promise, RangeError, Reflect, Uint8Array, JSON}};
use web_sys::HtmlCanvasElement;
use wgpu::*;

#[wasm_bindgen]
pub struct GeometryMeter(crate::GeometryMeter);

#[wasm_bindgen]
impl GeometryMeter {
    #[wasm_bindgen(constructor)]
    pub fn new(scene: &str, budget: Option<u32>) -> Result<Self, JsValue> {
        Ok(Self(crate::GeometryMeter::with_atlas_budget(json(scene)?, budget)?))
    }

    pub fn shared_model_bytes(&self) -> usize { self.0.shared_model_bytes }

    pub fn atlas_pages(&self) -> usize { self.0.atlas_pages() }

    pub fn atlas_bytes(&self) -> f64 { self.0.atlas_bytes() as f64 }

    pub fn materials(&self) -> Result<String, JsValue> {
        Ok(serde_json::to_string(self.0.materials()).map_err(|e| e.to_string())?)
    }

    pub fn validate_models(&self) -> Result<String, JsValue> {
        Ok(serde_json::to_string(&self.0.validate_models()).map_err(|e| e.to_string())?)
    }

    pub fn validate_tile(&self, packed: &[u8]) -> Result<String, JsValue> {
        let tile = crate::packed::decode_tile(packed)?;
        Ok(serde_json::to_string(&self.0.validate_input(tile)).map_err(|e| e.to_string())?)
    }

    pub fn measure(&self, packed: &[u8]) -> Result<String, JsValue> {
        let tile = crate::packed::decode_tile(packed)?;
        Ok(serde_json::to_string(&self.0.measure_input(tile)?).map_err(|e| e.to_string())?)
    }

    pub fn measure_parts(&self, packed: &[u8], counts: &str) -> Result<String, JsValue> {
        let tile = crate::packed::decode_tile(packed)?;
        let parts: Vec<[usize; 2]> = json(counts)?;
        Ok(serde_json::to_string(&self.0.measure_input_parts(tile, &parts)?).map_err(|e| e.to_string())?)
    }
}

#[wasm_bindgen]
pub struct BuildingRules(crate::buildings::Program);

#[wasm_bindgen]
pub fn read_building_program(manifest: &str, sources: &str) -> Result<BuildingRules, JsValue> {
    let sources: Vec<crate::Source> = json(sources)?;
    crate::read_building_program(&json(manifest)?, &sources).map(BuildingRules).map_err(|e| e.to_string().into())
}

#[wasm_bindgen]
impl BuildingRules {
    pub fn materials(&self) -> Result<String, JsValue> {
        Ok(serde_json::to_string(self.0.materials()).map_err(|e| e.to_string())?)
    }

    pub fn compile_buildings(&self, site: &str, seed: u32, color_limit: u32) -> Result<String, JsValue> {
        let plans = crate::buildings::compile_with_colors(&json(site)?, &self.0, seed, color_limit)
            .map_err(|e| e.to_string())?;
        Ok(serde_json::to_string(&plans).map_err(|e| e.to_string())?)
    }
}

#[wasm_bindgen]
pub fn read_pack(json: &str) -> Result<String, JsValue> {
    let source = serde_json::from_str(json).map_err(|e| e.to_string())?;
    Ok(serde_json::to_string(&crate::read_pack(&source)?).map_err(|e| e.to_string())?)
}

#[wasm_bindgen]
pub fn read_region(json: &str, name: &str) -> Result<String, JsValue> {
    let source = serde_json::from_str(json).map_err(|e| e.to_string())?;
    Ok(serde_json::to_string(&crate::read_region(&source, name)?).map_err(|e| e.to_string())?)
}

enum TileStep {
    Building(Tile, TileBuild<GpuVertex>),
    Writing(gpu::VertexUpload),
}

fn tile_error(message: String) -> JsValue {
    if message == crate::tiles::VERTEX_LIMIT || message == crate::geometry::GEOMETRY_LIMIT {
        let error = RangeError::new(&message);
        error.set_name("TileVertexLimitError");
        return error.into();
    }
    message.into()
}

#[wasm_bindgen]
pub struct TileUpload {
    pending: crate::tiles::Pending<gpu::TileBuffer>,
    step: Option<TileStep>,
    expected: Option<crate::TileCost>,
    plants: Option<Vec<u8>>,
}

#[wasm_bindgen]
impl TileUpload {
    pub fn more(&self) -> bool { matches!(self.step, Some(TileStep::Writing(_))) }
}

#[wasm_bindgen]
pub struct CanvasRenderer {
    engine: gpu::Engine,
    capture: Option<gpu::capture::Job>,
    surface: Surface<'static>,
    config: SurfaceConfiguration,
    standard: TextureFormat,
    canvas: HtmlCanvasElement,
    configured: bool,
}

#[wasm_bindgen]
pub async fn open(canvas: HtmlCanvasElement, samples: u32, indirect_light: bool,
                  tile_budget_bytes: u32, extended: bool, shadow_size: u32,
                  vertex_limit: u32, timings: bool, near_shadow_size: u32, spot_shadow_size: u32,
                  close_view: bool) -> Result<CanvasRenderer, JsValue> {
    let instance = Instance::new(&InstanceDescriptor {
        backends: Backends::BROWSER_WEBGPU, ..Default::default()
    });
    let surface = instance.create_surface(SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| e.to_string())?;
    let adapter = gpu::adapter(&instance, Some(&surface)).await?;
    let (device, queue) = gpu::request_device(&adapter, timings).await?;
    // WebGPU surface dimensions must be nonzero.
    let size = surface::size(canvas.width(), canvas.height())?.unwrap_or(gpu::extent(1, 1)?);
    let mut config = surface.get_default_config(&adapter, size.width, size.height)
        .ok_or("no canvas format")?;
    let standard = config.format;
    if extended { config.format = gpu::HDR; }
    let mut engine = gpu::Engine::new(device, queue, config.format, size, samples, indirect_light,
        gpu::ShadowSizes { far: shadow_size, near: near_shadow_size, spot: spot_shadow_size }, gpu::Depth::camera(close_view))?;
    engine.tile_budget_bytes = u64::from(tile_budget_bytes);
    engine.vertex_limit = vertex_limit as usize;
    if timings { engine.measure(); }
    let mut renderer = CanvasRenderer { engine, surface, config, standard, canvas, configured: false, capture: None };
    renderer.sync_surface(false, extended, samples)?;
    Ok(renderer)
}

impl CanvasRenderer {
    fn install(&mut self, text: &str, sea: Option<[&[f32]; 2]>, foliage: Option<(Foliage, gpu::Assets)>, pages: JsValue, budget: Option<u32>) -> Result<(), JsValue> {
        let fetch = |digest: &str| -> crate::Result<Option<Vec<u8>>> {
            if pages.is_undefined() { return Ok(None); }
            let value = Reflect::get(&pages, &JsValue::from_str(digest)).map_err(|_| "cannot read atlas bytes")?;
            if value.is_undefined() { return Ok(None); }
            let bytes = value.dyn_into::<Uint8Array>().map_err(|_| "expected Uint8Array")?;
            if bytes.length() as usize != crate::atlas::RAW_BYTES {
                return Err(format!("expected {} bytes, got {}", crate::atlas::RAW_BYTES, bytes.length()));
            }
            Ok(Some(bytes.to_vec()))
        };
        let (mut scene, tiles) = json::<SceneInput>(text)?.split();
        if let Some([depth, exposure]) = sea {
            let floor = scene.sea_floor.as_mut().ok_or("missing seaFloor")?;
            floor.depth = depth.to_vec();
            floor.exposure = exposure.to_vec();
        }
        match self.engine.load_with((scene, tiles), foliage, budget, fetch) {
            Ok(()) => Ok(()),
            Err(crate::atlas::LoadError::Invalid(message)) => Err(message.into()),
            Err(crate::atlas::LoadError::Limit(issue)) => Err(JSON::parse(&serde_json::to_string(&issue).map_err(|e| e.to_string())?)?),
        }
    }

    fn start(&self, upload: &mut TileUpload, id: &str, input: TileInput) -> Result<(), JsValue> {
        let (tile, uv) = input.split();
        if tile.id != id { return Err("tile ID changed during serialization".into()); }
        if upload.step.is_some() { return Err("unfinished tile upload".into()); }
        let lib = self.engine.library()?;
        let build = TileBuild::<GpuVertex>::begin(lib, &tile, Some(&self.engine.models))?.with_uv(lib, &tile, uv)?;
        upload.step = Some(TileStep::Building(tile, build));
        Ok(())
    }

    fn write(&self, upload: &mut TileUpload, sliced: bool) -> crate::Result<()> {
        let mut writing = match upload.step.take().ok_or("missing tile upload")? {
            TileStep::Building(tile, build) => {
                let geometry = build.finish()?;
                if upload.expected.take().is_some_and(|cost| cost != geometry.cost()) {
                    return Err("worker geometry cost mismatch".into());
                }
                let writing = self.engine.stage_tile(&mut upload.pending, tile, geometry)?;
                if let Some(plants) = upload.plants.take() { self.engine.stage_plants(&mut upload.pending, &plants)?; }
                writing
            }
            TileStep::Writing(writing) => writing,
        };
        let buffer = upload.pending.last_buffer().ok_or("missing tile buffer")?;
        if !writing.write(&self.engine.queue, buffer, sliced)? {
            upload.step = Some(TileStep::Writing(writing));
        }
        Ok(())
    }
}

impl Drop for CanvasRenderer {
    fn drop(&mut self) {
        self.engine.device.destroy();
    }
}

#[wasm_bindgen]
impl CanvasRenderer {
    pub fn load(&mut self, json: &str, pages: JsValue, budget: Option<u32>) -> Result<(), JsValue> {
        self.install(json, None, None, pages, budget)
    }

    /// Loads the sea floor samples beside the text. The current scene survives a failed load.
    pub fn load_with_sea_floor(&mut self, json: &str, depth: &[f32], exposure: &[f32],
                               pages: JsValue, budget: Option<u32>) -> Result<(), JsValue> {
        self.install(json, Some([depth, exposure]), None, pages, budget)
    }

    /// The current scene survives a failed load.
    #[allow(clippy::too_many_arguments)]
    pub fn load_with_foliage(&mut self, json: &str, manifest: &str, a: &[u8], b: &[u8], c: &[u8], d: &[u8],
                             pages: JsValue, budget: Option<u32>) -> Result<(), JsValue> {
        self.install(json, None, Some((Foliage::read(manifest)?, [a, b, c, d])), pages, budget)
    }

    /// Plants become visible with the last prepared tile.
    pub fn prepare_plants(&self, upload: &mut TileUpload, bytes: Vec<u8>) -> Result<(), JsValue> {
        if !matches!(upload.step, Some(TileStep::Building(..))) { return Err("missing tile geometry".into()); }
        upload.plants = Some(bytes);
        Ok(())
    }

    /// Returns plant totals, visible counts by level, draw counts and GPU byte counts.
    pub fn foliage_stats(&self) -> Option<Vec<f64>> {
        self.engine.foliage_stats().map(|s| std::iter::once(s.plants).chain(s.levels).chain([s.patches]).chain(s.draws).map(f64::from).chain(s.bytes.map(|b| b as f64)).collect())
    }

    pub fn timings(&self) -> Option<Vec<f64>> {
        self.capture.as_ref().map_or_else(|| self.engine.timings(), |job| job.live_timings()).map(|t| t.to_vec())
    }

    /// Returns newly completed frames with GPU span and per-part times in milliseconds.
    pub fn measured(&self) -> Vec<f64> {
        let rows = self.capture.as_ref().map_or_else(|| self.engine.measured(), |job| job.live_measured());
        measurements(rows)
    }

    pub fn set_byte_table(&mut self, size: u32, data: &[u8]) -> Result<(), JsValue> {
        Ok(self.engine.set_table(Some((size, gpu::Table::Bytes(data))))?)
    }

    pub fn set_float_table(&mut self, size: u32, data: &[f32]) -> Result<(), JsValue> {
        Ok(self.engine.set_table(Some((size, gpu::Table::Floats(data))))?)
    }

    pub fn clear_table(&mut self) -> Result<(), JsValue> { Ok(self.engine.set_table(None)?) }

    pub fn weather_memory(&self) -> Vec<f64> {
        self.engine.weather_memory().map(|b| b as f64).to_vec()
    }

    pub fn set_weather_terrain(&mut self, transform: &[f32], heights: &[f32], moisture: &[f32], valid: &[u8]) -> Result<(), JsValue> {
        Ok(self.engine.set_weather_terrain(transform, heights, moisture, valid)?)
    }

    pub fn tile_memory(&self) -> Vec<f64> { self.engine.tile_memory() }

    pub fn gpu_info(&self) -> Vec<f64> {
        let limits = self.engine.device.limits();
        vec![
            self.engine.known_gpu_bytes() as f64,
            f64::from(limits.max_texture_dimension_2d),
            limits.max_buffer_size as f64,
            limits.max_storage_buffer_binding_size as f64,
        ]
    }

    pub fn tile_corners(&self) -> usize { self.engine.tile_corners() }

    pub fn prepare_pipelines(&mut self, city_lights: bool, weather: bool) -> Result<(), JsValue> {
        if self.capture.is_some() { return Err("capture already active".into()); }
        Ok(self.engine.prepare_pipelines(city_lights, weather)?)
    }

    pub fn draw_tile_prefix(&mut self, prefix: String) { self.engine.draw_tile_prefix = prefix; }

    pub fn draw_ranges(&self) -> Result<String, JsValue> {
        Ok(serde_json::to_string(&self.engine.ranges).map_err(|e| e.to_string())?)
    }

    pub fn begin_tiles(&self, json: &str, replace: bool, additions: Option<String>) -> Result<TileUpload, JsValue> {
        let ids = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let pending = if let Some(add) = additions {
            crate::tiles::Pending::exchange(ids, serde_json::from_str(&add).map_err(|e| e.to_string())?)?
        } else {
            crate::tiles::Pending::new(ids, if replace { Edit::Replace } else { Edit::Add })?
        };
        Ok(TileUpload { pending, step: None, expected: None, plants: None })
    }

    pub fn prepare_tile(&self, upload: &mut TileUpload, id: &str, json: &str) -> Result<(), JsValue> {
        self.start(upload, id, serde_json::from_str(json).map_err(|e| e.to_string())?)
    }

    pub fn prepare_packed_tile(&self, upload: &mut TileUpload, id: &str, bytes: &[u8], expected: Option<String>) -> Result<(), JsValue> {
        upload.expected = expected.as_deref().map(json).transpose()?;
        self.start(upload, id, crate::packed::decode_tile(bytes)?)
    }

    pub fn bake_tile(&self, upload: &mut TileUpload, sliced: bool) -> Result<bool, JsValue> {
        let Some(TileStep::Building(tile, build)) = &mut upload.step else {
            return Err("missing tile geometry".into());
        };
        let quota = match (sliced, upload.expected.is_some()) {
            (false, _) => usize::MAX,
            (true, false) => 3 * 16384,
            (true, true) => 3 * 4096,
        };
        let done = build.expand(self.engine.library()?, tile, quota, Some(&self.engine.models)).map_err(tile_error)?;
        if !done {
            self.engine.check_budget(&upload.pending, build.vertex_count()).map_err(tile_error)?;
        }
        Ok(done)
    }

    pub fn transfer_tile(&self, mut upload: TileUpload, sliced: bool) -> Result<Promise, JsValue> {
        let device = &self.engine.device;
        device.push_error_scope(ErrorFilter::OutOfMemory);
        device.push_error_scope(ErrorFilter::Validation);
        let prepared = self.write(&mut upload, sliced);
        let validation = device.pop_error_scope();
        let memory = device.pop_error_scope();
        prepared.map_err(tile_error)?;
        Ok(future_to_promise(async move {
            if let Some(error) = validation.await.or(memory.await) {
                return Err(error.to_string().into());
            }
            Ok(upload.into())
        }))
    }

    pub fn commit_tile(&mut self, upload: TileUpload) -> Result<(), JsValue> {
        if upload.step.is_some() { return Err("unfinished tile upload".into()); }
        self.engine.commit_tile(upload.pending).map_err(tile_error)
    }

    pub fn remove_tile(&mut self, id: &str) -> Result<bool, JsValue> {
        Ok(self.engine.remove_tile(id)?)
    }

    // Apply canvas tone mapping after surface configuration and before acquiring the presentation texture.
    pub fn sync_surface(&mut self, reset: bool, extended: bool, samples: u32) -> Result<bool, JsValue> {
        let Some(size) = surface::size(self.canvas.width(), self.canvas.height())? else {
            self.configured = false;
            return Ok(false);
        };
        let format = if extended { gpu::HDR } else { self.standard };
        let output_changed = self.config.format != format;
        self.engine.reconfigure(size, samples, format, output_changed)?;
        if output_changed || size.width != self.config.width || size.height != self.config.height {
            self.config.format = format;
            self.config.width = size.width;
            self.config.height = size.height;
            self.configured = false;
        }
        if reset || !self.configured {
            self.surface.configure(&self.engine.device, &self.config);
            self.configured = true;
        }
        Ok(true)
    }

    pub fn draw(&mut self, json: &str, peak: f32) -> Result<bool, JsValue> {
        let close = self.close_view(json)?;
        self.present(decode_frame(json)?, close.as_ref(), peak)
    }

    pub fn draw_packed(&mut self, header: &str, poses: &[f32], peak: f32) -> Result<bool, JsValue> {
        self.present(crate::packed::unpack_frame(header, poses)?, None, peak)
    }

    pub fn draw_precise(&mut self, header: &str, poses: &[f64], peak: f32) -> Result<bool, JsValue> {
        let (input, close) = crate::packed::unpack_precise(header, poses)?;
        self.present(input, Some(&close), peak)
    }
}

impl CanvasRenderer {
    fn close_view(&self, json: &str) -> Result<Option<crate::CloseView>, JsValue> {
        Ok((self.engine.depth == gpu::Depth::Reversed).then(|| crate::packed::close_view(json)).transpose()?)
    }

    fn present(&mut self, input: FrameInput, close: Option<&crate::CloseView>, peak: f32) -> Result<bool, JsValue> {
        if !(1.0..=8.0).contains(&peak) { return Err("invalid display peak".into()); }
        self.engine.display_peak = peak;
        let (frame, dynamics) = input.into_parts();
        let Some(image) = surface::acquire(
            || self.surface.get_current_texture(),
            || self.surface.configure(&self.engine.device, &self.config),
        )? else { return Ok(false); };
        if image.suboptimal { self.configured = false; }
        self.engine.draw(&frame, dynamics.as_ref(), &image.texture.create_view(&Default::default()), close)?;
        image.present();
        Ok(true)
    }
}

fn decode_frame(json: &str) -> Result<FrameInput, JsValue> {
    Ok(serde_json::from_str(json).map_err(|e| e.to_string())?)
}

#[wasm_bindgen]
pub fn validate_frame(json: &str) -> Result<(), JsValue> {
    let (frame, dynamics) = decode_frame(json)?.into_parts();
    Ok(crate::validate_frame(&frame, dynamics.as_ref())?)
}

#[wasm_bindgen]
pub fn bake(json: &str) -> Result<Vec<f32>, JsValue> {
    Ok(crate::bake(self::json::<SceneInput>(json)?.into_base()?)?)
}

#[wasm_bindgen]
pub fn decision(seed: u32, feature: &str, domain: &str, draw: u32) -> u32 {
    crate::decision(seed, feature, domain, draw)
}

fn json<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, JsValue> { Ok(serde_json::from_str(text).map_err(|e| e.to_string())?) }

#[wasm_bindgen]
pub fn read_foliage(manifest: &str) -> Result<String, JsValue> {
    let foliage = Foliage::read(manifest)?;
    Ok(serde_json::json!({ "forms": foliage.forms, "rules": foliage.rules }).to_string())
}

/// Exposes packed tile bytes and a JSON list of dropped plant keys.
#[wasm_bindgen]
pub struct Planted { bytes: Vec<u8>, dropped: String, count: usize }

#[wasm_bindgen]
impl Planted {
    pub fn count(&self) -> usize { self.count }
    pub fn bytes(&mut self) -> Vec<u8> { std::mem::take(&mut self.bytes) }
    pub fn dropped(&self) -> String { self.dropped.clone() }
}

#[wasm_bindgen]
pub fn compile_foliage(site: &str, manifest: &str, seed: u32) -> Result<Planted, JsValue> {
    let compiled = foliage::compile_foliage(&json(site)?, &Foliage::read(manifest)?, seed)?;
    Ok(Planted {
        bytes: foliage::pack_foliage(&compiled.tile)?, count: compiled.tile.plants.len(),
        dropped: serde_json::to_string(&compiled.dropped).map_err(|e| e.to_string())?,
    })
}

/// Returns the planted tile as JSON.
#[wasm_bindgen]
pub fn unpack_foliage(bytes: &[u8]) -> Result<String, JsValue> {
    let tile = foliage::unpack_foliage(bytes, foliage::MAX_FORMS)?;
    let turn = std::f32::consts::TAU / 65536.;
    let plants: Vec<_> = tile.plants.iter().map(|p| serde_json::json!({
        "id": tile.ids[p.id_index as usize], "form": p.form, "flags": p.flags, "at": p.at, "height": f32::from(p.height_cm) / 100.,
        "diameter": [f32::from(p.major_cm) / 100., f32::from(p.minor_cm) / 100.], "yaw": f32::from(p.yaw_turn) * turn, "seed": p.seed,
    })).collect();
    Ok(serde_json::json!({
        "id": tile.id, "revision": tile.revision, "terrainRevision": tile.terrain_revision, "originId": tile.origin_id,
        "registryHash": tile.registry_hash, "bounds": tile.bounds, "plants": plants,
    }).to_string())
}

fn measurements(rows: Vec<gpu::Measured>) -> Vec<f64> {
    rows.into_iter().flat_map(|(frame, parts, span)| [frame as f64, span].into_iter().chain(parts)).collect()
}

// The host can cancel or dispose of the renderer while a GPU sample is in flight.
#[wasm_bindgen]
impl CanvasRenderer {
    pub fn begin_capture(&mut self, input: &str, options: &str) -> Result<Promise, JsValue> {
        if self.capture.is_some() { return Err("capture already active".into()); }
        let close = self.close_view(input)?;
        let input = decode_frame(input)?;
        let options = json(options)?;
        let device = self.engine.device.clone();
        device.push_error_scope(ErrorFilter::OutOfMemory);
        device.push_error_scope(ErrorFilter::Validation);
        let job = gpu::capture::Job::begin(&mut self.engine, input, options, close);
        let validation = device.pop_error_scope();
        let memory = device.pop_error_scope();
        self.capture = Some(job?);
        Ok(future_to_promise(async move {
            if let Some(error) = validation.await.or(memory.await) { return Err(error.to_string().into()); }
            Ok(JsValue::UNDEFINED)
        }))
    }

    pub fn capture_sample(&mut self) -> Result<Promise, JsValue> {
        let job = self.capture.as_mut().ok_or("no capture in progress")?;
        let device = self.engine.device.clone();
        device.push_error_scope(ErrorFilter::OutOfMemory);
        device.push_error_scope(ErrorFilter::Validation);
        let result = job.sample(&mut self.engine);
        let validation = device.pop_error_scope();
        let memory = device.pop_error_scope();
        let (buffer, last) = result?;
        let end = if last { buffer.size() } else { 4 };
        let mapped = Promise::new(&mut |resolve, reject| {
            let lifetime = job.readback_lifetime();
            let read = buffer.clone();
            buffer.slice(..end).map_async(MapMode::Read, move |result| {
                if let Err(error) = result {
                    let _ = reject.call1(&JsValue::UNDEFINED, &error.to_string().into());
                    return;
                }
                if lifetime.upgrade().is_none() {
                    let _ = reject.call1(&JsValue::UNDEFINED, &"capture ended".into());
                    return;
                }
                let data = if last {
                    let bytes = read.slice(..).get_mapped_range();
                    wasm_bindgen_futures::js_sys::Uint8Array::from(&bytes[..]).into()
                } else { JsValue::UNDEFINED };
                read.unmap();
                let _ = resolve.call1(&JsValue::UNDEFINED, &data);
            });
        });
        Ok(future_to_promise(async move {
            let result = wasm_bindgen_futures::JsFuture::from(mapped).await;
            if let Some(error) = validation.await.or(memory.await) { return Err(error.to_string().into()); }
            result
        }))
    }

    pub fn capture_timings_pending(&self) -> bool {
        self.capture.as_ref().is_some_and(|job| job.timings_pending(&self.engine))
    }

    pub fn capture_log(&self) -> Vec<f64> {
        if self.capture.is_none() { return Vec::new(); }
        measurements(self.engine.measured())
    }

    pub fn capture_bytes(&self) -> f64 {
        self.capture.as_ref().map_or(0., |job| job.bytes(&self.engine) as f64)
    }

    pub fn end_capture(&mut self) {
        if let Some(job) = self.capture.take() { job.end(&mut self.engine); }
    }
}
