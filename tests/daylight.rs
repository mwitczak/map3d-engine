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

// Inlined call sites in the unoptimized front end. Count a loop body once.
// This catches new operations independent of vendor optimizations. The Intel
// matrix separately tests the specialized code and its real register costs.
#[derive(Debug, Default)]
struct Cost {
    arithmetic: usize,
    branches: usize,
    samples: usize,
}

impl Cost {
    fn add(&mut self, module: &naga::Module, f: &naga::Function) {
        use naga::Expression::*;
        for (_, expression) in f.expressions.iter() {
            match expression {
                Math { .. } | Binary { .. } | Unary { .. } | Select { .. } |
                Derivative { .. } | Relational { .. } | As { .. } => self.arithmetic += 1,
                ImageSample { .. } | ImageLoad { .. } => self.samples += 1,
                _ => {}
            }
        }
        self.visit(module, &f.body);
    }

    fn visit(&mut self, module: &naga::Module, block: &naga::Block) {
        use naga::Statement::*;
        for stmt in block.iter() {
            match stmt {
                Block(body) => self.visit(module, body),
                Call { function, .. } => self.add(module, &module.functions[*function]),
                If { accept, reject, .. } => {
                    self.branches += 1;
                    self.visit(module, accept);
                    self.visit(module, reject);
                }
                Loop { body, continuing, .. } => {
                    self.branches += 1;
                    self.visit(module, body);
                    self.visit(module, continuing);
                }
                Switch { cases, .. } => {
                    self.branches += cases.len();
                    for case in cases { self.visit(module, &case.body); }
                }
                _ => {}
            }
        }
    }
}

#[test]
fn building_fragments_fit_the_original_surface_budget() {
    let module = naga::front::wgsl::parse_str(WORLD).unwrap();
    let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
    // Inlined Naga counts on the release before the building program.
    let bindings = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 17, 18, 19, 22, 32, 33, 34, 35, 36, 37, 38, 39];
    for (name, arithmetic, branches) in [
        ("shade", 11911, 419), ("shadeCut", 11936, 422),
        ("shadeSplit", 11912, 418), ("shadeSplitCut", 11939, 421),
    ] {
        let i = module.entry_points.iter().position(|e| e.name == name).unwrap();
        let mut cost = Cost::default();
        cost.add(&module, &module.entry_points[i].function);
        assert!(cost.arithmetic <= arithmetic && cost.branches <= branches && cost.samples <= 97, "{name} {cost:?}");
        let mut slots: Vec<_> = module.global_variables.iter().filter(|(id, _)| !info.get_entry_point(i)[*id].is_empty())
            .filter_map(|(_, var)| var.binding.as_ref().map(|b| (b.group, b.binding))).collect();
        slots.sort_unstable();
        assert_eq!(slots, bindings.map(|slot| (0, slot)), "{name}");
    }
}
