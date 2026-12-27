use crate::lighting::Light;
use crate::geometry::instances::Instances;
use crate::{geometry::{Bounds, Library, TileGeometry, Vertex, BLOCK}, Result, Scene, Tile};
use glam::{Mat4, Vec3, Vec4};
use std::{cmp::Ordering, collections::{BTreeMap, BTreeSet}, ops::Range, sync::Arc};

pub(crate) const VERTEX_LIMIT: &str = "tile vertex budget exceeded";

#[derive(Clone, Copy)]
pub(crate) enum Edit { Add, Replace }

pub(crate) struct Frustum {
    planes: [Vec4; 6],
    error: Vec4,
}

impl Frustum {
    pub fn new(clip: Mat4) -> Self {
        let [x, y, z, w] = std::array::from_fn(|i| clip.row(i));
        Self {
            planes: [w + x, w - x, w + y, w - y, z, w - z],
            error: x.abs().max(y.abs()).max(z.abs()).max(w.abs()),
        }
    }

    /// Grows with the distance from the near plane. Only good for putting places in order.
    pub fn depth(&self, p: Vec3) -> f32 { self.planes[4].dot(p.extend(1.)) }

    pub(crate) fn meets(&self, b: &Bounds) -> bool {
        if b.min.x > b.max.x { return false; }
        let guard = 1e-4 * (self.error.dot(b.min.abs().max(b.max.abs()).extend(1.)) + 1.);
        !self.planes.iter().any(|plane| {
            let n = plane.truncate();
            let far = Vec3::select(n.cmpge(Vec3::ZERO), b.max, b.min);
            n.dot(far) + plane.w < -guard
        })
    }
}

/// The space between the camera and what it looks at, which a cutaway keeps free of whatever stands in it.
#[derive(Clone, Copy)]
pub(crate) struct Passage {
    from: Vec3,
    to: Vec3,
    radius: Vec3,
    floor: f32,
}

impl Passage {
    /// The shader cuts up to this many radii from the line between the two, less and less towards the end.
    const EDGE: f32 = 1.35;
    pub const PATH_EDGE: f32 = 1.18;

    pub fn new(area: &crate::Cutaway, eye: Vec3) -> Self {
        let mut low = Vec3::from(area.center);
        let mut high = low;
        for &point in area.path.as_deref().unwrap_or_default() {
            low = low.min(point.into());
            high = high.max(point.into());
        }
        // Every intermediate sightline lies within one half-extent of the middle
        // sightline. Expanding each slab separately keeps a long thin path narrow.
        let half = (high - low) * 0.5;
        let reach = (Self::EDGE * area.radius).max(Self::PATH_EDGE * area.path_radius.unwrap_or(area.radius));
        Self { from: low + half, to: eye, radius: half + reach, floor: low.z }
    }

    /// Whether the shader could cut anything in a box. It never cuts below the middle of what is looked at.
    pub fn meets(&self, b: &Bounds) -> bool {
        if b.min.x > b.max.x || b.max.z <= self.floor { return false; }
        let (low, high) = (b.min - self.radius, b.max + self.radius);
        let step = self.to - self.from;
        let (mut start, mut end) = (0f32, 1f32);
        for i in 0..3 {
            if step[i].abs() < 1e-6 {
                if self.from[i] < low[i] || self.from[i] > high[i] { return false; }
                continue;
            }
            let (s, t) = ((low[i] - self.from[i]) / step[i], (high[i] - self.from[i]) / step[i]);
            (start, end) = (start.max(s.min(t)), end.min(s.max(t)));
        }
        start <= end
    }
}

#[derive(Default)]
pub(crate) struct Casters { planes: Vec<Vec4> }

impl Casters {
    pub fn new(view: [Vec3; 5], low: f32, high: f32, light: &Mat4, margin: f32) -> Self {
        let mut points = Vec::with_capacity(16);
        for (a, b) in [(0, 1), (0, 2), (0, 3), (0, 4), (1, 2), (2, 3), (3, 4), (4, 1)] {
            let (a, step) = (view[a], view[b] - view[a]);
            let (mut start, mut end) = (0f32, 1f32);
            if step.z == 0. {
                if a.z < low || a.z > high { continue; }
            } else {
                let (s, t) = ((low - a.z) / step.z, (high - a.z) / step.z);
                start = start.max(s.min(t));
                end = end.min(s.max(t));
            }
            if start > end { continue; }
            for t in [start, end] {
                let p = light.project_point3(a + step * t).truncate();
                if points.iter().all(|&q| p.distance_squared(q) > 1e-10) { points.push(p); }
            }
        }
        let mut planes = Vec::new();
        for &p in &points {
            for &q in &points {
                let Some(normal) = (q - p).perp().try_normalize() else { continue; };
                let nearest = points.iter().map(|r| normal.dot(*r)).fold(f32::INFINITY, f32::min);
                if nearest >= normal.dot(p) - 1e-4 {
                    planes.push(light.row(0) * normal.x + light.row(1) * normal.y
                        + Vec4::W * (margin - nearest));
                }
            }
        }
        Self { planes }
    }

