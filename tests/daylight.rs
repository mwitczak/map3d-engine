use naga::valid::{Capabilities, ValidationFlags, Validator};

#[path = "../src/gpu/source.rs"]
mod source;
use source::WORLD;

#[test]
fn validate_all_shader_entry_points() {
    let trace = [WORLD, include_str!("../src/gi_trace.wgsl")].concat();
    for (source, entries) in [
        (WORLD, &["shadow", "shadowModel", "vs", "vsModel", "shade", "shadeCut",
            "shadeSplit", "shadeSplitCut", "horizon", "skyColor", "skySplit", "fall", "dropColor", "dropSplit"][..]),
        (source::PLANTS, &["shadeWood", "shadeSpray", "shadePicture", "shadeCanopy"][..]),
        (source::LEGACY_AIR, &["lightAir", "lightClouds", "composeAir"][..]),
        (trace.as_str(),
            &["voxelize", "settle", "light", "forget", "trace"][..]),
        (include_str!("../src/lens.wgsl"), &["fullscreen", "contactPass", "linearOutput", "encodedOutput"][..]),
        (include_str!("../src/bloom.wgsl"), &["fullscreen", "extract", "spread"][..]),
        (concat!(include_str!("../src/indirect.wgsl"), include_str!("../src/gi_probes.wgsl"), include_str!("../src/indirect_probes.wgsl")),
            &["fullscreen", "prepare", "gather", "compose"][..]),
    ] {
        let module = naga::front::wgsl::parse_str(source)
            .unwrap_or_else(|e| panic!("{}", e.emit_to_string(source)));
        Validator::new(ValidationFlags::all(), Capabilities::empty())
            .validate(&module).unwrap();
        for &entry in entries {
            assert!(module.entry_points.iter().any(|e| e.name == entry));
        }
    }
}
