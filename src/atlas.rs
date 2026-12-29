use crate::{GeometryDiagnostic, GeometryProblem as Problem, GeometrySeverity, Result};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub(crate) const SIDE: usize = 256;
pub(crate) const RAW_BYTES: usize = SIDE * SIDE * 4;
pub(crate) const LEVELS: u32 = SIDE.ilog2() + 1;
pub const ATLAS_PAGE_BYTES: u64 = ((RAW_BYTES * 4 - 4) / 3) as u64;
pub const MAX_ATLAS_PAGES: usize = 32;
pub const DEFAULT_ATLAS_BUDGET_BYTES: u32 = 4 * 1024 * 1024;

/// Borrowed, tightly packed level-zero RGBA8 bytes keyed by lowercase SHA-256.
#[derive(Clone, Copy)]
pub struct Atlas<'a> {
    pub pages: &'a [(&'a str, &'a [u8])],
    /// Maximum bytes for all distinct winning pages, including mipmaps.
    pub budget_bytes: u32,
}

impl<'a> Atlas<'a> {
    pub fn new(pages: &'a [(&'a str, &'a [u8])]) -> Self {
        Self { pages, budget_bytes: DEFAULT_ATLAS_BUDGET_BYTES }
    }

    #[cfg(any(test, not(target_arch = "wasm32")))]
    pub(crate) fn get(&self, digest: &str) -> Option<&'a [u8]> {
        self.pages.iter().find(|(key, _)| *key == digest).map(|p| p.1)
    }
}

pub(crate) type Coordinates = BTreeMap<usize, Vec<[f32; 2]>>;

#[derive(Debug)]
pub(crate) enum LoadError {
    Invalid(String),
    Limit(Box<GeometryDiagnostic>),
}

impl From<String> for LoadError {
    fn from(message: String) -> Self { Self::Invalid(message) }
}

impl From<LoadError> for String {
    fn from(error: LoadError) -> Self {
        match error { LoadError::Invalid(message) => message, LoadError::Limit(issue) => issue.message }
    }
}

pub(crate) struct Prepared<T> {
    pub library: crate::geometry::Library,
    pub tiles: Vec<crate::Tile>,
    pub pages: Vec<T>,
}

pub(crate) fn prepare<T: AsRef<[u8]>>(scene: crate::Scene, budget: Option<u32>,
    fetch: impl FnMut(&str) -> Result<Option<T>>) -> std::result::Result<Prepared<T>, LoadError> {
    let (mut library, tiles) = crate::geometry::Library::registry(scene)?;
    if let Some(budget) = budget {
        if let Some(issue) = library.atlas().check(budget) { return Err(LoadError::Limit(Box::new(issue))); }
    } else {
        library.disable_atlas();
    }
    library.check_materials()?;
    let pages = library.atlas().verify(fetch)?;
    Ok(Prepared { library, tiles, pages })
}

pub(crate) fn valid_digest(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) struct Page {
    pack_id: String,
    sha256: String,
    pub slot: usize,
}

impl Page {
    pub fn new(pack: &str, sha256: String) -> Self {
        Self { pack_id: pack.into(), sha256, slot: 0 }
    }

    pub fn report(&self, material: &str, problem: Problem, why: &str) -> GeometryDiagnostic {
        GeometryDiagnostic {
            problem, severity: GeometrySeverity::Error, pack_id: Some(self.pack_id.clone()),
            material: Some(material.into()), sha256: Some(self.sha256.clone()), model_id: None,
            tile_id: None, instance_ids: Vec::new(), mesh_id: None, count: 1,
            message: format!("{}/{material} {why}", self.pack_id),
        }
    }
}

#[derive(Default)]
pub(crate) struct Layout {
    pub entries: BTreeMap<String, Page>,
    layers: Vec<String>,
}

fn bytes(n: u64) -> String {
    let mut digits = n.to_string();
    for i in (1..digits.len()).rev().skip(2).step_by(3) { digits.insert(i, ','); }
    digits
}

impl Layout {
    pub fn resolve(&mut self, material: &str, page: Option<Page>) {
        if let Some(page) = page {
            self.entries.insert(material.into(), page);
        } else {
            self.entries.remove(material);
        }
    }

    pub fn assign_slots(&mut self) {
        self.layers.clear();
        let mut pages: Vec<_> = self.entries.iter_mut().collect();
        pages.sort_by(|a, b| a.1.sha256.cmp(&b.1.sha256));
        let mut previous = None;
        for (material, page) in pages {
            if previous != Some(&page.sha256) {
                self.layers.push(material.clone());
                previous = Some(&page.sha256);
            }
            page.slot = self.layers.len() - 1;
        }
    }

    pub fn count(&self) -> usize { self.layers.len() }

    pub fn bytes(&self) -> u64 { self.count() as u64 * ATLAS_PAGE_BYTES }

