use crate::{gpu, surface, tiles::Edit, FrameInput, Scene, Tile};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{future_to_promise, js_sys::Promise};
use web_sys::HtmlCanvasElement;
use wgpu::*;

#[wasm_bindgen]
pub fn read_pack(json: &str) -> Result<String, JsValue> {
    let source = serde_json::from_str(json).map_err(|e| e.to_string())?;
    Ok(serde_json::to_string(&crate::read_pack(&source)?).map_err(|e| e.to_string())?)
}

#[wasm_bindgen]
pub struct TileUpload {
    pending: crate::tiles::Pending<gpu::GpuTile>,
}

#[wasm_bindgen]
pub struct CanvasRenderer {
    engine: gpu::Engine,
    surface: Surface<'static>,
    config: SurfaceConfiguration,
    canvas: HtmlCanvasElement,
    configured: bool,
}

#[wasm_bindgen]
pub async fn open(canvas: HtmlCanvasElement) -> Result<CanvasRenderer, JsValue> {
    let instance = Instance::new(&InstanceDescriptor {
        backends: Backends::BROWSER_WEBGPU, ..Default::default()
    });
    let surface = instance.create_surface(SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| e.to_string())?;
    let adapter = gpu::adapter(&instance, Some(&surface)).await?;
    let (device, queue) = gpu::request_device(&adapter).await?;
    // Keep scene loading available while the canvas is hidden. Never configure a zero surface.
    let size = surface::size(canvas.width(), canvas.height())?.unwrap_or(gpu::extent(1, 1)?);
    let config = surface.get_default_config(&adapter, size.width, size.height)
        .ok_or("no canvas format")?;
    let engine = gpu::Engine::new(device, queue, config.format, size)?;
    let mut renderer = CanvasRenderer { engine, surface, config, canvas, configured: false };
    renderer.prepare(false)?;
    Ok(renderer)
}

impl CanvasRenderer {
    fn prepare(&mut self, reset: bool) -> Result<bool, JsValue> {
        let Some(size) = surface::size(self.canvas.width(), self.canvas.height())? else {
            self.configured = false;
            return Ok(false);
        };
        if size != self.engine.size {
            self.engine.resize(size);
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

    pub fn model_names(&self) -> Result<String, JsValue> {
        Ok(self.engine.model_names_json()?)
    }

    pub fn begin_tiles(&self, json: &str, replace: bool) -> Result<TileUpload, JsValue> {
        let ids = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let edit = if replace { Edit::Replace } else { Edit::Add };
        Ok(TileUpload { pending: crate::tiles::Pending::new(ids, edit)? })
    }

    // Pop both scopes synchronously. The promise owns the candidates, never a
    // borrow of the renderer. Drawing and disposal stay legal while it waits.
    pub fn prepare_tile(&self, mut upload: TileUpload, id: &str, json: &str) -> Result<Promise, JsValue> {
        let tile: Tile = serde_json::from_str(json).map_err(|e| e.to_string())?;
        if tile.id != id { return Err("tile ID changed during serialization".into()); }
        let device = &self.engine.device;
        device.push_error_scope(ErrorFilter::OutOfMemory);
        device.push_error_scope(ErrorFilter::Validation);
        let prepared = self.engine.prepare_tile(&mut upload.pending, tile);
        let validation = device.pop_error_scope();
        let memory = device.pop_error_scope();
        prepared?;
        Ok(future_to_promise(async move {
            if let Some(error) = validation.await.or(memory.await) {
                return Err(error.to_string().into());
            }
            Ok(upload.into())
        }))
    }

    pub fn prepare_tile_binary(
        &self,
        mut upload: TileUpload,
        id: &str,
        meta_json: &str,
        vertices: &[f32],
        indices: &[u32],
    ) -> Result<Promise, JsValue> {
        let meta: crate::geometry::BinaryTileMeta =
            serde_json::from_str(meta_json).map_err(|e| e.to_string())?;
        if meta.id != id { return Err("tile ID changed during serialization".into()); }
        let device = &self.engine.device;
        device.push_error_scope(ErrorFilter::OutOfMemory);
        device.push_error_scope(ErrorFilter::Validation);
        let prepared = self.engine.prepare_tile_binary(&mut upload.pending, &meta, vertices, indices);
        let validation = device.pop_error_scope();
        let memory = device.pop_error_scope();
        prepared?;
        Ok(future_to_promise(async move {
            if let Some(error) = validation.await.or(memory.await) {
                return Err(error.to_string().into());
            }
            Ok(upload.into())
        }))
    }

    pub fn commit_tile(&mut self, upload: TileUpload) -> Result<(), JsValue> {
        Ok(self.engine.commit_tile(upload.pending)?)
    }

    pub fn remove_tile(&mut self, id: &str) -> Result<bool, JsValue> {
        Ok(self.engine.remove_tile(id)?)
    }

    pub fn draw(&mut self, json: &str, reset: bool) -> Result<bool, JsValue> {
        if !self.prepare(reset)? { return Ok(false); }
        let (frame, dynamics) = decode_frame(json)?.into_parts();
        let Some(image) = surface::acquire(
            || self.surface.get_current_texture(),
            || self.surface.configure(&self.engine.device, &self.config),
        )? else { return Ok(false); };
        if image.suboptimal { self.configured = false; }
        self.engine.draw(&frame, dynamics.as_ref(), &image.texture.create_view(&Default::default()))?;
        image.present();
        Ok(true)
    }

    pub fn draw_binary(&mut self, camera: &[f32], actors: &[f32], reset: bool) -> Result<bool, JsValue> {
        if !self.prepare(reset)? { return Ok(false); }
        let Some(image) = surface::acquire(
            || self.surface.get_current_texture(),
            || self.surface.configure(&self.engine.device, &self.config),
        )? else { return Ok(false); };
        if image.suboptimal { self.configured = false; }
        self.engine.draw_binary(camera, actors, &image.texture.create_view(&Default::default()))?;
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
