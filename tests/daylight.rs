use naga::valid::{Capabilities, ValidationFlags, Validator};

#[test]
fn validate_all_shader_entry_points() {
    for (source, entries) in [
        (concat!(include_str!("../src/world.wgsl"), include_str!("../src/detail.wgsl"), include_str!("../src/gi_probes.wgsl")), &["shadow", "shadowModel", "vs", "vsModel", "shade", "shadeCut",
            "shadeSplit", "shadeSplitCut", "horizon", "skyColor", "skySplit", "fall", "dropColor", "dropSplit"][..]),
        (concat!(include_str!("../src/world.wgsl"), include_str!("../src/detail.wgsl"), include_str!("../src/gi_probes.wgsl"), include_str!("../src/gi_trace.wgsl")),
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