    pub(crate) fn include(&self, b: &Bounds) -> bool {
        let (center, half) = ((b.min + b.max) * 0.5, (b.max - b.min) * 0.5);
        !self.planes.iter().any(|plane| {
            let normal = plane.truncate();
            normal.dot(center) + normal.abs().dot(half) + plane.w < 0.
        })
    }
}

struct Resident<B> {
    buffer: B,
    bounds: Bounds,
    blocks: Vec<Bounds>,
    facade_batches: bool,
    lights: Vec<Light>,
    count: usize,
    draw_count: usize,
    keys: Vec<String>,
}

type SpanDraw = (Range<u32>, bool);

// Keep two ordered spans per dense facade buffer. If a third becomes
// visible, join the adjacent pair that adds fewer clipped vertices or
// sends fewer regular vertices through the more expensive cutaway path.
// Neither merge can drop a visible triangle or turn off a required cut.
fn pair_spans(mut spans: impl Iterator<Item = SpanDraw>) -> [Option<SpanDraw>; 2] {
    let extra = |(a, x): &SpanDraw, (b, y): &SpanDraw| {
        b.start - a.end + if x == y { 0 } else if *x { b.end - b.start } else { a.end - a.start }
    };
    let Some(mut left) = spans.next() else { return [None, None]; };
    let Some(mut right) = spans.next() else { return [Some(left), None]; };
    for next in spans {
        if extra(&left, &right) < extra(&right, &next) {
            left.0.end = right.0.end;
            left.1 |= right.1;
            right = next;
        } else {
            right.0.end = next.0.end;
            right.1 |= next.1;
        }
    }
    [Some(left), Some(right)]
}

impl<B> Resident<B> {
    /// The second value tells what `near` says about the blocks of a part.
    fn parts<'a>(&'a self, range: Range<u32>, clip: &'a Frustum, casters: &'a Casters,
                 near: impl Fn(&Bounds) -> bool + 'a) -> impl Iterator<Item = (Range<u32>, bool)> + 'a {
        let mut at = range.start;
        let mut spans = std::iter::from_fn(move || {
            let meets = |at: u32| {
                let block = &self.blocks[(at / BLOCK) as usize];
                clip.meets(block) && casters.include(block)
            };
            let after = |at: u32| ((at / BLOCK + 1) * BLOCK).min(range.end);
            while at < range.end && !meets(at) { at = after(at); }
            let start = at;
            if start >= range.end { return None; }
            let near_at = |at: u32| near(&self.blocks[(at / BLOCK) as usize]);
            let same = near_at(start);
            while at < range.end && meets(at) && near_at(at) == same { at = after(at); }
            Some((start..at, same))
        });
        // Never bridge a gap excluded by a separate shadow caster test.
        let pair = if self.facade_batches && casters.planes.is_empty() { pair_spans(spans.by_ref()) } else { [None, None] };
        pair.into_iter().flatten().chain(spans)
    }
}

struct Candidate<B> {
    id: String,
    buffer: B,
    bounds: Bounds,
    blocks: Vec<Bounds>,
    facade_batches: bool,
    lights: Vec<Light>,
    count: usize,
    draw_count: usize,
    features: Vec<(String, Range<u32>)>,
}

pub(crate) struct Pending<B> {
    ids: BTreeSet<String>,
    additions: BTreeSet<String>,
    tiles: Vec<Candidate<B>>,
    count: usize,
}

impl<B> Pending<B> {
    /// The tile that came last and the box around everything in it.
    #[cfg(target_arch = "wasm32")]
    pub fn last(&mut self) -> Option<(&str, &mut B, &mut Bounds)> {
        self.tiles.last_mut().map(|tile| (tile.id.as_str(), &mut tile.buffer, &mut tile.bounds))
    }

    #[cfg(target_arch = "wasm32")]
    pub fn last_buffer(&self) -> Option<&B> {
        self.tiles.last().map(|tile| &tile.buffer)
    }

