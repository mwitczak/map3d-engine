use crate::{geometry::{Library, Vertex, MAX_VERTICES}, Result, Scene, Tile};
use std::{collections::BTreeMap, ops::Range};

#[derive(Clone, Copy)]
pub(crate) enum Edit { Add, Replace }

struct Resident<B> {
    buffer: B,
    count: usize,
    keys: Vec<String>,
}

pub(crate) struct Pending<B> {
    id: String,
    edit: Edit,
    buffer: B,
    count: usize,
    features: Vec<(String, Range<u32>)>,
}

struct Span {
    tile: String,
    range: Range<u32>,
}

// Each boundary closes one draw in the preceding buffer and opens the next.
// Both offsets can be read locally from the two neighbouring features.
struct Boundary {
    previous_end: u32,
    tile: String,
    start: u32,
}

/// One allocation per tile. The same ownership and ordering rules drive CPU and GPU output.
pub(crate) struct TileStore<B> {
    pub library: Library,
    tiles: BTreeMap<String, Resident<B>>,
    features: BTreeMap<String, Span>,
    boundaries: BTreeMap<String, Boundary>,
    count: usize,
}

impl<B> TileStore<B> {
    pub fn load(scene: Scene, mut upload: impl FnMut(Vec<Vertex>) -> Result<B>) -> Result<Self> {
        let (library, tiles) = Library::build(scene)?;
        let mut store = Self {
            library, tiles: BTreeMap::new(), features: BTreeMap::new(),
            boundaries: BTreeMap::new(), count: 0,
        };
        for tile in tiles {
            let pending = store.prepare(tile, Edit::Add, &mut upload)?;
            store.commit(pending)?;
        }
        Ok(store)
    }

    fn check(&self, id: &str, edit: Edit, count: usize,
             features: &[(String, Range<u32>)]) -> Result<usize> {
        let previous = match (edit, self.tiles.get(id)) {
            (Edit::Add, None) => 0,
            (Edit::Add, Some(_)) => return Err("duplicate tile ID".into()),
            (Edit::Replace, Some(old)) => old.count,
            (Edit::Replace, None) => return Err("unknown tile ID".into()),
        };
        let total = self.count - previous + count;
        if total > MAX_VERTICES { return Err("invalid or oversized geometry".into()); }
        for (key, _) in features {
            if self.features.get(key).is_some_and(|span| span.tile != id) {
                return Err("invalid feature ID".into());
            }
        }
        Ok(total)
    }

    pub fn prepare(&self, tile: Tile, edit: Edit, upload: impl FnOnce(Vec<Vertex>) -> Result<B>) -> Result<Pending<B>> {
        if tile.id.is_empty() { return Err("invalid tile ID".into()); }
        let geometry = self.library.tile(&tile)?;
        let count = geometry.vertices.len();
        self.check(&tile.id, edit, count, &geometry.features)?;
        let buffer = upload(geometry.vertices)?;
        Ok(Pending { id: tile.id, edit, buffer, count, features: geometry.features })
    }

    pub fn commit(&mut self, pending: Pending<B>) -> Result<()> {
        // Other uploads can settle first. Recheck before touching any resident data.
        let Pending { id, edit, buffer, count, features } = pending;
        let total = self.check(&id, edit, count, &features)?;
        self.detach(&id);
        let mut keys = Vec::with_capacity(features.len());
        for (key, range) in features {
            let drawable = !range.is_empty();
            self.features.insert(key.clone(), Span { tile: id.clone(), range });
            if drawable { self.repair(&key); }
            keys.push(key);
        }
        self.tiles.insert(id, Resident { buffer, count, keys });
        self.count = total;
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<bool> {
        if id.is_empty() { return Err("invalid tile ID".into()); }
        Ok(self.detach(id))
    }

    fn detach(&mut self, id: &str) -> bool {
        let Some(old) = self.tiles.remove(id) else { return false; };
        self.count -= old.count;
        for key in old.keys {
            if self.features.remove(&key).is_some_and(|s| !s.range.is_empty()) {
                self.boundaries.remove(&key);
                self.repair(&key);
            }
        }
        true
    }

    fn repair(&mut self, key: &String) {
        // Empty instances still own IDs, but cannot split a draw.
        let mut previous = self.features.range::<String, _>(..key)
            .rev().map(|(_, s)| s).find(|s| !s.range.is_empty());
        for (id, span) in self.features.range::<String, _>(key..) {
            if span.range.is_empty() { continue; }
            if previous.is_some_and(|p| p.tile == span.tile) {
                self.boundaries.remove(id);
            } else {
                self.boundaries.insert(id.clone(), Boundary {
                    previous_end: previous.map_or(0, |p| p.range.end),
                    tile: span.tile.clone(),
                    start: span.range.start,
                });
            }
            if id != key { break; } // Only the first drawable successor can change.
            previous = Some(span);
        }
    }

    pub fn ranges(&self) -> impl Iterator<Item = (&B, Range<u32>)> {
        let mut boundaries = self.boundaries.values().peekable();
        std::iter::from_fn(move || {
            let first = boundaries.next()?;
            let tile = &self.tiles[&first.tile];
            let end = boundaries.peek().map_or(tile.count as u32, |next| next.previous_end);
            Some((&tile.buffer, first.start..end))
        })
    }
}

/// A scene with an immutable registry and independently replaceable tiles.
pub struct TileSet(TileStore<Vec<Vertex>>);

impl TileSet {
    pub fn new(scene: Scene) -> Result<Self> {
        TileStore::load(scene, Ok).map(Self)
    }

