use super::super::{capture::Shot, View};
use crate::{CloudKind, Medium};
use glam::{Mat4, Vec3};
use wgpu::Extent3d;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct Flight {
    previous_vp: [f32; 16],
    previous_eye: [f32; 4],
    drift: [f32; 4],
    wind: [f32; 4],
    phase: [u32; 4],
    size: [u32; 4],
}

#[derive(Default, Debug, PartialEq, Eq)]
pub(super) enum Update {
    #[default]
    None,
    All,
    Alternate,
}

#[derive(Clone, PartialEq)]
struct Sample {
    vp: [f32; 16],
    eye: [f32; 4],
    clip: [f32; 2],
    sun: [f32; 4],
    light: [f32; 4],
    medium: Medium,
}

impl Sample {
    fn offset(&self) -> [f64; 2] {
        self.medium.layers.first().map_or([0.; 2], |l| l.offset_en)
    }

    fn direction(&self) -> Vec3 {
        Mat4::from_cols_array(&self.vp).transpose().w_axis.truncate()
    }

    /// Movement is continuous across the wrap of the GPU field, because the
    /// offsets here still use the host's unwrapped double precision metres.
    fn delta(&self, before: &Self) -> [f32; 2] {
        std::array::from_fn(|i| (self.offset()[i] - before.offset()[i]) as f32)
    }

    fn motion(&self, before: &Self) -> f32 {
        let translation = Vec3::from_slice(&self.eye).distance(Vec3::from_slice(&before.eye));
        let rotation = self.direction().distance(before.direction());
        let wind = self.delta(before);
        (translation / 12. + rotation / 0.04 + wind[0].hypot(wind[1]) / 15.).min(1.)
    }

    fn discontinuity(&self, before: &Self) -> bool {
        let (a, b) = (&self.medium, &before.medium);
        a.reset
            || a.seed != b.seed
            || a.quality != b.quality
            || a.sample_index < b.sample_index
            || !(0.0..=0.25).contains(&(a.time_s - b.time_s))
            || a.layers.len() != b.layers.len()
            || a.air != b.air
            || a.mist != b.mist
            || a.direct != b.direct
            || a.diffuse != b.diffuse
            || self.clip != before.clip
            || self.eye[3] != before.eye[3]
            || self.direction().dot(before.direction()) < 0.94
            || Vec3::from_slice(&self.eye).distance(Vec3::from_slice(&before.eye)) > 80.
            || Vec3::from_slice(&self.sun).distance(Vec3::from_slice(&before.sun)) > 0.02
            || Vec3::from_slice(&self.light).distance(Vec3::from_slice(&before.light)) > 0.05
            || a.layers.iter().zip(&b.layers).any(|(x, y)| {
                let mut old = y.clone();
                old.offset_en = x.offset_en;
                *x != old || (x.offset_en[0] - y.offset_en[0]).hypot(x.offset_en[1] - y.offset_en[1]) > 128.
            })
    }
}

/// A history is private to one live size and sample count. A photograph
/// never writes to the ping-pong buffers.
#[derive(Default)]
pub(super) struct History {
    last: Option<Sample>,
    pub read: usize,
    full_trace: bool,
    parity: u32,
}

