//! Version one. Records require named keys. An optional field can only be omitted.
use crate::contract::{named_record, present, unique};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type Map<T> = BTreeMap<String, T>;
pub type XY = [i64; 2];
pub type Range = [u32; 2];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(untagged)]
pub enum Scalar { Number(i64), Text(String), Bool(bool) }

macro_rules! names {
    ($name:ident { $($variant:ident),+ }) => {
        #[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($variant),+ }
    };
}

// Keep the wire rule for optional fields in one place.
macro_rules! record {
    ($name:ident { $($(#[$attr:meta])* $field:ident: $ty:ty,)* $(; $($opt:ident: $value:ty),* $(,)?)? }) => {
        named_record!($name {
            $($(#[$attr])* $field: $ty,)*
            $($(#[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            $opt: Option<$value>,)*)?
        });
    };
}

record!(BuildingManifest {
    format: u32, generator: u32, pack_id: String, pack_hash: String, min_engine: String,
    preset: String, profile: String, rules: String, rules_hash: String,
});
names!(Origin { Mapped, Register, Measured, Estimated, Derived, Default });
impl Origin {
    pub(super) fn confirmed(self) -> bool { matches!(self, Self::Mapped | Self::Register | Self::Measured) }
}
record!(NumberFact { value: i64, origin: Origin, ; source: String });
record!(TextFact { value: String, origin: Origin, ; source: String });
record!(Outline { outer: Vec<XY>, holes: Vec<Vec<XY>>, });
record!(RoofEvidence { ; form: TextFact, height_cm: NumberFact, pitch_deg10: NumberFact,
    direction_deg10: NumberFact, orientation: TextFact, material: TextFact, color: TextFact });
record!(WallEvidence { ; material: TextFact, color: TextFact });
names!(EquipmentKind { Solar, Window, Dormer, Stack, Service });
record!(RoofEquipment {
    key: String, kind: EquipmentKind, at_cm: XY, size_cm: [u32; 3], ; columns: u32, rows: u32
});
record!(FaceEvidence {
    ring: u32, edge: u32, length_cm: u32, shared_intervals_cm: Vec<Range>, role_hints: Vec<String>,
    #[serde(default)] neighbours: Vec<String>,
    ; street_distance_cm: u32, facing1000: i32, exposed_height_cm: u32
});
names!(Status { Missing, Empty, Ready });
record!(ContextEvidence {
    complete: bool,
    #[serde(deserialize_with = "unique")] land_fractions1000: Map<u32>,
    #[serde(deserialize_with = "unique")] groups: Map<String>,
    #[serde(deserialize_with = "unique")] group_facts: Map<Scalar>,
    ; coverage1000: u32, neighbour_count: u32, district: String, parcel: String,
    land_known1000: u32, register_status: Status, land_status: Status
});
record!(BuildingEvidence {
    key: String, anchor_cm: XY, outline: Outline, area_dm2: u64, perimeter_cm: u32, long_cm: u32,
    short_cm: u32, compactness1000: u32, rectangularity1000: u32, axis_deg10: u32,
    roof: RoofEvidence, wall: WallEvidence,
    #[serde(deserialize_with = "unique")] attributes: Map<Scalar>,
    faces: Vec<FaceEvidence>, context: ContextEvidence, #[serde(default)] equipment: Vec<RoofEquipment>,
    ; source_key: String, parent: String, part: String, owner_anchor_cm: XY,
    levels10: NumberFact, roof_levels10: NumberFact, min_level10: NumberFact, height_cm: NumberFact,
    wall_height_cm: NumberFact, roof_median_cm: NumberFact, min_height_cm: NumberFact,
    base_cm: i64, foot_cm: i64, year: NumberFact
});
record!(BuildingPair {
    a: String, b: String, gap_cm: u32, axis_difference_deg10: u32, shared_cm: u32,
    relative_depth_cm: i64, barriers: Vec<String>, #[serde(deserialize_with = "unique")] attributes: Map<Scalar>,
});
record!(BuildingSite {
    format: u32, evidence_version: u32, release: String, frame: String,
    buildings: Vec<BuildingEvidence>, pairs: Vec<BuildingPair>, ; group_revision: String
});

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Predicate {
    Present { field: String },
    Missing { field: String },
    Eq { field: String, value: Scalar },
    In { field: String, values: Vec<Scalar> },
    Range { field: String, value: [i64; 2] },
    Lt { field: String, value: i64 },
    Le { field: String, value: i64 },
    Gt { field: String, value: i64 },
    Ge { field: String, value: i64 },
    All { terms: Vec<Predicate> },
    Any { terms: Vec<Predicate> },
    Not { term: Box<Predicate> },
}
record!(ScoreTerm { when: Predicate, points: i32, ; reason: String });
record!(Derivation { when: Predicate, value: Scalar, });
record!(FieldRule { id: String, choices: Vec<Derivation>, });
record!(Choice { value: String, weight: u32, random_key: u32, });
record!(ClassRule {
    id: String, random_key: u32, rank: u32, eligible: Predicate, base: i32,
    terms: Vec<ScoreTerm>, template: String,
    #[serde(default)] variants: Vec<Choice>,
    ; tie: Predicate, protected: Predicate
});
names!(GroupMode { Components, AnchorAssignment, Patch });
record!(GroupRule {
    id: String, random_key: u32, mode: GroupMode, member: Predicate,
    #[serde(default)] terms: Vec<ScoreTerm>,
    #[serde(default, deserialize_with = "unique")] inheritance: Map<u32>,
    #[serde(default)] share_roof: bool,
    ; anchor: Predicate, pair: Predicate, threshold: i32, max_span_cm: u32,
    max_members: u32, patch_size_cm: u32
});
names!(RoofForm { Flat, Gabled, Hipped, Pyramidal, Skillion, Dome, Pitched, HalfHipped });
record!(RoofBreak { run1000: u32, rise1000: u32, });
record!(RoofMapping { shape: RoofForm,
    #[serde(default, rename = "break", deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    slope_break: Option<RoofBreak>, });
record!(RoofTemplate {
    form: RoofForm, eaves_cm: u32, parapet_cm: u32, material_set: String,
    #[serde(default, rename = "break", deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    slope_break: Option<RoofBreak>,
    ; pitch_deg10: Range, rise_cm: Range, max_rise_cm: u32
});
record!(RoofChoice { value: RoofTemplate, random_key: u32, weight: u32, });
names!(FaceRole { Street, Rear, Side, End, Court, Party });
names!(BayRole { Window, Entrance, Stair, Shop, Door, Blank, Balcony, Recess });
names!(Repeat { Fit, Section, Once });
names!(Align { Start, Center, End });
record!(OpeningTemplate { width_cm: u32, height_cm: u32, sill_cm: u32, ; grid: String, glass: String, surround_cm: u32 });
record!(BayTemplate { role: BayRole, width_cm: u32, ; opening: OpeningTemplate, wall_role: String, attachment: String });
record!(Floors { first: u32, ; last: u32 });
record!(FacadeBand {
    faces: Vec<FaceRole>, floors: Floors, nominal_bay_cm: u32, pattern: Vec<BayTemplate>,
    repeat: Repeat, margin_cm: u32, align: Align,
    ; height_cm: u32, material_set: String, when: Predicate
});
names!(AttachmentOp { Box, Band, Canopy, Balcony, Recess, Parapet, Dormer, Stack, RoofBox, RoofLight, Column, Soffit });
names!(Anchor { Bay, Floor, Corner, Edge, Ridge, Slope, Roof, Section });
names!(Style { Solid, Railing, Enclosed });
names!(Detail { Near, Middle, Far });
record!(AttachmentTemplate {
    id: String, random_key: u32, op: AttachmentOp, anchor: Anchor, size_cm: [u32; 3],
    max_count: u32, probability1000: u32, material: String, priority: i32, minimum_detail: Detail, clearance_cm: u32,
    ; faces: Vec<FaceRole>, offset_cm: [i32; 3], first_floor: u32, every: u32,
    secondary_material: String, style: Style, model: String, when: Predicate, optional: bool
});
record!(BuildingTemplate {
    id: String, random_key: u32, storey_height_cm: Range, level_range: Range,
    roofs: Vec<RoofChoice>, walls: Vec<Choice>, bands: Vec<FacadeBand>, attachments: Vec<AttachmentTemplate>, max_rows: u32,
    #[serde(default, deserialize_with = "unique")] group_inheritance: Map<u32>,
    ; ground_height_cm: Range, plinth_cm: Range, seam_material: String, accent_material: String,
    parapet_material: String
});
record!(BuildingProgram {
    format: u32, #[serde(default)] random_key: u32, vocabulary: Vec<String>,
    #[serde(default)] fields: Vec<FieldRule>,
    contexts: Vec<ClassRule>, classes: Vec<ClassRule>, groups: Vec<GroupRule>,
    #[serde(deserialize_with = "unique")] palettes: Map<Vec<Choice>>,
    #[serde(deserialize_with = "unique")] templates: Map<BuildingTemplate>,
    #[serde(deserialize_with = "unique")] thresholds: Map<i32>,
    #[serde(default, deserialize_with = "unique")] roof_forms: Map<RoofMapping>,
    #[serde(default, deserialize_with = "unique")] roof_materials: Map<String>,
    #[serde(default, deserialize_with = "unique")] wall_materials: Map<String>,
    #[serde(default, deserialize_with = "unique")] color_names: Map<[u8; 3]>,
    #[serde(default, deserialize_with = "unique")] land_groups: Map<Vec<String>>,
    #[serde(default, deserialize_with = "unique")] equipment_materials: Map<String>,
    ; fallback: String, flat_set: String, pitched_set: String, patch_size_cm: u32
});

// Resolved dimensions are in metres, angles in radians, in the same fixed frame as the site.
macro_rules! output {
    ($name:ident { $($field:ident: $ty:ty,)* $(; $($opt:ident: $value:ty),* $(,)?)? }) => {
        #[derive(Clone, Debug, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $name {
            $(pub $field: $ty,)*
            $($(#[serde(skip_serializing_if = "Option::is_none")] pub $opt: Option<$value>,)*)?
        }
    };
}
output!(Opening { width: f64, height: f64, sill: f64, surround: f64, ; grid: String, glass: String });
output!(Bay { role: BayRole, width: f64, ; opening: Opening, wall_role: String, attachment: String });
output!(Band {
    floors: Floors, nominal_bay: f64, pattern: Vec<Bay>, repeat: Repeat, margin: f64, align: Align,
    ; height: f64, material: String
});
output!(Obstruction { interval: [f64; 2], bottom: f64, top: f64, key: String, });
output!(ResolvedFace {
    key: String, ring: u32, edge: u32, role: FaceRole, bands: Vec<Band>,
    covered_intervals: Vec<[f64; 2]>, obstructions: Vec<Obstruction>,
});
output!(ResolvedAttachment {
    key: String, op: AttachmentOp, anchor: Anchor, size: [f64; 3], offset: [f64; 3],
    material: String, priority: i32, minimum_detail: Detail, clearance: f64, max_count: u32,
    first_floor: u32, every: u32, seed: u32, probability1000: u32,
    ; secondary_material: String, style: Style, faces: Vec<FaceRole>, model: String, model_parts: Vec<crate::Part>,
    at: [f64; 2], columns: u32, rows: u32
});
output!(Extent { along: [f64; 2], across: [f64; 2], });
output!(Ridge { axis: [f64; 2], ; extent: Extent });
output!(SlopeBreak { run: f64, rise: f64, });
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Roof {
    pub shape: RoofForm,
    pub height: f64,
    pub slope: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wings: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orientation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ridge: Option<Ridge>,
    #[serde(rename = "break", skip_serializing_if = "Option::is_none")]
    pub slope_break: Option<SlopeBreak>,
}
output!(Provenance {
    generator: u32, program_version: String, program_digest: String, evidence_version: u32,
    source_release: String, confidence: i32, score: i32, context_score: i32, context_margin: i32,
    reasons: Vec<String>, ; year: NumberFact, register_source: String, register_era: Scalar, mapped_roof: String
});
output!(BuildingPlan {
    key: String, part: u32, source_key: String, parent: String, owner_anchor_cm: XY,
    context: String, archetype: String, template: String, groups: Map<String>,
    levels: u32, roof_levels: u32, storey_heights: Vec<f64>, plinth: f64,
    base: f64, foot: f64, min_height: f64,
    wall_material: String, roof_material: String, roof: Roof, eaves: f64, parapet: f64,
    faces: Vec<ResolvedFace>, attachments: Vec<ResolvedAttachment>, maximum_projection: f64,
    provenance: Provenance, panel_seed: u32, max_rows: u32,
    ; height: f64, wall_height: f64, seam_material: String, accent_material: String, parapet_material: String
});
output!(ArchitectureRevision {
    evidence_version: u32, source_release: String, frame: String, program_version: String, program_digest: String,
    pack_hash: String, sources: Vec<crate::SourceRef>, preset_key: u32, profile: String, world_seed: u32, group_revision: String,
});
output!(CompiledBuildings {
    format: u32, generator: u32, revision: ArchitectureRevision, plans: Vec<BuildingPlan>,
    ; color_source: crate::Source
});