    pub fn new(ids: Vec<String>, edit: Edit) -> Result<Self> {
        let len = ids.len();
        let ids: BTreeSet<_> = ids.into_iter().collect();
        if ids.is_empty() || ids.contains("") { return Err("invalid tile ID".into()); }
        if ids.len() != len { return Err("duplicate tile ID".into()); }
        let additions = match edit { Edit::Add => ids.clone(), Edit::Replace => BTreeSet::new() };
        Ok(Self { ids, additions, tiles: Vec::new(), count: 0 })
    }

    pub fn exchange(ids: Vec<String>, additions: Vec<String>) -> Result<Self> {
        let mut pending = Self::new(ids, Edit::Replace)?;
        for id in additions {
            if !pending.ids.contains(&id) { return Err("unexpected tile ID".into()); }
            if !pending.additions.insert(id) { return Err("duplicate tile ID".into()); }
        }
        Ok(pending)
    }
}

struct Span {
    tile: Arc<str>,
    range: Range<u32>,
}

struct Boundary {
    previous_end: u32,
    tile: Arc<str>,
    start: u32,
}

fn share_id(a: &[(String, Range<u32>)], b: &[(String, Range<u32>)]) -> bool {
    let (mut i, mut j) = (0, 0);
    while let (Some((x, _)), Some((y, _))) = (a.get(i), b.get(j)) {
        match x.cmp(y) {
            Ordering::Less => i += 1,
            Ordering::Greater => j += 1,
            Ordering::Equal => return true,
        }
    }
    false
}

pub(crate) struct TileStore<B> {
    pub library: Library,
    tiles: BTreeMap<String, Resident<B>>,
    features: BTreeMap<String, Span>,
    boundaries: BTreeMap<String, Boundary>,
    count: usize,
}

impl<B> TileStore<B> {
    #[cfg(target_arch = "wasm32")]
    pub fn corners(&self) -> usize { self.count }

    pub fn load(scene: Scene, upload: impl FnMut(Vec<Vertex>) -> Result<B>) -> Result<Self> {
        let (library, tiles) = Library::build(scene)?;
        let mut store = Self::empty(library);
        let mut upload = upload;
        for tile in tiles {
            let pending = store.prepare(tile, Edit::Add, &mut upload)?;
            store.commit(pending)?;
        }
        Ok(store)
    }

    pub fn empty(library: Library) -> Self {
        Self {
            library, tiles: BTreeMap::new(), features: BTreeMap::new(),
            boundaries: BTreeMap::new(), count: 0,
        }
    }

    pub fn budget(&self, pending: &Pending<B>, extra: usize) -> Result<usize> {
        let mut total = self.count + pending.count + extra;
        for id in &pending.ids {
            match (pending.additions.contains(id), self.tiles.get(id)) {
                (true, None) => {}
                (true, Some(_)) => return Err("duplicate tile ID".into()),
                (false, Some(old)) => total -= old.count,
                (false, None) => return Err("unknown tile ID".into()),
            }
        }
        if total > self.library.vertex_limit { return Err(VERTEX_LIMIT.into()); }
        Ok(total)
    }

