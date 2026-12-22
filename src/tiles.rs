use crate::lighting::Light;
use crate::{geometry::{Library, Vertex, MAX_VERTICES}, Result, Scene, Tile};
use glam::{Mat4, Vec3};
use std::{collections::{BTreeMap, BTreeSet}, ops::Range};

#[derive(Clone, Copy)]
pub(crate) enum Edit { Add, Replace }

/// Axis-aligned extent of the vertices of a tile or a block.
#[derive(Clone, Copy)]
struct Bounds { min: Vec3, max: Vec3 }

impl Bounds {
    const EMPTY: Self = Self { min: Vec3::INFINITY, max: Vec3::NEG_INFINITY };

    // An empty tile has no draws. Its inverted extent is never tested.
    fn new(vertices: &[Vertex]) -> Self {
        vertices.iter().map(|v| Vec3::from(v.position)).fold(
            Self::EMPTY,
            |b, p| Self { min: b.min.min(p), max: b.max.max(p) },
        )
    }

    // Reject only if every corner is beyond the same clipping plane. Then no
    // triangle inside can produce a fragment. Boxes across a corner of the
    // volume are kept. The margin covers rounding in the vertex shader.
    fn meets(&self, clip: &Mat4) -> bool {
        let mut outside = [true; 6];
        for i in 0..8 {
            let pick = |bit: usize, a: f32, b: f32| if i & bit == 0 { a } else { b };
            let p = *clip * Vec3::new(
                pick(1, self.min.x, self.max.x), pick(2, self.min.y, self.max.y),
                pick(4, self.min.z, self.max.z),
            ).extend(1.);
            let margin = 1e-4 * (p.abs().max_element() + 1.);
            let planes = [p.w + p.x, p.w - p.x, p.w + p.y, p.w - p.y, p.z, p.w - p.z];
            for (out, distance) in outside.iter_mut().zip(planes) {
                *out &= distance < -margin;
            }
        }
        !outside.contains(&true)
    }
}

// Vertices per culling block. A multiple of three keeps triangles whole.
const BLOCK: u32 = 3 * 512;

struct Resident<B> {
    buffer: B,
    bounds: Bounds,
    blocks: Vec<Bounds>,
    lights: Vec<Light>,
    count: usize,
    keys: Vec<String>,
}

impl<B> Resident<B> {
    // Join neighbouring blocks that meet the clip volume. Large meshes and many
    // small features cull alike, and the vertices keep their order.
    fn parts(&self, range: Range<u32>, clip: Mat4) -> impl Iterator<Item = Range<u32>> + '_ {
        let mut at = range.start;
        std::iter::from_fn(move || {
            let meets = |at: u32| self.blocks[(at / BLOCK) as usize].meets(&clip);
            let after = |at: u32| ((at / BLOCK + 1) * BLOCK).min(range.end);
            while at < range.end && !meets(at) { at = after(at); }
            let start = at;
            while at < range.end && meets(at) { at = after(at); }
            (start < at).then_some(start..at)
        })
    }
}

struct Candidate<B> {
    id: String,
    buffer: B,
    bounds: Bounds,
    blocks: Vec<Bounds>,
    lights: Vec<Light>,
    count: usize,
    features: Vec<(String, Range<u32>)>,
}

// Name every affected tile up front. This lets a replacement release its
// predecessor's budget and feature IDs even if another member uploads first.
pub(crate) struct Pending<B> {
    ids: BTreeSet<String>,
    edit: Edit,
    tiles: Vec<Candidate<B>>,
    count: usize,
}

impl<B> Pending<B> {
    pub fn new(ids: Vec<String>, edit: Edit) -> Result<Self> {
        let len = ids.len();
        let ids: BTreeSet<_> = ids.into_iter().collect();
        if ids.is_empty() || ids.contains("") { return Err("invalid tile ID".into()); }
        if ids.len() != len { return Err("duplicate tile ID".into()); }
        Ok(Self { ids, edit, tiles: Vec::new(), count: 0 })
    }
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

    fn budget(&self, pending: &Pending<B>, extra: usize) -> Result<usize> {
        let mut total = self.count + pending.count + extra;
        for id in &pending.ids {
            match (pending.edit, self.tiles.get(id)) {
                (Edit::Add, None) => {}
                (Edit::Add, Some(_)) => return Err("duplicate tile ID".into()),
                (Edit::Replace, Some(old)) => total -= old.count,
                (Edit::Replace, None) => return Err("unknown tile ID".into()),
            }
        }
        if total > MAX_VERTICES { return Err("invalid or oversized geometry".into()); }
        Ok(total)
    }