    pub fn add_tile(&mut self, tile: Tile) -> Result<()> {
        let pending = self.0.prepare(tile, Edit::Add, Ok)?;
        self.0.commit(pending)
    }

    pub fn replace_tile(&mut self, tile: Tile) -> Result<()> {
        let pending = self.0.prepare(tile, Edit::Replace, Ok)?;
        self.0.commit(pending)
    }

    pub fn remove_tile(&mut self, id: &str) -> Result<bool> {
        self.0.remove(id)
    }

    /// The same globally ordered layout as bake(scene).
    pub fn bake(&self) -> Vec<f32> {
        let mut result = Vec::with_capacity(self.0.count * 11);
        for (vertices, range) in self.0.ranges() {
            let slice = &vertices[range.start as usize..range.end as usize];
            result.extend_from_slice(bytemuck::cast_slice(slice));
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty() -> TileStore<i32> {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.tiles.clear();
        TileStore::load(scene, |_| unreachable!()).unwrap()
    }

    fn piece(id: &str, keys: &[&str]) -> Tile {
        let meshes = keys.iter().map(|&name| crate::Mesh {
            id: name.into(), material: "clay".into(), indices: vec![0, 1, 2],
            vertices: vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]],
        }).collect();
        Tile { id: id.into(), meshes, instances: vec![] }
    }

    fn draws(store: &TileStore<i32>) -> Vec<(i32, Range<u32>)> {
        store.ranges().map(|(buffer, range)| (*buffer, range)).collect()
    }

    #[test]
    fn preflight_and_commit_both_enforce_residency_and_ownership() {
        let mut store = empty();
        // Model the occupied budget without allocating a multi-million-vertex fixture.
        store.count = MAX_VERTICES - 3;
        let a = piece("a", &["first"]);
        let b = piece("b", &["second"]);
        let first = store.prepare(a.clone(), Edit::Add, |_| Ok(1)).unwrap();
        let second = store.prepare(b.clone(), Edit::Add, |_| Ok(2)).unwrap();
        store.commit(first).unwrap();
        assert_eq!(store.commit(second).unwrap_err(), "invalid or oversized geometry");
        let over = store.prepare(b, Edit::Add, |_| panic!("over budget before upload"));
        assert_eq!(over.err().as_deref(), Some("invalid or oversized geometry"));
        let larger = piece("a", &["first", "extra"]);
        let over = store.prepare(larger, Edit::Replace, |_| panic!("oversized replacement"));
        assert_eq!(over.err().as_deref(), Some("invalid or oversized geometry"));
        let equal = store.prepare(a, Edit::Replace, |_| Ok(3)).unwrap();
        assert_eq!(draws(&store), [(1, 0..3)]);
        store.commit(equal).unwrap();
        assert_eq!(draws(&store), [(3, 0..3)]);

        let mut store = empty();
        let a = store.prepare(piece("a", &["same"]), Edit::Add, |_| Ok(1)).unwrap();
        let b = store.prepare(piece("b", &["same"]), Edit::Add, |_| Ok(2)).unwrap();
        store.commit(b).unwrap();
        assert_eq!(store.commit(a).unwrap_err(), "invalid feature ID");
        let bad = store.prepare(piece("a", &["same"]), Edit::Add, |_| panic!("ownership conflict"));
        assert_eq!(bad.err().as_deref(), Some("invalid feature ID"));
        let missing = store.prepare(piece("absent", &[]), Edit::Replace, |_| panic!("missing"));
        assert_eq!(missing.err().as_deref(), Some("unknown tile ID"));
        assert_eq!(draws(&store), [(2, 0..3)]);
    }

