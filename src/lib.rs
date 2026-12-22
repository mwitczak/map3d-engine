//! Public scene format. See docs/SDK.md for coordinates and generation rules.
mod contract;
pub use contract::*;
mod packed;
pub use packed::unpack_tile;
mod geometry;
mod lighting;
mod weather;
mod tiles;
pub use tiles::TileSet;
mod gpu;
pub use gpu::validate_frame;
#[cfg(any(target_arch = "wasm32", test))]
mod surface;
#[cfg(target_arch = "wasm32")]
mod web;
#[cfg(not(target_arch = "wasm32"))]
mod native;
#[cfg(not(target_arch = "wasm32"))]
pub use native::{save_png, save_png_with_dynamics};

type Result<T> = std::result::Result<T, String>;
mod packs;
pub use packs::{content_hash, read_pack};

/// Validate and return canonical local CPU vertices for reproducibility checks.
/// Little-endian targets, 11 f32s per vertex (position, normal, sRGB, roughness, metallic).
pub fn bake(scene: Scene) -> Result<Vec<f32>> {
    Ok(TileSet::new(scene)?.bake())
}
