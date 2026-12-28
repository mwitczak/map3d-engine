use std::{collections::VecDeque, sync::{Arc, Mutex}};
use wgpu::*;

#[derive(Clone, Copy)]
pub(super) enum Part {
    AtmosphereLut, CloudShadow, SkyEnvironment, RootMap, Shadow, Probes, Mirror, Scene, Light,
    WeatherDepth, FogGrid, Clouds, CloudHistory, WeatherResolve, WeatherOverlay, Volumetrics,
    SunVeil, Bloom, Contact, Focus, Exposure, Photo,
}

pub(crate) const PARTS: usize = Part::Photo as usize + 1;
const BYTES: u64 = 2 * 8 * PARTS as u64;
const SLOTS: usize = 6;
const KEPT: usize = 600;

pub(crate) type Measured = (u64, [f64; PARTS], f64);

#[derive(Default)]
struct State {
    busy: [bool; SLOTS],
    latest: Option<[f64; PARTS]>,
    results: VecDeque<Measured>,
}

impl State {
    fn arrive(&mut self, slot: usize, result: Option<Measured>) {
        self.busy[slot] = false;
        let Some(result) = result else { return };
        self.latest = Some(result.1);
        if self.results.len() == KEPT { self.results.pop_front(); }
        self.results.push_back(result);
    }
}

pub(super) struct Timer {
    set: QuerySet,
    resolved: Buffer,
    readable: [Buffer; SLOTS],
    period: f64,
    state: Arc<Mutex<State>>,
}

impl Timer {
    pub fn new(device: &Device, queue: &Queue) -> Option<Self> {
        if !device.features().contains(Features::TIMESTAMP_QUERY) { return None; }
        let buffer = |label, usage| device.create_buffer(&BufferDescriptor {
            label: Some(label), size: BYTES, usage, mapped_at_creation: false,
        });
        Some(Self {
            set: device.create_query_set(&QuerySetDescriptor {
                label: Some("timings"), ty: QueryType::Timestamp, count: 2 * PARTS as u32,
            }),
            resolved: buffer("timings", BufferUsages::QUERY_RESOLVE | BufferUsages::COPY_SRC),
            readable: std::array::from_fn(|_| buffer("timings read", BufferUsages::COPY_DST | BufferUsages::MAP_READ)),
            period: f64::from(queue.get_timestamp_period()),
            state: Arc::default(),
        })
    }

    pub fn latest(&self) -> Option<[f64; PARTS]> { self.state.lock().ok()?.latest }

    #[cfg(any(target_arch = "wasm32", test))]
    pub fn buffer_bytes(&self) -> u64 {
        self.resolved.size() + self.readable.iter().map(Buffer::size).sum::<u64>()
    }

    #[cfg(target_arch = "wasm32")]
    pub fn pending(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.busy.contains(&true))
    }

    pub fn take(&self) -> Vec<Measured> { self.state.lock().map(|mut s| s.results.drain(..).collect()).unwrap_or_default() }

    pub fn start(&self) -> Option<usize> { self.state.lock().ok()?.busy.iter().position(|busy| !busy) }

    /// WebGPU requires at least one query index when timestamp writes are present.
    pub fn pass(&self, part: Part, first: bool, last: bool) -> Option<RenderPassTimestampWrites<'_>> {
        let [start, end] = indices(part, first, last);
        start.or(end).map(|_| RenderPassTimestampWrites {
            query_set: &self.set, beginning_of_pass_write_index: start, end_of_pass_write_index: end,
        })
    }

    pub fn compute(&self, part: Part, first: bool, last: bool) -> Option<ComputePassTimestampWrites<'_>> {
        self.pass(part, first, last).map(|RenderPassTimestampWrites { query_set, beginning_of_pass_write_index, end_of_pass_write_index }|
            ComputePassTimestampWrites { query_set, beginning_of_pass_write_index, end_of_pass_write_index })
    }

    pub fn resolve(&self, encoder: &mut CommandEncoder, slot: usize, drawn: [bool; PARTS]) {
        for part in (0..PARTS as u32).filter(|&i| drawn[i as usize]) {
            // WebGPU query resolve offsets must be multiples of 256 bytes.
            encoder.resolve_query_set(&self.set, 2 * part..2 * part + 2, &self.resolved, 0);
            encoder.copy_buffer_to_buffer(&self.resolved, 0, &self.readable[slot], u64::from(part) * 16, 16);
        }
    }

    pub fn read(&self, slot: usize, frame: u64, drawn: [bool; PARTS]) {
        let Ok(mut state) = self.state.lock() else { return };
        state.busy[slot] = true;
        drop(state);
        let (state, buffer, period) = (self.state.clone(), self.readable[slot].clone(), self.period);
        self.readable[slot].slice(..).map_async(MapMode::Read, move |result| {
            // wgpu 24 records the range when mapping starts. WebGPU permits unmap after rejection.
            // Native unmap reports an error on an idle buffer.
            #[cfg(not(target_arch = "wasm32"))]
            if result.is_err() { return; }
            let times = result.is_ok().then(|| {
                let bytes = buffer.slice(..).get_mapped_range();
                let stamps = bytemuck::cast_slice(&bytes);
                (frame, elapsed(stamps, drawn, period), span(stamps, drawn, period))
            });
            buffer.unmap();
            if let Ok(mut state) = state.lock() { state.arrive(slot, times); }
        });
    }
}