    #[test]
    fn collapsed_instance_owns_its_id_without_splitting_a_draw() {
        let mut store = empty();
        let a = store.prepare(piece("a", &["a", "c"]), Edit::Add, |_| Ok(1)).unwrap();
        store.commit(a).unwrap();
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let mut instance = scene.tiles[0].instances.pop().unwrap();
        instance.id = "b".into();
        instance.at = [1e10; 3]; // The whole instance rounds to one f32 position.
        let mut tile = piece("b", &[]);
        tile.instances.push(instance);
        let b = store.prepare(tile, Edit::Add, |v| { assert!(v.is_empty()); Ok(2) }).unwrap();
        store.commit(b).unwrap();
        let conflict = store.prepare(piece("c", &["b"]), Edit::Add, |_| panic!("duplicate"));
        assert_eq!(conflict.err().as_deref(), Some("invalid feature ID"));
        assert_eq!(draws(&store), [(1, 0..6)]);
        store.remove("b").unwrap();
        assert_eq!(draws(&store), [(1, 0..6)]);
    }

    #[test]
    fn changing_one_tile_splits_and_rejoins_only_adjacent_draws() {
        let mut store = empty();
        let a = store.prepare(piece("z", &["g", "a", "c", "d"]), Edit::Add, |_| Ok(1)).unwrap();
        store.commit(a).unwrap();
        assert_eq!(draws(&store), [(1, 0..12)]);
        let b = store.prepare(piece("a", &["b", "e", "f"]), Edit::Add, |_| Ok(2)).unwrap();
        store.commit(b).unwrap();
        assert_eq!(draws(&store), [
            (1, 0..3), (2, 0..3), (1, 3..9), (2, 3..9), (1, 9..12),
        ]);
        let c = store.prepare(piece("m", &["0", "h"]), Edit::Add, |_| Ok(3)).unwrap();
        store.commit(c).unwrap();
        store.remove("a").unwrap();
        assert_eq!(draws(&store), [(3, 0..3), (1, 0..12), (3, 3..6)]);
        let d = store.prepare(piece("z", &["i", "j"]), Edit::Replace, |_| Ok(4)).unwrap();
        store.commit(d).unwrap();
        assert_eq!(draws(&store), [(3, 0..6), (4, 0..6)]);
        let blank = store.prepare(piece("m", &[]), Edit::Replace, |_| Ok(5)).unwrap();
        store.commit(blank).unwrap();
        assert_eq!(draws(&store), [(4, 0..6)]);
        assert!(store.remove("m").unwrap());
        assert!(store.remove("z").unwrap());
        assert!(draws(&store).is_empty());
    }

    #[test]
    fn only_a_successful_edit_swaps_the_selected_buffer() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let tile = Tile {
            id: "second".into(), meshes: vec![], instances: vec![scene.tiles[0].instances.pop().unwrap()],
        };
        let mut store = TileStore::load(scene, |_| Ok(1)).unwrap();
        let add = store.prepare(tile.clone(), Edit::Add, |_| Ok(2)).unwrap();
        store.commit(add).unwrap();
        let ids = |world: &TileStore<i32>| world.ranges().map(|(b, _)| *b).collect::<Vec<_>>();
        let bad = store.prepare(tile.clone(), Edit::Replace, |_| Err("upload failed".into()));
        assert_eq!(bad.err().as_deref(), Some("upload failed"));
        assert_eq!(ids(&store), [1, 2]);
        let change = store.prepare(tile.clone(), Edit::Replace, |_| Ok(3)).unwrap();
        assert_eq!(ids(&store), [1, 2]);
        store.commit(change).unwrap();
        assert_eq!(ids(&store), [1, 3]);
        let late = store.prepare(tile, Edit::Replace, |_| Ok(4)).unwrap();
        store.remove("second").unwrap();
        assert_eq!(store.commit(late).unwrap_err(), "unknown tile ID");
        assert_eq!(ids(&store), [1]);
    }
}
