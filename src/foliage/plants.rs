use super::canopy::{CANOPY_NODES, CANOPY_SIDE, CANOPY_STEP, OVERHANG};
use crate::{Point, Result};
use serde::{Deserialize, Serialize};

const TAG: &[u8] = b"FOL1";
const HEADER_LIMIT: usize = 2 << 20;
pub const TILE_PLANTS: usize = 16_384;

/// A 32-byte plant record in GPU layout.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Plant32 {
    /// Index into the tile's sorted plant IDs.
    pub id_index: u32,
    pub form: u16,
    pub flags: u16,
    /// Root position at ground level in metres.
    pub at: Point,
    pub height_cm: u16,
    /// Crown widths along local X and Y.
    pub major_cm: u16,
    pub minor_cm: u16,
    /// 65,536 steps to a full turn.
    pub yaw_turn: u16,
    pub seed: u32,
}
const _: () = assert!(size_of::<Plant32>() == 32);

/// Zero flags place the plant inside a wood.
pub struct PlantFlags;
impl PlantFlags {
    pub const ISOLATED: u16 = 1;
    pub const FRINGE: u16 = 2;
    pub const SHRUB: u16 = 4;
    /// Remains visible at any projected size.
    pub const LANDMARK: u16 = 8;
    /// At long range the tile canopy represents this plant.
    pub const CANOPY: u16 = 16;
    const ALL: u16 = 31;
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Header {
    id: String,
    revision: String,
    terrain_revision: String,
    origin_id: String,
    registry_hash: String,
    bounds: [f32; 4],
    grid_step: f32,
    grid_size: usize,
    plant_count: usize,
    ids: Vec<String>,
    overhang_count: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FoliageTile {
    pub id: String,
    pub revision: String,
    pub terrain_revision: String,
    pub origin_id: String,
    pub registry_hash: String,
    /// West, south, east and north in metres. Only the west and south boundaries belong to the tile.
    pub bounds: [f32; 4],
    /// Sorted by their UTF-8 bytes.
    pub ids: Vec<String>,
    pub plants: Vec<Plant32>,
    /// Neighbouring plants with `PlantFlags::CANOPY` contribute only to the canopy.
    pub overhang: Vec<Plant32>,
    /// Empty or four bytes per node, east first from the southwest with a one-node border.
    /// Ground uses two bytes in 5 cm steps, then canopy height in 25 cm steps and crown coverage.
    pub canopy: Vec<u8>,
}

pub(super) fn owns([west, south, east, north]: [f32; 4], x: f32, y: f32) -> bool { x >= west && x < east && y >= south && y < north }

fn check(tile: &FoliageTile, forms: usize) -> Result<()> {
    let FoliageTile { bounds, ids, plants, overhang, .. } = tile;
    if [&tile.id, &tile.revision, &tile.terrain_revision, &tile.origin_id].iter().any(|s| s.is_empty()) { return Err("foliage lacks an ID or a revision".into()); }
    if !bounds.iter().all(|v| v.is_finite()) || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] { return Err("invalid foliage bounds".into()); }
    if plants.len() > TILE_PLANTS { return Err(format!("too many plants in a tile, {} of {TILE_PLANTS}", plants.len())); }
    if ids.len() != plants.len() || ids.iter().any(String::is_empty) { return Err("expected one ID per plant".into()); }
    if ids.windows(2).any(|p| p[0].as_bytes() >= p[1].as_bytes()) { return Err("plant IDs must be unique and sorted".into()); }
    let mut seen = vec![false; ids.len()];
    for p in plants {
        match seen.get_mut(p.id_index as usize) {
            Some(used) if !*used => *used = true,
            _ => return Err("invalid plant ID index".into()),
        }
        let bad = |what: &str| Err(format!("plant {}: {what}", ids[p.id_index as usize]));
        if usize::from(p.form) >= forms { return bad("unknown form"); }
        if p.flags & !PlantFlags::ALL != 0 { return bad("reserved flags"); }
        if !p.at.iter().all(|v| v.is_finite()) { return bad("invalid place"); }
        if [p.height_cm, p.major_cm, p.minor_cm].contains(&0) { return bad("invalid size"); }
        if !owns(*bounds, p.at[0], p.at[1]) { return bad("outside its tile"); }
    }
    let side = CANOPY_SIDE as f32;
    let covers = tile.canopy.len() == CANOPY_NODES * CANOPY_NODES * 4 && bounds[2] - bounds[0] == side && bounds[3] - bounds[1] == side;
    if !(tile.canopy.is_empty() && overhang.is_empty() || covers) || overhang.len() > TILE_PLANTS { return Err("invalid canopy".into()); }
    let wide = OVERHANG as f32 + 0.01;
    let around = [bounds[0] - wide, bounds[1] - wide, bounds[2] + wide, bounds[3] + wide];
    if overhang.iter().any(|p| usize::from(p.form) >= forms || !p.at.iter().all(|v| v.is_finite()) || !owns(around, p.at[0], p.at[1])
        || p.flags != PlantFlags::CANOPY || [p.height_cm, p.major_cm, p.minor_cm].contains(&0)) { return Err("invalid overhang of a canopy".into()); }
    Ok(())
}

pub fn pack_foliage(tile: &FoliageTile) -> Result<Vec<u8>> {
    check(tile, usize::MAX)?;
    let grid = !tile.canopy.is_empty();
    let mut header = serde_json::to_vec(&Header {
        id: tile.id.clone(), revision: tile.revision.clone(), terrain_revision: tile.terrain_revision.clone(), origin_id: tile.origin_id.clone(),
        registry_hash: tile.registry_hash.clone(), bounds: tile.bounds, grid_step: if grid { CANOPY_STEP as f32 } else { 0. }, grid_size: if grid { CANOPY_NODES } else { 0 },
        plant_count: tile.plants.len(), ids: tile.ids.clone(), overhang_count: tile.overhang.len(),
    }).map_err(|e| e.to_string())?;
    header.resize(header.len().next_multiple_of(4), b' ');
    if header.len() > HEADER_LIMIT { return Err("foliage header too large".into()); }
    let mut out = Vec::with_capacity(8 + header.len() + 32 * (tile.plants.len() + tile.overhang.len()) + tile.canopy.len());
    out.extend_from_slice(TAG);
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(&header);
    for p in tile.plants.iter().chain(&tile.overhang) {
        out.extend_from_slice(&p.id_index.to_le_bytes());
        for v in [p.form, p.flags] { out.extend_from_slice(&v.to_le_bytes()); }
        for v in p.at { out.extend_from_slice(&v.to_le_bytes()); }
        for v in [p.height_cm, p.major_cm, p.minor_cm, p.yaw_turn] { out.extend_from_slice(&v.to_le_bytes()); }
        out.extend_from_slice(&p.seed.to_le_bytes());
    }
    out.extend_from_slice(&tile.canopy);
    Ok(out)
}

/// `forms` is the number of registered forms.
pub fn unpack_foliage(bytes: &[u8], forms: usize) -> Result<FoliageTile> {
    let short = || "truncated foliage".to_string();
    let (tag, rest) = bytes.split_at_checked(4).ok_or_else(short)?;
    if tag != TAG { return Err("unsupported foliage".into()); }
    let (length, rest) = rest.split_first_chunk::<4>().ok_or_else(short)?;
    let length = u32::from_le_bytes(*length) as usize;
    if length > HEADER_LIMIT || length % 4 != 0 { return Err("invalid foliage header".into()); }
    let (header, body) = rest.split_at_checked(length).ok_or_else(short)?;
    let h: Header = serde_json::from_slice(header).map_err(|e| format!("invalid foliage header: {e}"))?;
    if h.plant_count > TILE_PLANTS { return Err(format!("too many plants in a tile, {} of {TILE_PLANTS}", h.plant_count)); }
    if !(h.grid_size == 0 || h.grid_size == CANOPY_NODES && h.grid_step == CANOPY_STEP as f32) || h.overhang_count > TILE_PLANTS { return Err("invalid canopy".into()); }
    let canopy = h.grid_size * h.grid_size * 4;
    let records = 32 * (h.plant_count + h.overhang_count);
    if body.len() < records + canopy { return Err(short()); }
    if body.len() > records + canopy { return Err("trailing foliage data".into()); }
    let half = |b: &[u8], i: usize| u16::from_le_bytes([b[i], b[i + 1]]);
    let word = |b: &[u8], i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    let mut plants: Vec<_> = body[..records].chunks_exact(32).map(|b| Plant32 {
        id_index: word(b, 0), form: half(b, 4), flags: half(b, 6), at: [8, 12, 16].map(|i| f32::from_bits(word(b, i))),
        height_cm: half(b, 20), major_cm: half(b, 22), minor_cm: half(b, 24), yaw_turn: half(b, 26), seed: word(b, 28),
    }).collect();
    let overhang = plants.split_off(h.plant_count);
    let tile = FoliageTile {
        id: h.id, revision: h.revision, terrain_revision: h.terrain_revision, origin_id: h.origin_id, registry_hash: h.registry_hash,
        bounds: h.bounds, ids: h.ids, plants, overhang, canopy: body[records..].to_vec(),
    };
    check(&tile, forms)?;
    Ok(tile)
}
