use super::Library;
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(tag = "code", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum GeometryProblem {
    AtlasBudget { used_bytes: u64, needed_bytes: u64, total_bytes: u64 },
    AtlasPageLimit { pages: usize, limit: usize },
    UnsupportedAtlas {
        reason: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        part: Option<usize>,
    },
    InvalidUv { vertices: usize, pairs: usize, vertex: Option<usize> },
    NonPlanarGlass { part: usize, triangle: usize, deviation: f64, tolerance: f64 },
    UnsupportedGlass { part: usize, reason: &'static str },
    GlassMesh,
    WindowWithoutStandIn { part: usize },
    SharedModelBudget { needed_bytes: u64, used_bytes: u64, total_bytes: u64 },
    DegenerateModel { triangle: usize },
    TiltedWindow { part: usize, tilt: [f32; 2] },
    ScaleRatio { ratio: f64, limit: f32 },
    ModelExtent { extent: f64, limit: f32 },
    TrianglePrecision {
        thinnest_height: f32, required_height: f32, distance: f64, max_coordinate: f32, extent: f32,
    },
    UnknownModel,
    InvalidVariation,
    InvalidTransform,
    InvalidGeometry,
    InvalidFeatureId,
    InvalidMesh,
    InvalidTile,
    TileVertexLimit { limit: usize },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GeometrySeverity { Error, Warning }

/// One model or a group of occurrences in one tile. Values describe the first occurrence.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeometryDiagnostic {
    #[serde(flatten)]
    pub problem: GeometryProblem,
    pub severity: GeometrySeverity,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tile_id: Option<String>,
    pub instance_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mesh_id: Option<String>,
    pub count: usize,
    pub message: String,
}

pub(super) enum Placement<'a> {
    Model,
    Instance(&'a str, &'a str),
    Actor(&'a str),
}

impl GeometryProblem {
    fn sharing(self) -> bool {
        matches!(self,
            Self::WindowWithoutStandIn { .. } | Self::SharedModelBudget { .. } | Self::DegenerateModel { .. }
            | Self::TiltedWindow { .. } | Self::ScaleRatio { .. } | Self::ModelExtent { .. }
            | Self::TrianglePrecision { .. })
    }

    pub(super) fn is_error(self, lib: &Library, model: &str) -> bool {
        !self.sharing() || lib.requires_shared(model)
    }

    pub(super) fn describe(self, lib: &Library, model: &str, at: Placement) -> GeometryDiagnostic {
        let material = match self {
            Self::WindowWithoutStandIn { part } | Self::TiltedWindow { part, .. }
            | Self::NonPlanarGlass { part, .. } | Self::UnsupportedGlass { part, .. } =>
                Some(lib.models[model][part].spec.material.clone()),
            _ => None,
        };
        let window = material.as_deref().unwrap_or_default();
        let reason = match self {
            Self::NonPlanarGlass { part, triangle, deviation, tolerance } =>
                format!("glass material {window}, part {part} is not planar at triangle {triangle} (deviation {deviation} m, tolerance {tolerance} m)"),
            Self::UnsupportedGlass { part, reason } =>
                format!("cannot draw glass material {window}, part {part}: {reason}"),
            Self::WindowWithoutStandIn { .. } =>
                format!("window material {window} requires a distant model link for sharing"),
            Self::SharedModelBudget { needed_bytes, used_bytes, total_bytes } =>
                format!("shared model needs {needed_bytes} bytes with {used_bytes} of {total_bytes} bytes already reserved"),
            Self::DegenerateModel { triangle } => format!("shared geometry is degenerate at triangle {triangle}"),
            Self::TiltedWindow { tilt, .. } =>
                format!("window material {window} cannot share a model with tilt {tilt:?} radians"),
            Self::ScaleRatio { ratio, limit } => format!("scale ratio {ratio} exceeds the limit of {limit}"),
            Self::ModelExtent { extent, limit } => format!("scaled extent {extent} m must be below {limit} m"),
            Self::TrianglePrecision { thinnest_height, required_height, distance, max_coordinate, extent } =>
                format!("thinnest triangle height {thinnest_height} m must exceed {required_height} m for f32 precision at {distance} m from the origin (largest coordinate {max_coordinate} m, extent {extent} m)"),
            Self::UnknownModel => "unknown model".into(),
            Self::InvalidVariation => "invalid variation".into(),
            Self::InvalidTransform => "invalid transform or tint".into(),
            Self::InvalidGeometry => "invalid geometry".into(),
            Self::InvalidFeatureId => "invalid feature ID".into(),
            Self::TileVertexLimit { .. } | Self::InvalidTile | Self::InvalidMesh | Self::GlassMesh
            | Self::AtlasBudget { .. } | Self::AtlasPageLimit { .. } | Self::UnsupportedAtlas { .. }
            | Self::InvalidUv { .. } => unreachable!(),
        };
        let (prefix, tile_id, instance_ids) = match at {
            Placement::Model => (String::new(), None, Vec::new()),
            Placement::Instance(tile, id) => (format!("tile {tile}, instance {id}, "), Some(tile.into()), vec![id.into()]),
            Placement::Actor(id) => (format!("actor {id}, "), None, Vec::new()),
        };
        let mut message = format!("{prefix}model {model}: {reason}");
        let severity = if self.is_error(lib, model) {
            if self.sharing() {
                let part = if lib.reach.contains_key(model) { "Blades" } else { "Cut-out cards" };
                message.push_str(&format!(". {part} require shared geometry"));
            }
            GeometrySeverity::Error
        } else {
            message.push_str(". Each placement needs separate mesh vertices");
            GeometrySeverity::Warning
        };
        GeometryDiagnostic {
            problem: self, severity, model_id: Some(model.into()), material, tile_id,
            instance_ids, mesh_id: None, pack_id: None, sha256: None, count: 1, message,
        }
    }
}
