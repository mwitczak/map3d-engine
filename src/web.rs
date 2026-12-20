use crate::{gpu, surface, Frame, Scene};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;
use wgpu::*;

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

    pub fn draw(&mut self, json: &str, reset: bool) -> Result<bool, JsValue> {
        if !self.prepare(reset)? { return Ok(false); }
        let frame: Frame = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let Some(image) = surface::acquire(
            || self.surface.get_current_texture(),
            || self.surface.configure(&self.engine.device, &self.config),
        )? else { return Ok(false); };
        if image.suboptimal { self.configured = false; }
        self.engine.draw(&frame, &image.texture.create_view(&Default::default()))?;
        image.present();
        Ok(true)
    }
}

#[wasm_bindgen]
pub fn bake(json: &str) -> Result<Vec<f32>, JsValue> {
    Ok(crate::bake(serde_json::from_str(json).map_err(|e| e.to_string())?)?)
}

#[wasm_bindgen]
pub fn decision(seed: u32, feature: &str, domain: &str, draw: u32) -> u32 {
    crate::decision(seed, feature, domain, draw)
}
