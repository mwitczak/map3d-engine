//! `FOL1`: the plants of one tile as records of 32 bytes, next to its ordinary geometry.
use super::canopy::{CANOPY_NODES, CANOPY_SIDE, CANOPY_STEP, OVERHANG};
use crate::{Point, Result};
use serde::{Deserialize, Serialize};

const TAG: &[u8] = b"FOL1";
const HEADER_LIMIT: usize = 2 << 20;
/// A tile holds this many plants at most.
pub const TILE_PLANTS: usize = 16_384;

/// One plant. The renderer reads these bytes as they are.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Plant32 {
    /// Which of the sorted IDs of the tile belongs to it.
    pub id_index: u32,
    pub form: u16,
    pub flags: u16,
    /// Where its root meets the ground, in metres.
    pub at: Point,
    pub height_cm: u16,
    /// Width of the crown along its own X and Y axis.
    pub major_cm: u16,
    pub minor_cm: u16,
    /// 65,536 steps to a full turn.
    pub yaw_turn: u16,
    pub seed: u32,
}
const _: () = assert!(size_of::<Plant32>() == 32);

/// Bits of `Plant32::flags`. A plant without any stands inside a wood.
pub struct PlantFlags;
impl PlantFlags {
    pub const ISOLATED: u16 = 1;
    pub const FRINGE: u16 = 2;
    pub const SHRUB: u16 = 4;
    /// Stays visible however small it gets.
    pub const LANDMARK: u16 = 8;
    /// Stands deep inside a closed wood. From afar the canopy of its tile shows it.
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
    /// West, south, east and north. The tile owns what stands on the first two borders.
    bounds: [f32; 4],
    grid_step: f32,
    grid_size: usize,
    plant_count: usize,
    ids: Vec<String>,
    /// Plants of the neighbours that reach into the canopy. Their records come after those of the tile.
    overhang_count: usize,
}

/// The plants of a tile with whatever ties them to a scene.
#[derive(Clone, Debug, PartialEq)]
pub struct FoliageTile {
    pub id: String,
    pub revision: String,
    pub terrain_revision: String,
    pub origin_id: String,
    pub registry_hash: String,
    pub bounds: [f32; 4],
    /// Sorted by their UTF-8 bytes.
    pub ids: Vec<String>,
    pub plants: Vec<Plant32>,
    /// Plants with `PlantFlags::CANOPY` that stand in neighbours and reach over the border. They only shape the canopy.
    pub overhang: Vec<Plant32>,
    /// The nodes of the closed canopy, four bytes each: height of the ground in steps of 5 cm (two bytes), height of the canopy
    /// above it in steps of 25 cm and how much of the place crowns cover. From the south-west, eastwards first, with one node
    /// around the tile. Empty without a canopy.
    pub canopy: Vec<u8>,
}

/// Whether a tile owns a place.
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

/// Decode the plants of a tile. `forms` is how many forms the registry has.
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