    fn ownership(&self, pending: &Pending<B>, features: &[(String, Range<u32>)]) -> Result<()> {
        let (Some((first, _)), Some((last, _))) = (features.first(), features.last()) else {
            return Ok(());
        };
        if self.features.range::<String, _>(first..=last)
            .all(|(_, span)| pending.ids.contains(&*span.tile)) {
            return Ok(());
        }
        for (key, _) in features {
            if self.features.get(key).is_some_and(|span| !pending.ids.contains(&*span.tile)) {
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
        let geometry = self.library.tile(&tile)?;
        self.stage_baked(pending, tile.id, geometry, |vertices, _, _| upload(vertices))
    }

    pub fn stage_baked<V>(&self, pending: &mut Pending<B>, id: String, geometry: TileGeometry<V>,
                          upload: impl FnOnce(Vec<V>, Vec<V>, Instances) -> Result<B>) -> Result<()> {
        if !pending.ids.contains(&id) || pending.tiles.iter().any(|t| t.id == id) {
            return Err("unexpected tile ID".into());
        }
        let count = geometry.count();
        let draw_count = geometry.draw_count();
        self.budget(pending, count)?;
        self.ownership(pending, &geometry.features)?;
        if pending.tiles.iter().any(|staged| share_id(&staged.features, &geometry.features)) {
            return Err("invalid feature ID".into());
        }
        let blocks = geometry.blocks;
        let mut bounds = blocks.iter().fold(Bounds::EMPTY, |a, b| Bounds {
            min: a.min.min(b.min), max: a.max.max(b.max),
        });
        bounds.include(geometry.wire_bounds);
        let buffer = upload(geometry.vertices, geometry.wires, geometry.instances)?;
        pending.tiles.push(Candidate {
            facade_batches: geometry.facade_batches,
            id, buffer, bounds, blocks, count, draw_count, features: geometry.features, lights: geometry.lights,
        });
        pending.count += count;
        Ok(())
    }

    pub fn commit(&mut self, pending: Pending<B>) -> Result<()> {
        if pending.tiles.len() != pending.ids.len() { return Err("incomplete tile edit".into()); }
        let total = self.budget(&pending, 0)?;
        for tile in &pending.tiles { self.ownership(&pending, &tile.features)?; }
        // All ownership checks must precede the first mutation. Retain the
        // index entries shared with the same owner, but release every key
        // that is moving to a different owner before inserting any of them.
        for tile in &pending.tiles { self.detach(&tile.id, &tile.features); }
        for tile in pending.tiles { self.insert(tile); }
        self.count = total;
        Ok(())
    }

    fn insert(&mut self, tile: Candidate<B>) {
        let Candidate { id, buffer, bounds, blocks, facade_batches, count, draw_count, features, lights } = tile;
        let owner: Arc<str> = id.as_str().into();
        let mut keys = Vec::with_capacity(features.len());
        // Most detail changes keep long runs of neighbouring feature IDs.
        // Walk those runs in order instead of searching the whole index for
        // every mesh. At a gap, seek again so interleaved owners stay cheap.
        let mut incoming = features.into_iter().peekable();
        while let Some((first, _)) = incoming.peek() {
            let before = keys.len();
            for (id, span) in self.features.range_mut::<String, _>(first..) {
                if incoming.peek().is_none_or(|(key, _)| id != key) { break; }
                let (key, range) = incoming.next().unwrap();
                debug_assert_eq!(span.tile, owner);
                span.range = range;
                if span.range.is_empty() { self.boundaries.remove(&key); }
                keys.push(key);
            }
            if keys.len() == before {
                let (key, range) = incoming.next().unwrap();
                self.features.insert(key.clone(), Span { tile: owner.clone(), range });
                keys.push(key);
            }
        }
        self.repair(&keys);
        self.tiles.insert(id, Resident { buffer, bounds, blocks, facade_batches, count, draw_count, keys, lights });
    }

    pub fn remove(&mut self, id: &str) -> Result<bool> {
        if id.is_empty() { return Err("invalid tile ID".into()); }
        Ok(self.detach(id, &[]))
    }

    fn detach(&mut self, id: &str, replacement: &[(String, Range<u32>)]) -> bool {
        let Some(mut old) = self.tiles.remove(id) else { return false; };
        self.count -= old.count;
        // Both sequences are sorted by canonical feature ID. The next
        // insert refreshes retained ranges and repairs their boundaries.
        if !replacement.is_empty() {
            let mut next = replacement.iter().peekable();
            old.keys.retain(|key| {
                while next.peek().is_some_and(|(k, _)| k < key) { next.next(); }
                next.peek().is_none_or(|(k, _)| k != key)
            });
        }
        for key in &old.keys {
            self.features.remove(key);
            self.boundaries.remove(key);
        }
        self.repair(&old.keys);
        true
    }

    fn repair(&mut self, keys: &[String]) {
        let mut next = 0;
        while let Some(first) = keys.get(next) {
            let mut previous = self.features.range::<String, _>(..first)
                .rev().map(|(_, s)| s).find(|s| !s.range.is_empty());
            let mut more = false;
            for (id, span) in self.features.range::<String, _>(first..) {
                while keys.get(next).is_some_and(|key| key < id) { next += 1; }
                let changed = keys.get(next) == Some(id);
                if changed { next += 1; }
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
                if !changed { more = true; break; }
                previous = Some(span);
            }
            if !more { break; }
        }
    }

    pub fn lights(&self) -> impl Iterator<Item = &Light> {
        self.tiles.values().flat_map(|t| &t.lights)
    }

    fn draws(&self) -> impl Iterator<Item = (&Resident<B>, Range<u32>)> {
        let mut boundaries = self.boundaries.values().peekable();
        std::iter::from_fn(move || {
            let first = boundaries.next()?;
            let tile = &self.tiles[&*first.tile];
            let end = boundaries.peek().map_or(tile.draw_count as u32, |next| next.previous_end);
            Some((tile, first.start..end))
        })
    }

    pub fn ranges(&self) -> impl Iterator<Item = (&B, Range<u32>)> {
        self.draws().map(|(tile, range)| (&tile.buffer, range))
    }

    /// The same vertices in the same order, without tiles and blocks outside a
    /// pass's own clip volume. A shadow pass must test its light, not the camera.
    pub fn visible<'a>(&'a self, clip: &'a Frustum,
                       casters: &'a Casters) -> impl Iterator<Item = (&'a B, Range<u32>)> + 'a {
        self.sorted(clip, casters, None).map(|(tile, range, _)| (tile, range))
    }

