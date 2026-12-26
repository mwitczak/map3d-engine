use crate::{foliage::{self, Foliage}, geometry::{GpuVertex, TileBuild}, gpu, surface, tiles::Edit, FrameInput, Scene, Tile};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{future_to_promise, js_sys::{Promise, RangeError}};
use web_sys::HtmlCanvasElement;
use wgpu::*;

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
    /// What grows on the tile that comes next.
    plants: Option<Vec<u8>>,
}

#[wasm_bindgen]
impl TileUpload {
    pub fn more(&self) -> bool { matches!(self.step, Some(TileStep::Writing(_))) }
}

#[wasm_bindgen]
pub struct CanvasRenderer {
    engine: gpu::Engine,
    surface: Surface<'static>,
    config: SurfaceConfiguration,
    standard: TextureFormat,
    canvas: HtmlCanvasElement,
    configured: bool,
}

#[wasm_bindgen]
pub async fn open(canvas: HtmlCanvasElement, samples: u32, indirect_light: bool,
                  tile_budget_bytes: u32, extended: bool, shadow_size: u32,
                  vertex_limit: u32, timings: bool, near_shadow_size: u32, spot_shadow_size: u32) -> Result<CanvasRenderer, JsValue> {
    let instance = Instance::new(&InstanceDescriptor {
        backends: Backends::BROWSER_WEBGPU, ..Default::default()
    });
    let surface = instance.create_surface(SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| e.to_string())?;
    let adapter = gpu::adapter(&instance, Some(&surface)).await?;
    let (device, queue) = gpu::request_device(&adapter, timings).await?;
    // Keep scene loading available while the canvas is hidden. Never configure a zero surface.
    let size = surface::size(canvas.width(), canvas.height())?.unwrap_or(gpu::extent(1, 1)?);
    let mut config = surface.get_default_config(&adapter, size.width, size.height)
        .ok_or("no canvas format")?;
    let standard = config.format;
    if extended { config.format = gpu::HDR; }
    let mut engine = gpu::Engine::new(device, queue, config.format, size, samples, indirect_light,
        gpu::ShadowSizes { far: shadow_size, near: near_shadow_size, spot: spot_shadow_size })?;
    engine.tile_budget_bytes = u64::from(tile_budget_bytes);
    engine.vertex_limit = vertex_limit as usize;
    if timings { engine.measure(); }
    let mut renderer = CanvasRenderer { engine, surface, config, standard, canvas, configured: false };
    renderer.sync_surface(false, extended, samples)?;
    Ok(renderer)
}

impl CanvasRenderer {
    fn start(&self, upload: &mut TileUpload, id: &str, tile: Tile) -> Result<(), JsValue> {
        if tile.id != id { return Err("tile ID changed during serialization".into()); }
        if upload.step.is_some() { return Err("unfinished tile upload".into()); }
        let build = TileBuild::begin(self.engine.library()?, &tile, Some(&self.engine.models))?;
        upload.step = Some(TileStep::Building(tile, build));
        Ok(())
    }

