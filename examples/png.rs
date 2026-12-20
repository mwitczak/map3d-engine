use microlands::save_png;
use std::{env, fs, error::Error};

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [scene, frame, output] = args.as_slice() else {
        return Err("expected scene.json frame.json output.png".into());
    };
    let scene = serde_json::from_slice(&fs::read(scene)?)?;
    let frame = serde_json::from_slice(&fs::read(frame)?)?;
    let mut bytes = Vec::new();
    save_png(scene, &frame, 961, 540, &mut bytes)?;
    fs::write(output, bytes)?;
    Ok(())
}
