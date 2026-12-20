use crate::{geometry::{Library, Vertex, MAX_VERTICES}, Result, Scene, Tile};
use std::{collections::BTreeMap, ops::Range};

#[derive(Clone, Copy)]
pub(crate) enum Edit { Add, Replace }

struct Resident<B> {
    buffer: B,
    count: usize,
}

pub(crate) struct Pending<B> {
    id: String,
    edit: Edit,
    resident: Resident<B>,
    features: Vec<(String, Range<u32>)>,
}

#[derive(Clone)]
struct Span {
    tile: String,
    range: Range<u32>,
}

/// One allocation per tile. The same ownership and ordering rules drive CPU and GPU output.
pub(crate) struct TileStore<B> {
    pub library: Library,
    tiles: BTreeMap<String, Resident<B>>,
    features: BTreeMap<String, Span>,
    order: Vec<Span>,
    count: usize,
}

impl<B> TileStore<B> {
    pub fn load(scene: Scene, mut upload: impl FnMut(Vec<Vertex>) -> Result<B>) -> Result<Self> {
        let (library, tiles) = Library::build(scene)?;
        let mut store = Self {
            library, tiles: BTreeMap::new(), features: BTreeMap::new(),
            order: Vec::new(), count: 0,
        };
        for tile in tiles {
            let pending = store.prepare(tile, Edit::Add, &mut upload)?;
            store.install(pending)?;
        }
        store.reorder();
        Ok(store)
    }

    pub fn prepare(&self, tile: Tile, edit: Edit, upload: impl FnOnce(Vec<Vertex>) -> Result<B>) -> Result<Pending<B>> {
        if tile.id.is_empty() { return Err("invalid tile ID".into()); }
        let geometry = self.library.tile(&tile)?;
        let count = geometry.vertices.len();
        let buffer = upload(geometry.vertices)?;
        Ok(Pending {
            id: tile.id, edit, resident: Resident { buffer, count }, features: geometry.features,
        })
    }

    fn install(&mut self, pending: Pending<B>) -> Result<()> {
        // Validate against the current registry, including other edits committed during upload.
        let Pending { id, edit, resident, features } = pending;
        let previous = match (edit, self.tiles.get(&id)) {
            (Edit::Add, None) => 0,
            (Edit::Add, Some(_)) => return Err("duplicate tile ID".into()),
            (Edit::Replace, Some(old)) => old.count,
            (Edit::Replace, None) => return Err("unknown tile ID".into()),
        };
        let total = self.count - previous + resident.count;
        if total > MAX_VERTICES { return Err("invalid or oversized geometry".into()); }
        for (key, _) in &features {
            if self.features.get(key).is_some_and(|span| span.tile != id) {
                return Err("invalid feature ID".into());
            }
        }

        // Every fallible step precedes the swap, including buffer creation.
        if self.tiles.insert(id.clone(), resident).is_some() {
            self.features.retain(|_, span| span.tile != id);
        }
        for (key, range) in features {
            self.features.insert(key, Span { tile: id.clone(), range });
        }
        self.count = total;
        Ok(())
    }

    pub fn commit(&mut self, pending: Pending<B>) -> Result<()> {
        self.install(pending)?;
        self.reorder();
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<bool> {
        if id.is_empty() { return Err("invalid tile ID".into()); }
        let Some(old) = self.tiles.remove(id) else { return Ok(false); };
        self.count -= old.count;
        self.features.retain(|_, span| span.tile != id);
        self.reorder();
        Ok(true)
    }

    fn reorder(&mut self) {
        // Tile labels and arrival order must never break depth ties. Adjacent ranges
        // in feature ID order can share a draw without repacking either buffer.
        self.order.clear();
        for span in self.features.values() {
            if span.range.is_empty() { continue; }
            if let Some(last) = self.order.last_mut() {
                if last.tile == span.tile && last.range.end == span.range.start {
                    last.range.end = span.range.end;
                    continue;
                }
            }
            self.order.push(span.clone());
        }
    }

    pub fn ranges(&self) -> impl Iterator<Item = (&B, Range<u32>)> {
        self.order.iter().map(move |span| (&self.tiles[&span.tile].buffer, span.range.clone()))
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
