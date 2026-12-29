mod contract;
pub use contract::*;
mod atlas;
pub use atlas::{Atlas, ATLAS_PAGE_BYTES, DEFAULT_ATLAS_BUDGET_BYTES, MAX_ATLAS_PAGES};
mod medium;
pub use medium::*;
mod packed;
pub use packed::{unpack_tile, unpack_tile_input};
mod cards;
mod geometry;
pub use geometry::diagnostics::{GeometryDiagnostic, GeometryProblem, GeometrySeverity};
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
pub use native::{save_planted_image, Planting, save_image, save_image_with_atlas, save_image_with_view, save_png, save_png_with_dynamics, ImageOptions};

type Result<T> = std::result::Result<T, String>;
pub mod foliage;
pub mod buildings;
pub use buildings::{compile_buildings, read_building_program, BuildingManifest, BuildingSite, CompiledBuildings};
mod packs;
pub use packs::{content_hash, read_pack, read_region};

/// Returns local vertices on little-endian targets.
/// Each has 11 floats in position, normal, sRGB, roughness and metallic order.
pub fn bake(scene: Scene) -> Result<Vec<f32>> {
    Ok(TileSet::new(scene)?.bake())
}
