use map3d_engine::{bake, decision, Scene};
use std::io;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let scene: Scene = serde_json::from_reader(io::stdin().lock())?;
    let choices: Vec<u32> = scene.tiles.iter().flat_map(|t| &t.instances)
        .flat_map(|i| ["scale", "yaw"].map(|d| decision(scene.seed, &i.id, d, 0))).collect();
    let vertices = bake(scene)?;
    serde_json::to_writer(io::stdout().lock(), &(choices, vertices))?;
    Ok(())
}
