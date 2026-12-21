use map3d_engine::{save_png_with_dynamics, FrameInput};
use std::{env, fs, error::Error};

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [scene, frame, output] = args.as_slice() else {
        return Err("expected scene.json frame.json output.png".into());
    };
    let scene = serde_json::from_slice(&fs::read(scene)?)?;
    let (frame, dynamics) = serde_json::from_slice::<FrameInput>(&fs::read(frame)?)?.into_parts();
    let mut bytes = Vec::new();
    save_png_with_dynamics(scene, &frame, dynamics.as_ref(), 961, 540, &mut bytes)?;
    fs::write(output, bytes)?;
    Ok(())
}
