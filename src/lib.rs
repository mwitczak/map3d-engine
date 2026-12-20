//! Public scene format. See docs/SDK.md for coordinates and generation rules.
mod contract;
pub use contract::*;
mod geometry;
mod gpu;
#[cfg(target_arch = "wasm32")]
mod web;
#[cfg(not(target_arch = "wasm32"))]
mod native;
#[cfg(not(target_arch = "wasm32"))]
pub use native::save_png;

type Result<T> = std::result::Result<T, String>;
