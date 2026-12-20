use crate::{gpu, Frame, Scene};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;
use wgpu::*;

#[wasm_bindgen]
pub struct CanvasRenderer {
    engine: gpu::Engine,
    surface: Surface<'static>,
    config: SurfaceConfiguration,
    canvas: HtmlCanvasElement,
}

#[wasm_bindgen]
pub async fn open(canvas: HtmlCanvasElement) -> Result<CanvasRenderer, JsValue> {
    let size = gpu::extent(canvas.width(), canvas.height())?;
    let instance = Instance::new(&InstanceDescriptor {
        backends: Backends::BROWSER_WEBGPU, ..Default::default()
    });
    let surface = instance.create_surface(SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| e.to_string())?;
    let adapter = gpu::adapter(&instance, Some(&surface)).await?;
    let config = surface.get_default_config(&adapter, size.width, size.height)
        .ok_or("no canvas format")?;
    let engine = gpu::Engine::new(&adapter, config.format, size).await?;
    surface.configure(&engine.device, &config);
    Ok(CanvasRenderer { engine, surface, config, canvas })
}

#[wasm_bindgen]
impl CanvasRenderer {
    pub fn load(&mut self, json: &str) -> Result<(), JsValue> {
        let scene: Scene = serde_json::from_str(json).map_err(|e| e.to_string())?;
        Ok(self.engine.load(scene)?)
    }

    pub fn draw(&mut self, json: &str) -> Result<(), JsValue> {
        let frame: Frame = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let size = gpu::extent(self.canvas.width(), self.canvas.height())?;
        if size != self.engine.size {
            self.engine.resize(size);
            self.config.width = size.width;
            self.config.height = size.height;
            self.surface.configure(&self.engine.device, &self.config);
        }
        let image = self.surface.get_current_texture().map_err(|e| e.to_string())?;
        self.engine.draw(&frame, &image.texture.create_view(&Default::default()))?;
        image.present();
        Ok(())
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