    fn write(&self, upload: &mut TileUpload, sliced: bool) -> crate::Result<()> {
        let mut writing = match upload.step.take().ok_or("missing tile upload")? {
            TileStep::Building(tile, build) => {
                let writing = self.engine.stage_tile(&mut upload.pending, tile, build.finish()?)?;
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
    pub fn load(&mut self, json: &str) -> Result<(), JsValue> {
        let scene: Scene = serde_json::from_str(json).map_err(|e| e.to_string())?;
        Ok(self.engine.load(scene)?)
    }

    /// Load a scene with the forms of its plants, or keep the current one if anything about them is wrong.
    #[allow(clippy::too_many_arguments)]
    pub fn load_with_foliage(&mut self, json: &str, manifest: &str, a: &[u8], b: &[u8], c: &[u8], d: &[u8]) -> Result<(), JsValue> {
        Ok(self.engine.load_with(self::json::<Scene>(json)?, Some((Foliage::read(manifest)?, [a, b, c, d])))?)
    }

    /// Plants for the tile that was prepared last. They appear together with it.
    pub fn prepare_plants(&self, upload: &mut TileUpload, bytes: Vec<u8>) -> Result<(), JsValue> {
        if !matches!(upload.step, Some(TileStep::Building(..))) { return Err("missing tile geometry".into()); }
        upload.plants = Some(bytes);
        Ok(())
    }

    /// Plants of all tiles, those in view at each level, draw calls of the view and of the rest, and bytes of records, textures and lists.
    pub fn foliage_stats(&self) -> Option<Vec<f64>> {
        self.engine.foliage_stats().map(|s| std::iter::once(s.plants).chain(s.levels).chain([s.patches]).chain(s.draws).map(f64::from).chain(s.bytes.map(|b| b as f64)).collect())
    }

    pub fn timings(&self) -> Option<Vec<f64>> { self.engine.timings().map(|t| t.to_vec()) }

    /// For every frame whose result arrived since the last call: its number, then the time of each part.
    pub fn measured(&self) -> Vec<f64> {
        self.engine.measured().into_iter().flat_map(|(frame, parts)| [frame as f64].into_iter().chain(parts)).collect()
    }

    pub fn set_byte_table(&mut self, size: u32, data: &[u8]) -> Result<(), JsValue> {
        Ok(self.engine.set_table(Some((size, gpu::Table::Bytes(data))))?)
    }

    pub fn set_float_table(&mut self, size: u32, data: &[f32]) -> Result<(), JsValue> {
        Ok(self.engine.set_table(Some((size, gpu::Table::Floats(data))))?)
    }

    pub fn clear_table(&mut self) -> Result<(), JsValue> { Ok(self.engine.set_table(None)?) }

    pub fn tile_memory(&self) -> Vec<f64> { self.engine.tile_memory() }

    pub fn begin_tiles(&self, json: &str, replace: bool) -> Result<TileUpload, JsValue> {
        let ids = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let edit = if replace { Edit::Replace } else { Edit::Add };
        Ok(TileUpload {
            pending: crate::tiles::Pending::new(ids, edit)?, step: None, plants: None,
        })
    }

    pub fn prepare_tile(&self, upload: &mut TileUpload, id: &str, json: &str) -> Result<(), JsValue> {
        self.start(upload, id, serde_json::from_str(json).map_err(|e| e.to_string())?)
    }

    pub fn prepare_packed_tile(&self, upload: &mut TileUpload, id: &str, bytes: &[u8]) -> Result<(), JsValue> {
        self.start(upload, id, crate::unpack_tile(bytes)?)
    }

    pub fn bake_tile(&self, upload: &mut TileUpload, sliced: bool) -> Result<bool, JsValue> {
        let Some(TileStep::Building(tile, build)) = &mut upload.step else {
            return Err("missing tile geometry".into());
        };
        let quota = if sliced { 3 * 16384 } else { usize::MAX };
        let done = build.expand(self.engine.library()?, tile, quota, Some(&self.engine.models)).map_err(tile_error)?;
        if !done {
            self.engine.check_budget(&upload.pending, build.vertex_count()).map_err(tile_error)?;
        }
        Ok(done)
    }

    // Pop both scopes synchronously. The promise owns the candidates, never a
    // borrow of the renderer. Drawing and disposal stay legal while it waits.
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

    // The host applies the canvas tone mapping choice after wgpu configures
    // the surface and before the browser acquires the presentation texture.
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
        self.present(decode_frame(json)?, peak)
    }

    pub fn draw_packed(&mut self, header: &str, poses: &[f32], peak: f32) -> Result<bool, JsValue> {
        self.present(crate::packed::unpack_frame(header, poses)?, peak)
    }
}

impl CanvasRenderer {
    fn present(&mut self, input: FrameInput, peak: f32) -> Result<bool, JsValue> {
        if !(1.0..=8.0).contains(&peak) { return Err("invalid display peak".into()); }
        self.engine.display_peak = peak;
        let (frame, dynamics) = input.into_parts();
        let Some(image) = surface::acquire(
            || self.surface.get_current_texture(),
            || self.surface.configure(&self.engine.device, &self.config),
        )? else { return Ok(false); };
        if image.suboptimal { self.configured = false; }
        self.engine.draw(&frame, dynamics.as_ref(), &image.texture.create_view(&Default::default()))?;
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
    Ok(crate::bake(serde_json::from_str(json).map_err(|e| e.to_string())?)?)
}

#[wasm_bindgen]
pub fn decision(seed: u32, feature: &str, domain: &str, draw: u32) -> u32 {
    crate::decision(seed, feature, domain, draw)
}

fn json<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, JsValue> { Ok(serde_json::from_str(text).map_err(|e| e.to_string())?) }

/// Check a foliage manifest and return its forms and rules.
#[wasm_bindgen]
pub fn read_foliage(manifest: &str) -> Result<String, JsValue> {
    let foliage = Foliage::read(manifest)?;
    Ok(serde_json::json!({ "forms": foliage.forms, "rules": foliage.rules }).to_string())
}

/// The bytes of a planted tile. The keys of dropped plants follow as JSON.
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

/// A planted tile as JSON, for tools and tests.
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