    /// The same, and whether a part reaches into the passage.
    pub fn sorted<'a>(&'a self, clip: &'a Frustum, casters: &'a Casters,
                      passage: Option<Passage>) -> impl Iterator<Item = (&'a B, Range<u32>, bool)> + 'a {
        self.draws().filter(move |(tile, _)| clip.meets(&tile.bounds) && casters.include(&tile.bounds))
            .flat_map(move |(tile, range)| {
                let passage = passage.filter(|p| p.meets(&tile.bounds));
                tile.parts(range, clip, casters, move |b| passage.is_some_and(|p| p.meets(b)))
                    .map(move |(part, near)| (&tile.buffer, part, near))
            })
    }

    /// A resident tile and the box around everything in it.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn resident(&mut self, id: &str) -> Option<(&mut B, &mut Bounds)> { self.tiles.get_mut(id).map(|t| (&mut t.buffer, &mut t.bounds)) }

    #[cfg(target_arch = "wasm32")]
    pub fn buffer(&self, id: &str) -> Option<&B> { self.tiles.get(id).map(|tile| &tile.buffer) }

    pub fn buffers(&self) -> impl Iterator<Item = &B> { self.tiles.values().map(|tile| &tile.buffer) }

    pub fn visible_tiles<'a>(&'a self, clip: &'a Frustum) -> impl Iterator<Item = &'a B> + 'a {
        self.tiles.values().filter(move |tile| clip.meets(&tile.bounds)).map(|tile| &tile.buffer)
    }

    /// The same tiles. The second value tells whether one reaches into the passage.
    pub fn sorted_tiles<'a>(&'a self, clip: &'a Frustum, passage: Option<Passage>) -> impl Iterator<Item = (&'a B, bool)> + 'a {
        self.tiles.values().filter(move |tile| clip.meets(&tile.bounds))
            .map(move |tile| (&tile.buffer, passage.is_some_and(|p| p.meets(&tile.bounds))))
    }

    pub fn heights(&self, clip: &Frustum) -> (f32, f32) {
        self.tiles.values().filter(|tile| clip.meets(&tile.bounds))
            .fold((f32::INFINITY, f32::NEG_INFINITY), |(low, high), tile| {
                (low.min(tile.bounds.min.z), high.max(tile.bounds.max.z))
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
        self.exchange_tiles(tiles, Vec::new())
    }

    /// Transfer features atomically from resident tiles to new or resident
    /// tiles. Exactly the IDs in `additions` must be absent at commit.
    pub fn exchange_tiles(&mut self, tiles: Vec<Tile>, additions: Vec<String>) -> Result<()> {
        let ids = tiles.iter().map(|t| t.id.clone()).collect();
        let mut pending = Pending::exchange(ids, additions)?;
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
    use crate::geometry::MAX_VERTICES;
    use crate::Mesh;

    #[test]
    fn paired_spans_keep_every_visible_block_in_order_with_its_cut() {
        // All combinations of skipped, regular and cutaway blocks. Neither
        // boundary needs to agree with the first or last visibility block.
        for mut mask in 0..3_usize.pow(7) {
            let mut input = Vec::new();
            for i in 0..7 {
                let state = mask % 3;
                mask /= 3;
                if state != 0 { input.push((i * 12 + 3..i * 12 + 15, state == 2)); }
            }
            let result: Vec<_> = pair_spans(input.iter().cloned()).into_iter().flatten().collect();
            if input.len() <= 2 { assert_eq!(input, result); }
            assert!(result.windows(2).all(|p| p[0].0.end <= p[1].0.start));
            assert_eq!(input.first().map(|p| p.0.start), result.first().map(|p| p.0.start));
            assert_eq!(input.last().map(|p| p.0.end), result.last().map(|p| p.0.end));
            for (r, cut) in input {
                assert!(result.iter().any(|(s, near)| s.start <= r.start && r.end <= s.end && (!cut || *near)));
            }
        }
        let pair = pair_spans([(0..6, false), (9..12, false), (12..30, true)].into_iter());
        assert_eq!(pair, [Some((0..6, false)), Some((9..30, true))]);
    }

    #[test]
    fn passage_includes_the_interiors_of_sloping_segments_and_their_feather() {
        let eye = Vec3::new(0., -40., 25.);
        let area = crate::Cutaway { center: [0., 0., 5.], radius: 1., path_radius: Some(2.5), path: Some(vec![[20., 0., 1.], [20., 8., 3.]]) };
        let passage = Passage::new(&area, eye);
        let point = |p| passage.meets(&Bounds { min: p, max: p });
        for i in 0..=20 {
            let t = i as f32 / 20.;
            let at = Vec3::from(area.center).lerp(Vec3::new(20., 0., 1.), t);
            assert!(point(eye.lerp(at + 2.94 * Vec3::X, 0.999)));
        }
        assert!(point(Vec3::new(20., 7., 4.)));
        assert!(!point(Vec3::new(20., 0., 0.9)));
        assert!(!point(Vec3::new(-8., 0., 8.)));
    }

    #[test]
    fn only_what_reaches_into_the_passage_can_be_cut() {
        let eye = Vec3::new(0., -40., 30.);
        let passage = Passage::new(&crate::Cutaway { center: [0., 0., 1.], radius: 3., path: None, path_radius: None }, eye);
        let at = |x: f32, y: f32, z: f32, half: f32| passage.meets(&Bounds { min: Vec3::new(x, y, z) - half, max: Vec3::new(x, y, z) + half });
        assert!(at(0., -20., 15., 1.) && at(5., -20., 15., 1.5), "beside the line, within its radius");
        assert!(!at(12., -20., 15., 1.) && !at(0., 20., 5., 1.) && !at(0., -60., 45., 1.));
        assert!(!at(0., 0., -4., 4.5), "the ground below the middle stays");
        assert!(at(0., 0., 0., 400.));
        assert!(!passage.meets(&Bounds::EMPTY));
        // Whatever the shader cuts lies in a box that meets the passage.
        for i in 0..2000 {
            let r = |k: u32| (i as f32 * 12.9898 + k as f32 * 78.233).sin() * 43758.547 % 1.;
            let p = Vec3::new(20. * r(0), -20. + 30. * r(1), 15. + 25. * r(2));
            let (axis, delta) = (eye - Vec3::Z, p - Vec3::Z);
            let t = delta.dot(axis) / axis.length_squared();
            let cut = t > 0. && t < 1. && p.z > 1. && (delta - axis * t).length() < 3. * 1.35;
            assert!(!cut || at(p.x, p.y, p.z, 0.01), "{p}");
        }
    }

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
            id: name.into(), material: "clay".into(), indices: vec![0, 1, 2], blend: None, creases: None,
            vertices: vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]],
        }).collect();
        Tile { id: id.into(), meshes, instances: vec![], light: None }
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
        store.visible(&Frustum::new(clip), &Casters::default()).map(|(buffer, _)| *buffer).collect()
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
    fn a_rejected_caster_has_no_shadow_on_a_visible_point() {
        let mut state = 11u32;
        let mut random = |low: f32, high: f32| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            low + (high - low) * (state >> 8) as f32 / 16_777_216.
        };
        let (mut rejected, mut kept, mut shadows) = (0, 0, 0);
        for _ in 0..400 {
            let eye = Vec3::new(random(-40., 40.), random(-40., 40.), random(20., 90.));
            let target = Vec3::new(random(-40., 40.), random(-40., 40.), 0.);
            let forward = (target - eye).normalize();
            let right = forward.cross(Vec3::Z).normalize();
            let up = right.cross(forward);
            let y = 0.4f32.tan();
            let corner = |a: f32, b: f32| eye + (forward + right * (a * y * 16. / 9.) + up * (b * y)) * 500.;
            let pyramid = [eye, corner(-1., -1.), corner(1., -1.), corner(1., 1.), corner(-1., 1.)];
            let sun = Vec3::new(random(-1., 1.), random(-1., 1.), random(0.2, 1.)).normalize();
            let light = Mat4::orthographic_rh(-100., 100., -100., 100., 0.1, 400.)
                * Mat4::look_to_rh(target + sun * 200., -sun, Vec3::Z);
            let casters = Casters::new(pyramid, -5., 30., &light, 1e-4);
            let camera = view(eye, target);
            for _ in 0..40 {
                let min = Vec3::new(random(-150., 150.), random(-150., 150.), random(-5., 10.));
                let max = min + Vec3::new(random(1., 30.), random(1., 30.), random(1., 20.));
                if casters.include(&Bounds { min, max }) { kept += 1; continue; }
                rejected += 1;
                for _ in 0..16 {
                    let t = Vec3::new(random(0., 1.), random(0., 1.), random(0., 1.));
                    let from = min + (max - min) * t;
                    let p = from - sun * ((from.z - random(-5., from.z)) / sun.z);
                    let c = camera * p.extend(1.);
                    shadows += 1;
                    assert!(!(c.x.abs() < c.w * 0.999 && c.y.abs() < c.w * 0.999 && c.w < 499.), "{p}");
                }
            }
        }
        assert!(rejected > 500 && kept > 500 && shadows > 500, "{rejected} {kept}");
        assert!(Casters::default().include(&Bounds { min: Vec3::ZERO, max: Vec3::ONE }));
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
            if Frustum::new(clip).meets(&Bounds { min, max }) { kept += 1; continue; }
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
        store.count = MAX_VERTICES - 3;
        let a = piece("a", &["first"]);
        let b = piece("b", &["second"]);
        let first = store.prepare(a.clone(), Edit::Add, |_| Ok(1)).unwrap();
        let second = store.prepare(b.clone(), Edit::Add, |_| Ok(2)).unwrap();
        store.commit(first).unwrap();
        assert_eq!(store.commit(second).unwrap_err(), "tile vertex budget exceeded");
        let over = store.prepare(b, Edit::Add, |_| panic!("over budget before upload"));
        assert_eq!(over.err().as_deref(), Some("tile vertex budget exceeded"));
        let larger = piece("a", &["first", "extra"]);
        let over = store.prepare(larger, Edit::Replace, |_| panic!("oversized replacement"));
        assert_eq!(over.err().as_deref(), Some("tile vertex budget exceeded"));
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
    fn new_and_resident_ids_can_exchange_features_without_intermediate_ownership() {
        let mut store = empty();
        let a = store.prepare(piece("a", &["x", "y"]), Edit::Add, |_| Ok(1)).unwrap();
        store.commit(a).unwrap();
        let start = || Pending::exchange(vec!["a".into(), "b".into()], vec!["b".into()]).unwrap();
        let mut split = start();
        store.stage(&mut split, piece("b", &["y"]), |_| Ok(2)).unwrap();
        store.stage(&mut split, piece("a", &["x"]), |_| Ok(3)).unwrap();
        assert_eq!(draws(&store), [(1, 0..6)]);
        store.commit(split).unwrap();
        assert_eq!(draws(&store), [(3, 0..3), (2, 0..3)]);
        assert_eq!(store.budget(&start(), 0).unwrap_err(), "duplicate tile ID");
        assert!(Pending::<()>::exchange(vec!["a".into()], vec!["b".into()]).is_err());
        assert!(Pending::<()>::exchange(vec!["a".into()], vec!["a".into(), "a".into()]).is_err());
        store.remove("a").unwrap();
        assert_eq!(store.budget(&start(), 0).unwrap_err(), "unknown tile ID");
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

        store.count = MAX_VERTICES;
        let mut swap = start();
        store.stage(&mut swap, piece("a", &["y", "z"]), |_| Ok(3)).unwrap();
        assert_eq!(store.stage(&mut swap, piece("b", &["x", "extra"]), |_| panic!("over budget"))
            .unwrap_err(), "tile vertex budget exceeded");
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
        assert_eq!(store.commit(late).unwrap_err(), "tile vertex budget exceeded");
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
        instance.at = [1e10; 3];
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
    fn a_retained_key_can_lose_and_regain_its_draw_boundary() {
        let mut store = residents(vec![piece("left", &["a", "c"]), piece("middle", &["b"])]);
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let mut item = scene.tiles[0].instances.pop().unwrap();
        item.id = "b".into();
        item.at = [1e10; 3];
        let mut empty = piece("middle", &[]);
        empty.instances.push(item);
        let edit = store.prepare(empty, Edit::Replace, |_| Ok(2)).unwrap();
        store.commit(edit).unwrap();
        assert_eq!(draws(&store), [(0, 0..6)]);
        let edit = store.prepare(piece("middle", &["b"]), Edit::Replace, |_| Ok(3)).unwrap();
        store.commit(edit).unwrap();
        assert_eq!(draws(&store), [(0, 0..3), (3, 0..3), (0, 3..6)]);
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
    fn repeated_group_edits_keep_the_draws_of_a_full_rebuild() {
        let scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let mut collapsed = scene.tiles[0].instances[0].clone();
        collapsed.at = [1e10; 3];
        let mut state = 11u32;
        let mut random = |count: u32| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 8) % count
        };
        let names = ["a", "b", "c", "d"];
        let mut store = residents(names.map(|id| piece(id, &[])).into());
        let mut owners = [names.len(); 24];
        for step in 0..300 {
            let first = random(4) as usize;
            let pair = [first, (first + 1 + random(3) as usize) % 4];
            let run = 1 + random(8) as usize;
            let mut choice = 0;
            for (i, owner) in owners.iter_mut().enumerate() {
                if i % run == 0 { choice = random(3) as usize; }
                if *owner == names.len() || pair.contains(owner) {
                    *owner = pair.get(choice).copied().unwrap_or(names.len());
                }
            }
            let ids = pair.map(|k| names[k].to_string()).into();
            let mut edit = Pending::new(ids, Edit::Replace).unwrap();
            for k in pair {
                let mut tile = piece(names[k], &[]);
                for i in (0..owners.len()).filter(|&i| owners[i] == k) {
                    let id = format!("{i:02}");
                    if i % 5 == 0 {
                        tile.instances.push(crate::Instance { id, ..collapsed.clone() });
                    } else {
                        tile.meshes.extend(piece("", &[&id]).meshes);
                    }
                }
                store.stage(&mut edit, tile, |_| Ok(4 * step + k as i32)).unwrap();
            }
            store.commit(edit).unwrap();
            let mut expected: Vec<(i32, Range<u32>)> = Vec::new();
            for span in store.features.values().filter(|s| !s.range.is_empty()) {
                let buffer = store.tiles[&*span.tile].buffer;
                match expected.last_mut() {
                    Some((last, range)) if *last == buffer => range.end = span.range.end,
                    _ => expected.push((buffer, span.range.clone())),
                }
            }
            assert_eq!(draws(&store), expected);
        }
    }

    #[test]
    fn only_a_successful_edit_swaps_the_selected_buffer() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let tile = Tile {
            id: "second".into(), meshes: vec![], instances: vec![scene.tiles[0].instances.pop().unwrap()], light: None,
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

    fn row(count: u32) -> [Tile; 2] {
        let mut mesh = Mesh { id: "row".into(), material: "felt".into(), vertices: vec![], indices: vec![], blend: None, creases: None };
        let mut parts = Tile { id: "parts".into(), meshes: vec![], instances: vec![], light: None };
        for i in 0..count {
            let x = i as f32;
            let points = [[x, 0., 0.], [x + 1., 0., 0.], [x, 1., 0.]];
            mesh.indices.extend([0, 1, 2].map(|k| mesh.vertices.len() as u32 + k));
            mesh.vertices.extend(points);
            parts.meshes.push(Mesh {
                id: format!("z{i:06}"), material: "felt".into(), vertices: points.to_vec(), indices: vec![0, 1, 2], blend: None, creases: None,
            });
        }
        [Tile { id: "mesh".into(), meshes: vec![mesh], instances: vec![], light: None }, parts]
    }

    #[test]
    fn blocks_cull_inside_a_tile_without_losing_or_reordering_a_visible_triangle() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.tiles = row(BLOCK + 100).into();
        let mut wedge = scene.tiles[1].meshes[100].clone();
        wedge.id.push('a');
        scene.tiles.push(Tile { id: "wedge".into(), meshes: vec![wedge], instances: vec![], light: None });
        let store = TileStore::load(scene, Ok).unwrap();
        assert!(store.ranges().any(|(_, r)| r.start % BLOCK != 0));
        let far = BLOCK as f32;
        for (from, to) in [(-10., 5.), (100., 700.), (520., 600.), (far - 3., far + 200.), (-1., 2. * far), (far + 200., far + 300.)] {
            let clip = Mat4::orthographic_rh(from, to, -2., 2., -2., 2.);
            let all: Vec<_> = store.ranges().map(|(b, r)| (b.as_ptr(), r)).collect();
            let kept: Vec<_> = store.visible(&Frustum::new(clip), &Casters::default()).map(|(b, r)| (b.as_ptr(), r)).collect();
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
            assert!(drawn <= needed + 6 * BLOCK / 3, "{drawn} for {needed}");
            assert_eq!(needed == 0, kept.is_empty());
            assert!(kept.iter().all(|(b, r)| all.iter().any(|(a, whole)| a == b && whole.start <= r.start && r.end <= whole.end)));
        }
    }
}