impl History {
    pub fn plan(&mut self, size: Extent3d, v: &View, m: &Medium, shot: Option<&Shot>) -> (Flight, Update) {
        let march =
            shot.is_none() && m.layers.first().is_some_and(|l| l.kind == CloudKind::Cumulus && l.cover * l.tau > 0.);
        let current = Sample {
            vp: v.vp,
            eye: v.eye,
            clip: [v.lens[0], v.lens[1]],
            sun: v.sun,
            light: v.direct,
            medium: m.clone(),
        };
        let old = self.last.as_ref().unwrap_or(&current);
        let change = if !march || self.last.as_ref() == Some(&current) {
            Update::None
        } else if self.last.is_none() || current.discontinuity(old) {
            Update::All
        } else {
            Update::Alternate
        };
        if change != Update::None {
            self.read ^= 1;
            self.full_trace = change == Update::All;
            // Rendering can skip simulation ticks. Toggle on distinct draws
            // so a fixed even stride still covers both sets of pixels.
            self.parity = if self.full_trace { m.sample_index & 1 } else { self.parity ^ 1 };
        }
        let [dx, dy] = current.delta(old);
        // Both periodic mist octaves tile after 245760 m. Keep the host
        // integral in double precision until it is in range for the shader.
        let wind = m.mist_offset_en.map(|d| ((d + 122880.).rem_euclid(245760.) - 122880.) as f32);
        let index = shot.map_or(m.sample_index, |s| s.index);
        let flight = Flight {
            previous_vp: old.vp,
            previous_eye: old.eye,
            drift: [dx, dy, shot.map_or(0., |s| s.jitter), current.motion(old)],
            wind: [wind[0], wind[1], f32::from(u8::from(v.shelter[2] == 0.)), 0.],
            phase: [self.parity, u32::from(self.full_trace), shot.map_or(0, |s| s.samples), index],
            size: [size.width, size.height, size.width.div_ceil(2), size.height.div_ceil(2)],
        };
        self.last = march.then_some(current);
        (flight, change)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytemuck::Zeroable;

    #[test]
    fn history_only_advances_for_a_distinct_continuous_sample() {
        let mut v = View { vp: Mat4::perspective_rh(1.0, 1.8, 0.2, 4000.).to_cols_array(), ..View::zeroed() };
        let mut m: Medium = serde_json::from_str(r#"{"quality":"volume","layers":[{"kind":"cumulus","cover":0.4,"tau":5,"baseZ":200,"topZ":600,"offsetEN":[143999.5,0]}]}"#).unwrap();
        let size = Extent3d { width: 127, height: 65, depth_or_array_layers: 1 };
        let mut h = History::default();
        let (f, update) = h.plan(size, &v, &m, None);
        assert_eq!(f.size, [127, 65, 64, 33]);
        assert_eq!(update, Update::All);
        let i = h.read;
        let (held, update) = h.plan(size, &v, &m, None);
        assert_eq!(update, Update::None);
        assert_eq!(held.phase, f.phase, "the paused resolve must use the same filter");
        assert_eq!(h.read, i);
        m.sample_index += 1;
        m.time_s = 0.015;
        m.layers[0].offset_en[0] += 1.25;
        let (f, update) = h.plan(size, &v, &m, None);
        assert_eq!(update, Update::Alternate);
        assert_eq!(f.drift[0], 1.25);
        assert_ne!(h.read, i);
        let mut parity = f.phase[0];
        for stride in [2, 2, 6, 2] {
            m.sample_index += stride;
            m.time_s += 0.03;
            let (next, change) = h.plan(size, &v, &m, None);
            assert_eq!(change, Update::Alternate);
            assert_ne!(parity, next.phase[0]);
            assert_eq!(next.phase[3], m.sample_index);
            let held = h.plan(size, &v, &m, None);
            assert_eq!(held.1, Update::None);
            assert_eq!(next.phase, held.0.phase);
            parity = next.phase[0];
        }
        m.time_s = 3600.;
        m.mist_offset_en = [245760.25, -12.];
        assert_eq!(h.plan(size, &v, &m, None).0.wind[..2], [0.25, -12.]);
        m.wind_en = [12., -0.5];
        assert_eq!(h.plan(size, &v, &m, None).0.wind[..2], [0.25, -12.]);
        v.eye[1] += 125.;
        assert_eq!(h.plan(size, &v, &m, None).1, Update::All);
        m.time_s += 0.251;
        assert_eq!(h.plan(size, &v, &m, None).1, Update::All);
        m.time_s = 0.;
        assert_eq!(h.plan(size, &v, &m, None).1, Update::All);
        m.seed += 1;
        assert_eq!(h.plan(size, &v, &m, None).1, Update::All);
        m.layers[0].cover = 0.;
        assert_eq!(h.plan(size, &v, &m, None).1, Update::None);
        m.layers[0].cover = 1.;
        assert_eq!(h.plan(size, &v, &m, None).1, Update::All);
    }
}
