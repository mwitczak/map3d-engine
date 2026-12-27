//! Public scene format. See docs/SDK.md for coordinates and generation rules.
mod contract;
pub use contract::*;
mod medium;
pub use medium::*;
mod packed;
pub use packed::unpack_tile;
mod cards;
mod geometry;
pub use geometry::meter::{DrawRanges, FrameRanges, GeometryMeter, PartCost, TileCost};
mod grids;
mod lighting;
mod weather;
mod tiles;
pub use tiles::TileSet;
mod gpu;
mod indirect;
mod bloom;
pub use gpu::validate_frame;
#[cfg(any(target_arch = "wasm32", test))]
mod surface;
#[cfg(target_arch = "wasm32")]
mod web;
#[cfg(not(target_arch = "wasm32"))]
mod native;
#[cfg(not(target_arch = "wasm32"))]
pub use native::{save_planted_image, Planting, save_image, save_png, save_png_with_dynamics, ImageOptions};

type Result<T> = std::result::Result<T, String>;
pub mod foliage;
pub mod buildings;
pub use buildings::{compile_buildings, read_building_program, BuildingManifest, BuildingSite, CompiledBuildings};
mod packs;
pub use packs::{content_hash, read_pack, read_region};

/// Validate and return canonical local CPU vertices for reproducibility checks.
/// Little-endian targets, 11 f32s per vertex (position, normal, sRGB, roughness, metallic).
pub fn bake(scene: Scene) -> Result<Vec<f32>> {
    Ok(TileSet::new(scene)?.bake())
}