    fn ownership(&self, pending: &Pending<B>, features: &[(String, Range<u32>)]) -> Result<()> {
        for (key, _) in features {
            if self.features.get(key).is_some_and(|span| !pending.ids.contains(&span.tile)) {
                return Err("invalid feature ID".into());
            }
        }
        Ok(())
    }

    pub fn prepare(&self, tile: Tile, edit: Edit, upload: impl FnOnce(Vec<Vertex>) -> Result<B>) -> Result<Pending<B>> {
        let mut pending = Pending::new(vec![tile.id.clone()], edit)?;
        self.stage(&mut pending, tile, upload)?;
        Ok(pending)
    }

    pub fn stage(&self, pending: &mut Pending<B>, tile: Tile,
                 upload: impl FnOnce(Vec<Vertex>) -> Result<B>) -> Result<()> {
        if !pending.ids.contains(&tile.id) || pending.tiles.iter().any(|t| t.id == tile.id) {
            return Err("unexpected tile ID".into());
        }
        let geometry = self.library.tile(&tile)?;
        let count = geometry.vertices.len();
        self.budget(pending, count)?;
        self.ownership(pending, &geometry.features)?;
        // Library::tile emits sorted IDs. Do not copy them into a second index.
        for staged in &pending.tiles {
            if geometry.features.iter().any(|(key, _)| {
                staged.features.binary_search_by(|(other, _)| other.cmp(key)).is_ok()
            }) {
                return Err("invalid feature ID".into());
            }
        }
        let blocks: Vec<_> = geometry.vertices.chunks(BLOCK as usize).map(Bounds::new).collect();
        let bounds = blocks.iter().fold(Bounds::EMPTY, |a, b| Bounds {
            min: a.min.min(b.min), max: a.max.max(b.max),
        });
        let buffer = upload(geometry.vertices)?;
        pending.tiles.push(Candidate {
            id: tile.id, buffer, bounds, blocks, count, features: geometry.features, lights: geometry.lights,
        });
        pending.count += count;
        Ok(())
    }

    pub fn commit(&mut self, pending: Pending<B>) -> Result<()> {
        // Other uploads can settle first. Recheck before touching any resident data.
        if pending.tiles.len() != pending.ids.len() { return Err("incomplete tile edit".into()); }
        let total = self.budget(&pending, 0)?;
        for tile in &pending.tiles { self.ownership(&pending, &tile.features)?; }
        for id in &pending.ids { self.detach(id); }
        for tile in pending.tiles { self.insert(tile); }
        self.count = total;
        Ok(())
    }