    pub fn check(&self, budget: u32) -> Option<GeometryDiagnostic> {
        let total_bytes = u64::from(budget);
        let capacity = (total_bytes / ATLAS_PAGE_BYTES) as usize;
        let material = self.layers.get(capacity.min(MAX_ATLAS_PAGES))?;
        let page = &self.entries[material];
        if capacity >= MAX_ATLAS_PAGES {
            let pages = self.count();
            return Some(page.report(material, Problem::AtlasPageLimit { pages, limit: MAX_ATLAS_PAGES },
                &format!("exceeds the limit of {MAX_ATLAS_PAGES} atlas pages ({pages} requested)")));
        }
        let used_bytes = capacity as u64 * ATLAS_PAGE_BYTES;
        let needed_bytes = ATLAS_PAGE_BYTES;
        Some(page.report(material, Problem::AtlasBudget { used_bytes, needed_bytes, total_bytes },
            &format!("needs {} B more with {} of {} B used.", bytes(needed_bytes), bytes(used_bytes), bytes(total_bytes))))
    }

    pub fn verify<T: AsRef<[u8]>>(&self, mut fetch: impl FnMut(&str) -> Result<Option<T>>) -> Result<Vec<T>> {
        self.layers.iter().map(|id| {
            let page = &self.entries[id];
            let label = || format!("atlasV1 {}/{id} ({})", page.pack_id, page.sha256);
            let data = fetch(&page.sha256).map_err(|why| format!("{}: {why}", label()))?
                .ok_or_else(|| format!("missing bytes for {}", label()))?;
            let bytes = data.as_ref();
            if bytes.len() != RAW_BYTES {
                return Err(format!("{} needs {RAW_BYTES} bytes, got {}", label(), bytes.len()));
            }
            if format!("{:x}", Sha256::digest(bytes)) != page.sha256 {
                return Err(format!("incorrect hash for {}", label()));
            }
            Ok(data)
        }).collect()
    }
}

pub(crate) fn invalid_uv(uv: &[[f32; 2]], vertices: usize) -> Option<(Problem, String)> {
    let pairs = uv.len();
    let vertex = if pairs == vertices {
        Some(uv.iter().position(|pair| !pair.iter().all(|c| (0.0..=1.0).contains(c)))?)
    } else { None };
    let message = match vertex {
        Some(i) => format!("expected a finite uv pair in [0, 1] at vertex {i}"),
        None => format!("expected one uv pair per vertex, got {pairs} for {vertices} vertices"),
    };
    Some((Problem::InvalidUv { vertices, pairs, vertex }, message))
}

mod transfer;
#[cfg(test)]
mod tests;

fn encode(sum: u64, weight: u64) -> u8 {
    let (mut lo, mut hi) = (0usize, 255usize);
    while lo < hi {
        let middle = (lo + hi) / 2;
        let threshold = u64::from(transfer::SRGB_HALF_STEPS_TO_LINEAR[2 * middle + 1]) * weight;
        if sum > threshold || (sum == threshold && middle % 2 == 1) {
            lo = middle + 1;
        } else {
            hi = middle;
        }
    }
    lo as u8
}

fn write_pixel(out: &mut Vec<u8>, [r, g, b, a]: [u64; 4], count: u64) {
    let floor = a / count;
    let twice = 2 * (a % count);
    let alpha = floor + u64::from(twice > count || (twice == count && floor % 2 == 1));
    if alpha == 0 { out.extend([0; 4]); return; }
    out.extend([r, g, b].map(|sum| encode(sum, 255 * count)));
    out.push(alpha as u8);
}

pub(crate) fn mips(raw: &[u8]) -> Vec<u8> {
    debug_assert_eq!(raw.len(), RAW_BYTES);
    let mut out = Vec::with_capacity(ATLAS_PAGE_BYTES as usize);
    let mut side = SIDE / 2;
    let mut sums = vec![[0u64; 4]; side * side];
    for (i, pixel) in raw.chunks_exact(4).enumerate() {
        let a = u64::from(pixel[3]);
        let channel = |k: usize| u64::from(transfer::SRGB_HALF_STEPS_TO_LINEAR[2 * usize::from(pixel[k])]) * a;
        let sample = [channel(0), channel(1), channel(2), a];
        match a {
            0 => out.extend([0; 4]),
            255 => out.extend_from_slice(pixel),
            _ => write_pixel(&mut out, sample, 1),
        }
        let dest = &mut sums[(i / SIDE / 2) * side + (i % SIDE) / 2];
        for (value, add) in dest.iter_mut().zip(sample) { *value += add; }
    }
    while side > 0 {
        let count = (SIDE / side).pow(2) as u64;
        for &sum in &sums[..side * side] { write_pixel(&mut out, sum, count); }
        for y in 0..side / 2 {
            for x in 0..side / 2 {
                let i = 2 * (y * side + x);
                let sum = std::array::from_fn(|c| sums[i][c] + sums[i + 1][c] + sums[i + side][c] + sums[i + side + 1][c]);
                sums[y * (side / 2) + x] = sum;
            }
        }
        side /= 2;
    }
    out
}
