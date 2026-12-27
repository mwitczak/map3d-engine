//! Offline compilation of a release from JSON, using the same evaluator as the public Web SDK.
use map3d_engine::{buildings::compile_with_colors, read_building_program, BuildingManifest, BuildingSite, Source};
use serde::Deserialize;
use std::io;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    site: BuildingSite,
    manifest: BuildingManifest,
    sources: Vec<Source>,
    seed: u32,
    #[serde(default)]
    color_limit: u32,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let job: Request = serde_json::from_reader(io::stdin().lock())?;
    let program = read_building_program(&job.manifest, &job.sources)?;
    let decisions = compile_with_colors(&job.site, &program, job.seed, job.color_limit)?;
    serde_json::to_writer(io::stdout().lock(), &decisions)?;
    Ok(())
}
