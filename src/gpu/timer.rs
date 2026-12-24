use std::sync::{Arc, Mutex};
use wgpu::*;

/// The timed parts of a frame, in drawing order.
#[derive(Clone, Copy)]
pub(super) enum Part { Shadow, Probes, Mirror, Scene, Light, Clouds, Volumetrics, Bloom, Contact, Focus, Exposure, Photo }

pub(crate) const PARTS: usize = 12;
const BYTES: u64 = 2 * 8 * PARTS as u64;

#[derive(Default)]
struct State {
    /// The read buffer belongs to an earlier frame until its result arrives.
    busy: bool,
    latest: Option<[f64; PARTS]>,
}

/// Measures GPU time per part. It skips frames while a result is on its way.
pub(super) struct Timer {
    set: QuerySet,
    resolved: Buffer,
    readable: Buffer,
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
            readable: buffer("timings read", BufferUsages::COPY_DST | BufferUsages::MAP_READ),
            period: f64::from(queue.get_timestamp_period()),
            state: Arc::default(),
        })
    }

    pub fn latest(&self) -> Option<[f64; PARTS]> { self.state.lock().ok()?.latest }

    /// Reserve this frame, unless the result of an earlier one is still on its way.
    pub fn start(&self) -> bool { self.state.lock().is_ok_and(|s| !s.busy) }

    /// Timestamps for a pass. A part of several passes starts with its first and ends with its last.
    /// Those in between get nothing, because WebGPU rejects a pass that asks for timestamps and writes none.
    pub fn pass(&self, part: Part, first: bool, last: bool) -> Option<RenderPassTimestampWrites<'_>> {
        let [start, end] = indices(part, first, last);
        start.or(end).map(|_| RenderPassTimestampWrites {
            query_set: &self.set, beginning_of_pass_write_index: start, end_of_pass_write_index: end,
        })
    }

    /// The same for a compute pass.
    pub fn compute(&self, part: Part, first: bool, last: bool) -> Option<ComputePassTimestampWrites<'_>> {
        self.pass(part, first, last).map(|RenderPassTimestampWrites { query_set, beginning_of_pass_write_index, end_of_pass_write_index }|
            ComputePassTimestampWrites { query_set, beginning_of_pass_write_index, end_of_pass_write_index })
    }

    pub fn resolve(&self, encoder: &mut CommandEncoder, drawn: [bool; PARTS]) {
        for part in (0..PARTS as u32).filter(|&i| drawn[i as usize]) {
            // Resolved data starts at multiples of 256 bytes, so each part is moved into place.
            encoder.resolve_query_set(&self.set, 2 * part..2 * part + 2, &self.resolved, 0);
            encoder.copy_buffer_to_buffer(&self.resolved, 0, &self.readable, u64::from(part) * 16, 16);
        }
    }

    pub fn read(&self, drawn: [bool; PARTS]) {
        let Ok(mut state) = self.state.lock() else { return };
        state.busy = true;
        drop(state);
        let (state, buffer, period) = (self.state.clone(), self.readable.clone(), self.period);
        self.readable.slice(..).map_async(MapMode::Read, move |result| {
            let times = result.is_ok().then(|| {
                let times = elapsed(bytemuck::cast_slice(&buffer.slice(..).get_mapped_range()), drawn, period);
                buffer.unmap();
                times
            });
            if let Ok(mut state) = state.lock() {
                state.busy = false;
                state.latest = times.or(state.latest);
            }
        });
    }
}

fn indices(part: Part, first: bool, last: bool) -> [Option<u32>; 2] {
    let at = 2 * part as u32;
    [first.then_some(at), last.then_some(at + 1)]
}

/// Milliseconds per part. A part that was not drawn took no time.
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
    }

    #[test]
    fn a_part_of_several_passes_is_stamped_once_at_each_end() {
        let stamps: Vec<_> = (0..3).map(|i| indices(Part::Light, i == 0, i == 2)).collect();
        assert_eq!(stamps, [[Some(8), None], [None, None], [None, Some(9)]]);
        assert_eq!([Part::Probes, Part::Clouds, Part::Volumetrics, Part::Bloom].map(|p| p as usize), [1, 5, 6, 7], "the order of the names in the SDK");
        assert_eq!(indices(Part::Photo, true, true), [Some(2 * PARTS as u32 - 2), Some(2 * PARTS as u32 - 1)]);
    }
}
