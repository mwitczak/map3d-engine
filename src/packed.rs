use crate::{Instance, Mesh, Tile};
use crate::contract::named_record;
use serde::{Deserialize, Serialize};

// Bytes "M3T1", a u32 header length, the JSON header, then the positions of
// all meshes as f32 and their indices as u32. All values are little-endian.
const TAG: &[u8] = b"M3T1";

named_record!(Header { id: String, meshes: Vec<Entry>, instances: Vec<Instance> });
named_record!(Entry { id: String, material: String, vertices: usize, indices: usize });

fn take<'a>(rest: &mut &'a [u8], count: usize, size: usize) -> crate::Result<&'a [u8]> {
    let (head, tail) = count.checked_mul(size).and_then(|n| rest.split_at_checked(n))
        .ok_or("truncated packed tile")?;
    *rest = tail;
    Ok(head)
}

fn word(bytes: &[u8]) -> [u8; 4] { [bytes[0], bytes[1], bytes[2], bytes[3]] }

/// Decode a packed tile. Geometry and ownership are checked when it is added.
pub fn unpack_tile(bytes: &[u8]) -> crate::Result<Tile> {
    let mut rest = bytes;
    if take(&mut rest, 1, 4)? != TAG { return Err("unsupported packed tile".into()); }
    let length = u32::from_le_bytes(word(take(&mut rest, 1, 4)?)) as usize;
    let data = take(&mut rest, length, 1)?;
    if length % 4 != 0 { return Err("unaligned packed header".into()); }
    let header: Header = serde_json::from_slice(data)
        .map_err(|e| e.to_string())?;
    let mut meshes = Vec::with_capacity(header.meshes.len());
    let mut counts = Vec::with_capacity(header.meshes.len());
    for entry in header.meshes {
        let vertices: Vec<_> = take(&mut rest, entry.vertices, 12)?.chunks_exact(12)
            .map(|p| [0, 4, 8].map(|i| f32::from_le_bytes(word(&p[i..])))).collect();
        if vertices.as_flattened().iter().any(|v| !v.is_finite()) {
            return Err("invalid packed position".into());
        }
        meshes.push(Mesh { id: entry.id, material: entry.material, vertices, indices: Vec::new() });
        counts.push(entry.indices);
    }
    for (mesh, count) in meshes.iter_mut().zip(counts) {
        mesh.indices = take(&mut rest, count, 4)?.chunks_exact(4)
            .map(|i| u32::from_le_bytes(word(i))).collect();
    }
    if !rest.is_empty() { return Err("trailing packed data".into()); }
    Ok(Tile { id: header.id, meshes, instances: header.instances })
}