fn span(stamps: &[u64], drawn: [bool; PARTS], period: f64) -> f64 {
    let (mut first, mut last) = (u64::MAX, 0u64);
    for (i, active) in drawn.into_iter().enumerate() {
        if active {
            first = first.min(stamps[2 * i]);
            last = last.max(stamps[2 * i + 1]);
        }
    }
    last.saturating_sub(first) as f64 * period * 1e-6
}

fn indices(part: Part, first: bool, last: bool) -> [Option<u32>; 2] {
    let at = 2 * part as u32;
    [first.then_some(at), last.then_some(at + 1)]
}

fn elapsed(stamps: &[u64], drawn: [bool; PARTS], period: f64) -> [f64; PARTS] {
    std::array::from_fn(|i| if drawn[i] {
        stamps[2 * i + 1].saturating_sub(stamps[2 * i]) as f64 * period * 1e-6
    } else { 0. })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_that_were_not_drawn_or_ran_backwards_take_no_time() {
        let mut stamps = [0; 2 * PARTS];
        stamps[..6].copy_from_slice(&[1_000_000, 3_500_000, 7, 9_000_000, 50, 20]);
        let mut drawn = [false; PARTS];
        (drawn[0], drawn[2]) = (true, true);
        let mut expected = [0.; PARTS];
        expected[0] = 5.;
        assert_eq!(elapsed(&stamps, drawn, 2.), expected);
        stamps[4..6].copy_from_slice(&[4_000_000, 6_000_000]);
        assert_eq!(span(&stamps, drawn, 2.), 10.);
        assert_eq!(span(&stamps, [false; PARTS], 2.), 0.);
    }

    #[test]
    fn a_part_of_several_passes_is_stamped_once_at_each_end() {
        let stamps: Vec<_> = (0..3).map(|i| indices(Part::Light, i == 0, i == 2)).collect();
        assert_eq!(stamps, [[Some(16), None], [None, None], [None, Some(17)]]);
        let names = [Part::RootMap, Part::Probes, Part::Clouds, Part::Volumetrics, Part::SunVeil, Part::Bloom];
        assert_eq!(names.map(|p| p as usize), [3, 5, 11, 15, 16, 17], "the order of the names in the SDK");
        assert_eq!(indices(Part::Photo, true, true), [Some(2 * PARTS as u32 - 2), Some(2 * PARTS as u32 - 1)]);
    }

    #[test]
    fn every_result_keeps_its_frame_and_a_failed_one_frees_its_buffer() {
        let mut state = State { busy: [true; SLOTS], ..Default::default() };
        state.arrive(2, Some((7, [1.; PARTS], 2.)));
        state.arrive(0, None);
        assert_eq!((state.busy[0], state.busy[1], state.busy[2], state.latest), (false, true, false, Some([1.; PARTS])));
        for frame in 8..8 + KEPT as u64 { state.arrive(1, Some((frame, [2.; PARTS], 3.))); }
        assert_eq!((state.results.len(), state.results[0].0, state.latest), (KEPT, 8, Some([2.; PARTS])), "the oldest results make room");
    }
}