    fn insert(&mut self, tile: Candidate<B>) {
        let Candidate { id, buffer, bounds, blocks, count, features, lights } = tile;
        let mut keys = Vec::with_capacity(features.len());
        for (key, range) in features {
            let drawable = !range.is_empty();
            self.features.insert(key.clone(), Span { tile: id.clone(), range });
            if drawable { self.repair(&key); }
            keys.push(key);
        }
        self.tiles.insert(id, Resident { buffer, bounds, blocks, count, keys, lights });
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

    pub fn lights(&self) -> impl Iterator<Item = &Light> {
        self.tiles.values().flat_map(|t| &t.lights)
    }

    fn draws(&self) -> impl Iterator<Item = (&Resident<B>, Range<u32>)> {
        let mut boundaries = self.boundaries.values().peekable();
        std::iter::from_fn(move || {
            let first = boundaries.next()?;
            let tile = &self.tiles[&first.tile];
            let end = boundaries.peek().map_or(tile.count as u32, |next| next.previous_end);
            Some((tile, first.start..end))
        })
    }

    pub fn ranges(&self) -> impl Iterator<Item = (&B, Range<u32>)> {
        self.draws().map(|(tile, range)| (&tile.buffer, range))
    }

    /// The same vertices in the same order, without tiles and blocks outside a
    /// pass's own clip volume. A shadow pass must test its light, not the camera.
    pub fn visible(&self, clip: Mat4) -> impl Iterator<Item = (&B, Range<u32>)> {
        self.draws().filter(move |(tile, _)| tile.bounds.meets(&clip))
            .flat_map(move |(tile, range)| {
                tile.parts(range, clip).map(move |part| (&tile.buffer, part))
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

    /// Replace a connected set of resident tiles together, or preserve them all.
    pub fn replace_tiles(&mut self, tiles: Vec<Tile>) -> Result<()> {
        let ids = tiles.iter().map(|t| t.id.clone()).collect();
        let mut pending = Pending::new(ids, Edit::Replace)?;
        for tile in tiles { self.0.stage(&mut pending, tile, Ok)?; }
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
            result.extend(slice.iter().flat_map(Vertex::canonical));
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Mesh;

    #[test]
    fn lights_follow_material_priority_and_transactional_tile_ownership() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let source = |text: String, priority| crate::Source {
            sha256: crate::content_hash(&text), text, priority,
        };
        let mut pack = serde_json::json!({
            "format": 1, "id": "fixture", "version": "1", "models": {},
            "materials": { "clay": scene.materials.remove("clay").unwrap() },
            "lighting": { "fixtures": {}, "emitters": {
                "clay": { "trigger": "night", "radiance": [4,2,1], "reach": 6 }
            }}
        });
        scene.packs.push(source(pack.to_string(), 1));
        let mut store = TileStore::load(scene.clone(), |_| Ok(())).unwrap();
        assert_eq!(store.lights().count(), 2);
        let mut tile = scene.tiles[0].clone();
        tile.instances.pop();
        let edit = store.prepare(tile, Edit::Replace, |_| Ok(())).unwrap();
        assert_eq!(store.lights().count(), 2);
        store.commit(edit).unwrap();
        assert_eq!(store.lights().count(), 1);
        assert_eq!(store.lights().next().unwrap().position, [0., 0., 1.5, 6.]);
        store.remove("base").unwrap();
        assert_eq!(store.lights().count(), 0);

        pack["id"] = serde_json::json!("unlit");
        pack.as_object_mut().unwrap().remove("lighting");
        scene.packs.insert(0, source(pack.to_string(), 2));
        let unlit = TileStore::load(scene, |_| Ok(())).unwrap();
        assert_eq!(unlit.lights().count(), 0);
    }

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

    fn block(id: &str, min: [f32; 3], max: [f32; 3]) -> Tile {
        let mut tile = piece(id, &[id]);
        tile.meshes[0].vertices = vec![min, [max[0], min[1], max[2]], max];
        tile
    }

    fn residents(tiles: Vec<Tile>) -> TileStore<i32> {
        let mut store = empty();
        for (i, tile) in tiles.into_iter().enumerate() {
            let edit = store.prepare(tile, Edit::Add, |_| Ok(i as i32)).unwrap();
            store.commit(edit).unwrap();
        }
        store
    }

    fn seen(store: &TileStore<i32>, clip: Mat4) -> Vec<i32> {
        store.visible(clip).map(|(buffer, _)| *buffer).collect()
    }

    fn view(eye: Vec3, target: Vec3) -> Mat4 {
        Mat4::perspective_rh(0.8, 16. / 9., 0.5, 500.) * Mat4::look_at_rh(eye, target, Vec3::Z)
    }

    #[test]
    fn culling_keeps_tiles_that_touch_or_enclose_the_view_and_their_draw_order() {
        let camera = view(Vec3::new(0., 0., 20.), Vec3::new(0., 100., 0.));
        let store = residents(vec![
            block("a-ahead", [-20., 50., 0.], [20., 90., 10.]),
            block("b-behind", [-20., -90., 0.], [20., -50., 10.]),
            block("c-around", [-900., -900., -1.], [900., 900., 60.]),
            block("d-left", [-900., 40., 0.], [-500., 60., 10.]),
            block("e-edge", [-900., 40., 0.], [0., 60., 10.]),
            block("f-far", [-20., 900., 0.], [20., 990., 10.]),
            block("g-above", [-20., 40., 300.], [20., 60., 400.]),
        ]);
        assert_eq!(seen(&store, camera), [0, 2, 4]);
        // The public layout and residency never depend on a camera.
        assert_eq!(draws(&store).len(), 7);
        assert_eq!(seen(&store, Mat4::from_cols_array(&[f32::NAN; 16])).len(), 7);
    }

    #[test]
    fn a_caster_outside_the_camera_stays_in_the_shadow_pass() {
        let target = Vec3::new(0., 60., 0.);
        let camera = view(Vec3::new(0., 0., 30.), target);
        let sun = Vec3::new(-0.6, -0.6, 0.5).normalize();
        let radius = 100.;
        let light = Mat4::orthographic_rh(-radius, radius, -radius, radius, 0.1, 4. * radius)
            * Mat4::look_at_rh(target + sun * (2. * radius), target, Vec3::Z);
        let store = residents(vec![
            block("caster", [-40., -40., 0.], [-20., -10., 40.]),
            block("scene", [-10., 50., 0.], [10., 70., 10.]),
            block("unrelated", [2000., 2000., 0.], [2100., 2100., 40.]),
        ]);
        assert_eq!(seen(&store, camera), [1]);
        assert_eq!(seen(&store, light), [0, 1]);
    }

    #[test]
    fn a_rejected_tile_has_no_point_inside_the_clip_volume() {
        let mut state = 7u32;
        let mut random = |low: f32, high: f32| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            low + (high - low) * (state >> 8) as f32 / 16_777_216.
        };
        let (mut rejected, mut kept) = (0, 0);
        for _ in 0..4000 {
            let min = Vec3::new(random(-900., 900.), random(-900., 900.), random(-20., 60.));
            let max = min + Vec3::new(random(1., 600.), random(1., 600.), random(1., 90.));
            let eye = Vec3::new(random(-300., 300.), random(-300., 300.), random(2., 200.));
            let target = Vec3::new(random(-300., 300.), random(-300., 300.), 0.);
            let clip = view(eye, target);
            if (Bounds { min, max }).meets(&clip) { kept += 1; continue; }
            rejected += 1;
            for _ in 0..64 {
                let t = Vec3::new(random(0., 1.), random(0., 1.), random(0., 1.));
                let p = clip * (min + (max - min) * t).extend(1.);
                assert!(!(p.x.abs() <= p.w && p.y.abs() <= p.w && p.z >= 0. && p.z <= p.w));
            }
        }
        assert!(rejected > 500 && kept > 500, "{rejected} {kept}");
    }

    #[test]
    fn replacing_a_tile_refreshes_its_bounds() {
        let camera = view(Vec3::new(0., 0., 20.), Vec3::new(0., 100., 0.));
        let mut store = residents(vec![block("a", [-20., -90., 0.], [20., -50., 10.])]);
        assert!(seen(&store, camera).is_empty());
        let edit = store.prepare(
            block("a", [-20., 50., 0.], [20., 90., 10.]), Edit::Replace, |_| Ok(5)
        ).unwrap();
        assert!(seen(&store, camera).is_empty());
        store.commit(edit).unwrap();
        assert_eq!(seen(&store, camera), [5]);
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
    fn shared_replacements_transfer_ids_and_keep_old_buffers_on_failure() {
        let mut store = empty();
        let a = store.prepare(piece("a", &["x"]), Edit::Add, |_| Ok(1)).unwrap();
        let b = store.prepare(piece("b", &["y", "z"]), Edit::Add, |_| Ok(2)).unwrap();
        store.commit(a).unwrap();
        store.commit(b).unwrap();
        let original = draws(&store);
        let start = || Pending::new(vec!["a".into(), "b".into()], Edit::Replace).unwrap();
        let mut partial = start();
        store.stage(&mut partial, piece("a", &["y", "z"]), |_| Ok(3)).unwrap();
        assert_eq!(store.stage(&mut partial, piece("b", &["y"]), |_| panic!("duplicate"))
            .unwrap_err(), "invalid feature ID");
        assert_eq!(store.stage(&mut partial, piece("b", &["x"]), |_| Err("upload failed".into()))
            .unwrap_err(), "upload failed");
        assert_eq!(store.commit(partial).unwrap_err(), "incomplete tile edit");
        assert_eq!(draws(&store), original);

        // The first member grows. Its peer releases enough capacity.
        store.count = MAX_VERTICES;
        let mut swap = start();
        store.stage(&mut swap, piece("a", &["y", "z"]), |_| Ok(3)).unwrap();
        assert_eq!(store.stage(&mut swap, piece("b", &["x", "extra"]), |_| panic!("over budget"))
            .unwrap_err(), "invalid or oversized geometry");
        store.stage(&mut swap, piece("b", &["x"]), |_| Ok(4)).unwrap();
        assert_eq!(draws(&store), original);
        store.commit(swap).unwrap();
        assert_eq!(draws(&store), [(4, 0..3), (3, 0..6)]);
        assert_eq!(store.count, MAX_VERTICES);

        store.count -= 3;
        let mut late = start();
        store.stage(&mut late, piece("a", &["x", "extra"]), |_| Ok(5)).unwrap();
        store.stage(&mut late, piece("b", &["y", "z"]), |_| Ok(6)).unwrap();
        let concurrent = store.prepare(piece("c", &["c"]), Edit::Add, |_| Ok(7)).unwrap();
        store.commit(concurrent).unwrap();
        let before = draws(&store);
        assert_eq!(store.commit(late).unwrap_err(), "invalid or oversized geometry");
        assert_eq!(draws(&store), before);
    }

    #[test]
    fn batch_bake_matches_a_fresh_scene_after_a_swap_in_either_order() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.tiles = vec![piece("a", &["x"]), piece("b", &["y", "z"])];
        let mut set = TileSet::new(scene.clone()).unwrap();
        let mut reversed = TileSet::new(scene.clone()).unwrap();
        let before = set.bake();
        assert!(set.replace_tiles(Vec::new()).is_err());
        assert!(set.replace_tiles(vec![piece("a", &[]), piece("a", &[])]).is_err());
        assert!(set.replace_tiles(vec![piece("a", &[]), piece("absent", &[])]).is_err());
        assert_eq!(set.bake(), before);
        scene.tiles = vec![piece("b", &["x"]), piece("a", &["y", "z"])];
        scene.tiles[0].meshes[0].vertices[0][2] = 4.;
        let expected = crate::bake(scene.clone()).unwrap();
        assert_ne!(before, expected);
        set.replace_tiles(scene.tiles.clone()).unwrap();
        assert_eq!(set.bake(), expected);
        scene.tiles.reverse();
        reversed.replace_tiles(scene.tiles).unwrap();
        assert_eq!(reversed.bake(), expected);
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

    // A row of triangles along X in one mesh, then the same row as features.
    fn row(count: u32) -> [Tile; 2] {
        let mut mesh = Mesh { id: "row".into(), material: "felt".into(), vertices: vec![], indices: vec![] };
        let mut parts = Tile { id: "parts".into(), meshes: vec![], instances: vec![] };
        for i in 0..count {
            let x = i as f32;
            let points = [[x, 0., 0.], [x + 1., 0., 0.], [x, 1., 0.]];
            mesh.indices.extend([0, 1, 2].map(|k| mesh.vertices.len() as u32 + k));
            mesh.vertices.extend(points);
            parts.meshes.push(Mesh {
                id: format!("z{i:06}"), material: "felt".into(), vertices: points.to_vec(), indices: vec![0, 1, 2],
            });
        }
        [Tile { id: "mesh".into(), meshes: vec![mesh], instances: vec![] }, parts]
    }

    #[test]
    fn blocks_cull_inside_a_tile_without_losing_or_reordering_a_visible_triangle() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        // Several blocks per tile. The last one is only partly filled.
        scene.tiles = row(BLOCK + 100).into();
        // Another tile's feature splits the row, so a draw starts inside a block.
        let mut wedge = scene.tiles[1].meshes[100].clone();
        wedge.id.push('a');
        scene.tiles.push(Tile { id: "wedge".into(), meshes: vec![wedge], instances: vec![] });
        let store = TileStore::load(scene, Ok).unwrap();
        assert!(store.ranges().any(|(_, r)| r.start % BLOCK != 0));
        let far = BLOCK as f32;
        for (from, to) in [(-10., 5.), (100., 700.), (520., 600.), (far - 3., far + 200.), (-1., 2. * far), (far + 200., far + 300.)] {
            let clip = Mat4::orthographic_rh(from, to, -2., 2., -2., 2.);
            let all: Vec<_> = store.ranges().map(|(b, r)| (b.as_ptr(), r)).collect();
            let kept: Vec<_> = store.visible(clip).map(|(b, r)| (b.as_ptr(), r)).collect();
            // Parts of one draw are joined. Two draws can touch where a culled tile splits them.
            assert!(kept.windows(2).all(|w| w[0].0 != w[1].0 || w[0].1.end < w[1].1.start
                || w[0].1.end == w[1].1.start && all.iter().any(|(b, r)| *b == w[1].0 && r.start == w[1].1.start)));
            assert!(kept.iter().all(|(_, r)| r.start < r.end && r.start % 3 == 0 && r.end % 3 == 0));
            let (mut needed, mut drawn) = (0, 0);
            for (buffer, range) in store.ranges() {
                for t in range.step_by(3) {
                    let on = kept.iter().any(|(b, r)| *b == buffer.as_ptr() && r.contains(&t));
                    let x = [0, 1, 2].map(|k| buffer[t as usize + k].position[0]);
                    let seen = x.iter().any(|&x| x >= from) && x.iter().any(|&x| x <= to);
                    assert!(on || !seen, "triangle {t} is missing");
                    needed += seen as u32;
                    drawn += on as u32;
                }
            }
            // Each end of a run can add at most one block of triangles per draw.
            assert!(drawn <= needed + 6 * BLOCK / 3, "{drawn} for {needed}");
            assert_eq!(needed == 0, kept.is_empty());
            assert!(kept.iter().all(|(b, r)| all.iter().any(|(a, whole)| a == b && whole.start <= r.start && r.end <= whole.end)));
        }
    }
}
