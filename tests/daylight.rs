use naga::valid::{Capabilities, ValidationFlags, Validator};

#[test]
fn validate_all_shader_entry_points() {
    for (source, entries) in [
        (include_str!("../src/world.wgsl"), &["shadow", "shadowModel", "vs", "vsModel", "shade", "shadeCut",
            "shadeSplit", "shadeSplitCut", "horizon", "skyColor", "skySplit", "fall", "dropColor", "dropSplit"][..]),
        (include_str!("../src/lens.wgsl"), &["fullscreen", "contactPass", "linearOutput", "encodedOutput"][..]),
        (include_str!("../src/bloom.wgsl"), &["fullscreen", "extract", "spread"][..]),
        (include_str!("../src/indirect.wgsl"), &["fullscreen", "prepare", "gather", "compose"][..]),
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
