use super::{Medium, View};
use crate::CloudKind;
use glam::{Mat4, Vec2, Vec3};

type Row = [f32; 4];
type Drift = [[f64; 2]; 3];

#[repr(C)]
#[derive(Default, Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct OpticalState {
    eye: Row,
    sun: Row,
    source: Row,
    flags: Row,
    wind: Row,
    terrain: Row,
    mist: [Row; 2],
    scatter: [Row; 2],
    layers: [Row; 3],
    offsets: [Row; 3],
    kinds: Row,
    molecular: Row,
    aerosol: Row,
    absorber: Row,
    planet: Row,
    rays: [Row; 3],
    mean: Row,
    maps: [Row; 4],
    motion: [Row; 4],
    high: [Row; 4],
    blend: Row,
    field_seed: [u32; 4],
}

fn ray_basis(vp: [f32; 16]) -> [Row; 3] {
    let rows = Mat4::from_cols_array(&vp).transpose();
    let forward = rows.w_axis.truncate();
    let axis = |v: Vec3| {
        let shift = v.dot(forward);
        let plane = v - shift * forward;
        (plane / plane.length_squared().max(1e-12), shift)
    };
    let (x, sx) = axis(rows.x_axis.truncate());
    let (y, sy) = axis(rows.y_axis.truncate());
    [forward - sx * x - sy * y, x, y].map(|v| v.extend(0.).to_array())
}

impl OpticalState {
    fn new(quality: u32, view: &View, m: &Medium, terrain: Row, source: [f32; 3]) -> Self {
        let air = &m.air;
        let rgb = |v: [f32; 3], w| Vec3::from(v).extend(w).to_array();
        // Interpolate between adjacent integer orientations of the
        // periodic cirrus field. Exactly one component varies on an edge.
        let velocity = Vec2::from(m.wind_en);
        let speed = velocity.abs().max_element();
        let axis = if speed > 0. { velocity / speed * 2. } else { Vec2::X * 2. };
        let mut state = Self {
            eye: view.eye,
            sun: view.sun,
            source: (Vec3::from(source) * air.solar_scale).extend(0.).to_array(),
            flags: [quality as f32, 0., axis.x, axis.y],
            wind: [m.wind_en[0], m.wind_en[1], m.diffuse, m.direct],
            terrain,
            mist: [[0., 1., 0., 0.]; 2],
            layers: [[0., 1., 0., 0.]; 3],
            mean: [1.; 4],
            molecular: rgb(air.molecular_per_m, air.molecular_scale_m),
            aerosol: rgb(air.aerosol_per_m, air.aerosol_scale_m),
            absorber: rgb(air.absorber_per_m, air.ground_albedo),
            planet: [air.planet_radius_m, air.origin_altitude_m, air.aerosol_albedo, 0.5 / view.eye[3].max(1.)],
            rays: ray_basis(view.vp),
            blend: [1., 1., 0., 1.],
            field_seed: [
                m.seed,
                0,
                u32::from(m.extended_range && quality >= 2),
                u32::from(m.cloud_detail && quality == 1),
            ],
            ..Default::default()
        };
        state.kinds[3] = view.direct[3];
        for (i, l) in m.layers.iter().enumerate() {
            state.layers[i] = [l.base_z, l.top_z, l.cover, l.tau];
            // All isotropic fields repeat after 288 km (32 km, 3.2 km, 180 m).
            let [x, y] = l.offset_en.map(|v| ((v + 144000.).rem_euclid(288000.) - 144000.) as f32);
            state.offsets[i] = [x, y, l.erosion, l.g];
            state.kinds[i] = match l.kind {
                CloudKind::Cumulus => 0.,
                CloudKind::Sheet => 1.,
                CloudKind::Cirrus => 2.,
                CloudKind::Closed => 3.,
            };
            if quality >= 2 && i == 0 && l.kind == CloudKind::Cumulus && l.cover * l.tau > 0. {
                state.flags[1] = 1.;
            }
            state.mean[i] = 1. - l.cover * (1. - (-l.tau / view.sun[2].max(0.025)).exp());
            state.mean[3] *= state.mean[i];
        }
        for (i, l) in m.mist.iter().enumerate() {
            state.mist[i] = [l.base_z, l.scale_m, l.sigma_per_m, l.haze];
            state.scatter[i] = [l.albedo, l.g, u8::from(l.terrain) as f32, 0.];
        }
        state
    }
}

#[derive(Default, Clone, Copy, PartialEq, Debug)]
struct Generation {
    map: Row,
    offsets: Drift,
    slope: Vec2,
    tick: u32,
}

impl Generation {
    fn write(self, state: &mut OpticalState, i: usize, offsets: Drift) {
        let mut delta = [Vec2::ZERO; 3];
        let mut shared = true;
        for (k, layer) in state.layers.iter().enumerate() {
            if layer[2] * layer[3] > 0. {
                let [x, y] = offsets[k];
                delta[k] = Vec2::new((x - self.offsets[k][0]) as f32, (y - self.offsets[k][1]) as f32);
                shared &= delta[k] == delta[0];
            }
        }
        state.maps[i] = self.map;
        state.motion[i] = [delta[0].x, delta[0].y, delta[1].x, delta[1].y];
        state.high[i] = [delta[2].x, delta[2].y, u8::from(shared) as f32, 0.];
    }
}

// Keep the shadow writer on the same solar ray, centre and layer offsets
// for every strip. Changes to static layer or field parameters cancel a build.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct ShadowJob {
    pub slice: usize,
    pub groups: u32,
    start_row: u32,
    generation: Generation,
    sun: Row,
    offsets: [Row; 3],
}

impl ShadowJob {
    pub fn projection(self, mut state: OpticalState) -> OpticalState {
        state.sun = self.sun;
        state.offsets = self.offsets;
        state.maps[self.slice & !1] = self.generation.map;
        state.field_seed[1] = self.start_row;
        state
    }
}

#[derive(Default)]
struct Cascade {
    current: Generation,
    previous: Generation,
    pending: Option<(ShadowJob, u32)>,
    published: u32,
}

impl Cascade {
    fn update(
        &mut self,
        i: usize,
        snapshot: ShadowJob,
        full: bool,
        moved: bool,
        last_tick: u32,
        state: &mut OpticalState,
    ) -> Option<ShadowJob> {
        let next = snapshot.generation;
        let tick = next.tick;
        let mut job = None;
        if full {
            self.pending = None;
            self.current = next;
            self.previous = next;
            self.published = tick;
            job = Some(snapshot);
        } else if tick > last_tick {
            // Near: three strips, then a tick to finish the blend. The four
            // free ticks per 16-sample cycle build the far map. At a reduced
            // sample cadence allow both to advance, at most one strip each.
            let due = if i == 0 { tick % 4 != 0 || tick - last_tick > 1 } else { tick / 4 != last_tick / 4 };
            if due && (self.pending.is_some() || moved || next.offsets != self.current.offsets) {
                let (mut frozen, strip) = self.pending.unwrap_or((snapshot, 0));
                let parts = [3, 4][i];
                let first = frozen.groups * strip / parts;
                let end = frozen.groups * (strip + 1) / parts;
                if strip + 1 == parts {
                    self.pending = None;
                    self.previous = self.current;
                    self.current = frozen.generation;
                    self.published = tick;
                } else {
                    self.pending = Some((frozen, strip + 1));
                }
                frozen.start_row = first * 8;
                frozen.groups = end - first;
                job = Some(frozen);
            }
        }
        // Never reference a partially overwritten generation. The final
        // strip completes in this encoder before the first consumer runs.
        self.current.write(state, 2 * i, next.offsets);
        if tick == self.published && self.current.map[3] != self.previous.map[3] {
            self.previous.write(state, 2 * i + 1, next.offsets);
            state.blend[i] = 0.5;
        } else {
            self.current.write(state, 2 * i + 1, next.offsets);
        }
        job
    }
}

#[derive(Default)]
pub(super) struct Schedule {
    previous: Option<OpticalState>,
    noise_seed: Option<u32>,
    offsets: Drift,
    tick: u32,
    time: f64,
    maps: [Cascade; 2],
    sky_layer: usize,
    sky_tick: u32,
    sky_eye: Vec2,
    sky_offsets: Drift,
    sky_fade: bool,
}

pub(super) struct Plan {
    pub state: OpticalState,
    pub field: bool,
    pub noise: bool,
    pub air: bool,
    pub sky: bool,
    pub aerial: bool,
    pub shadow: [Option<ShadowJob>; 2],
    pub environment: Option<usize>,
}

impl Schedule {
    pub fn prepare(
        &mut self,
        quality: u32,
        view: &View,
        m: &Medium,
        terrain: Row,
        receiver_z: Option<f32>,
        source: [f32; 3],
    ) -> Plan {
        let mut state = OpticalState::new(quality, view, m, terrain, source);
        let full = quality >= 2;
        let photo = quality == 3;
        let first = self.previous.is_none();
        let old = self.previous.unwrap_or_default();
        let tick = m.sample_index;
        let dt = m.time_s - self.time;
        let eye = Vec2::from_slice(&view.eye);
        let jump = eye.distance_squared(Vec2::from_slice(&old.eye)) > 250. * 250.;
        let reset = first || m.reset || tick < self.tick || !(0.0..=0.25).contains(&dt) || jump;
        let field = first || old.field_seed[0] != state.field_seed[0];
        let range_changed = old.field_seed[2] != state.field_seed[2];
        let noise = state.flags[1] > 0. && self.noise_seed != Some(m.seed);
        if noise {
            self.noise_seed = Some(m.seed);
        }
        let air = full
            && (first
                || old.molecular != state.molecular
                || old.aerosol != state.aerosol
                || old.absorber != state.absorber
                || old.planet[..3] != state.planet[..3]);
        let light = old.sun[..3] != state.sun[..3] || old.source != state.source || old.kinds[3] != state.kinds[3];
        let sky = full && (air || light || old.eye[2] != state.eye[2]);
        let aerial = full && (sky || range_changed || old.rays != state.rays);
        let layers = field
            || old.field_seed[3] != state.field_seed[3]
            || old.layers != state.layers
            || old.kinds != state.kinds
            || (0..3).any(|i| old.offsets[i][2..] != state.offsets[i][2..]);
        let mut offsets = [[0.; 2]; 3];
        for (to, l) in offsets.iter_mut().zip(&m.layers) {
            *to = l.offset_en;
        }
        let discontinuity =
            offsets.iter().flatten().zip(self.offsets.iter().flatten()).any(|(x, y)| (x - y).abs() > 150.);
        let invalidate = reset || layers || discontinuity || old.wind[..2] != state.wind[..2];
        let mut shadow = [None; 2];
        let patterned = m.layers.iter().any(|l| l.kind != CloudKind::Closed && l.cover * l.tau > 0.);
        if patterned && state.sun[2] > 0.025 && m.direct > 0. && state.source[..3].iter().any(|&v| v > 0.) {
            // Accumulate small solar changes against the last projected ray,
            // so a continuous day cycle does not rebake both scales every frame.
            let slope = Vec2::from_slice(&state.sun) / state.sun[2];
            // Both the producer and the receiver use footprints on z=0.
            // Follow local bare earth. Without a survey, prefer nearby
            // receivers below base and transition to the flat plane aloft.
            let z = receiver_z.unwrap_or_else(|| {
                let [base, top, ..] = state.layers[0];
                view.eye[2] * ((top - view.eye[2]) / (top - base)).clamp(0., 1.)
            });
            let footprint = eye - z * slope;
            let height = m.layers.iter().map(|l| l.top_z.abs().max(l.base_z.abs())).fold(1., f32::max);
            for (i, cache) in self.maps.iter_mut().enumerate().take(if full { 2 } else { 1 }) {
                let span = [4000., if m.extended_range { 96000. } else { 16000. }][i];
                let size = match quality {
                    3 => 1024,
                    2 => 512,
                    _ => 256,
                };
                let texel = span / size as f32;
                let center = (footprint / texel).round() * texel;
                let active = cache.current;
                let separation = (center - Vec2::from_slice(&active.map)).abs().max_element();
                let changed = invalidate
                    || (i == 1 && range_changed)
                    || old.maps[0][2] == 0.
                    || old.planet[0] != state.planet[0]
                    || (photo && light)
                    || slope.distance(active.slope) * height > 0.5 * texel;
                let dual = quality == 2;
                let slice = if dual { i * 2 + (1 - (active.map[3] as usize & 1)) } else { i };
                let generation =
                    Generation { map: [center.x, center.y, 1. / span, slice as f32], offsets, tick, slope };
                let job = ShadowJob {
                    slice,
                    groups: size / 8,
                    start_row: 0,
                    generation,
                    sun: state.sun,
                    offsets: state.offsets,
                };
                if dual {
                    // A small camera move can use the current world patch. A
                    // large displacement must not wait for an entire cycle.
                    let immediate = changed || separation >= span / 8.;
                    shadow[i] = cache.update(i, job, immediate, separation >= span / 32., self.tick, &mut state);
                } else {
                    let refresh = tick / 8 != active.tick / 8 && offsets != active.offsets;
                    if changed || refresh || separation > 0. {
                        cache.current = generation;
                        shadow[i] = Some(job);
                    }
                    cache.current.write(&mut state, 2 * i, offsets);
                    cache.current.write(&mut state, 2 * i + 1, offsets);
                }
            }
        }
        let change = invalidate
            || light
            || sky
            || old.eye[2] != state.eye[2]
            || state.wind != old.wind
            || state.molecular != old.molecular
            || state.aerosol != old.aerosol
            || state.absorber != old.absorber
            || state.planet[..3] != old.planet[..3];
        let moving = eye != self.sky_eye || offsets != self.sky_offsets;
        let paused_move = tick == self.tick && (eye != Vec2::from_slice(&old.eye) || offsets != self.offsets);
        let refresh = patterned && moving && (tick / 8 != self.sky_tick / 8 || paused_move);
        let environment = (change || refresh).then(|| {
            self.sky_layer = if full { 1 - self.sky_layer } else { 0 };
            self.sky_fade = full && !change && tick != self.tick;
            self.sky_tick = tick;
            self.sky_eye = eye;
            self.sky_offsets = offsets;
            self.sky_layer
        });
        state.blend[2] = self.sky_layer as f32;
        if self.sky_fade {
            state.blend[3] = ((tick.saturating_sub(self.sky_tick) as f32 + 1.) * 0.25).min(1.);
        }
        self.previous = Some(state);
        self.offsets = offsets;
        self.tick = tick;
        self.time = m.time_s;
        Plan { state, field, noise, air, sky, aerial, shadow, environment }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytemuck::Zeroable;

    fn fixture() -> (View, Medium) {
        let view = View {
            vp: Mat4::perspective_rh(0.9, 1.8, 0.2, 2000.).to_cols_array(),
            eye: [0., 0., 500., 900.],
            sun: [0.6, 0., 0.8, 0.],
            ..View::zeroed()
        };
        let medium = serde_json::from_str(
            r#"{
            "layers":[{"kind":"cumulus","baseZ":900,"topZ":1700,"cover":0.55,"tau":5}]
        }"#,
        )
        .unwrap();
        (view, medium)
    }

    #[test]
    fn fast_cloud_detail_is_independent_of_the_aerial_range() {
        let (view, mut m) = fixture();
        let mut schedule = Schedule::default();
        m.extended_range = true;
        let initial = schedule.prepare(1, &view, &m, [0.; 4], None, [1.; 3]);
        assert_eq!(initial.state.field_seed[2..], [0, 0]);
        m.cloud_detail = true;
        let fast = schedule.prepare(1, &view, &m, [0.; 4], None, [1.; 3]);
        assert_eq!(fast.state.field_seed[2..], [0, 1]);
        assert!(fast.environment.is_some() && !fast.field);
        let volume = schedule.prepare(2, &view, &m, [0.; 4], None, [1.; 3]);
        assert_eq!(volume.state.field_seed[2..], [1, 0]);
    }

    #[test]
    fn extending_range_keeps_the_near_map_and_refreshes_both_distance_tables() {
        let (view, mut m) = fixture();
        let mut schedule = Schedule::default();
        let mut plan = |m: &Medium| schedule.prepare(2, &view, m, [0.; 4], None, [1.; 3]);
        let normal = plan(&m);
        assert_eq!(normal.state.maps[2][2], 1. / 16000.);
        m.extended_range = true;
        let long = plan(&m);
        assert!(long.aerial && !long.field && !long.sky && !long.air);
        assert_eq!(long.state.field_seed[2], 1);
        assert_eq!(normal.state.maps[0], long.state.maps[0]);
        assert!(long.shadow[0].is_none() && long.shadow[1].is_some());
        assert_eq!(long.state.maps[2][2], 1. / 96000.);
        assert_eq!(long.state.maps[2], long.state.maps[3]);
        assert!(!plan(&m).aerial);
        m.extended_range = false;
        let back = plan(&m);
        assert!(back.aerial && back.shadow[1].is_some());
        assert_eq!(back.state.maps[2][2], normal.state.maps[2][2]);
    }

    #[test]
    fn refreshes_only_dirty_tables_and_advects_between_projections() {
        let (mut view, mut m) = fixture();
        let mut schedule = Schedule::default();
        let mut plan = |v: &View, m: &Medium| schedule.prepare(2, v, m, [0.; 4], None, [1.; 3]);
        let a = plan(&view, &m);
        assert!(a.field && a.noise && a.air && a.sky && a.aerial);
        assert!(a.shadow.iter().all(Option::is_some));
        let b = plan(&view, &m);
        assert!(!b.field && !b.noise && !b.air && !b.sky && !b.aerial);
        assert_eq!(b.shadow, [None, None]);
        assert_eq!(b.environment, None);
        m.sample_index = 1;
        m.layers[0].offset_en = [0.125, -0.25];
        let c = plan(&view, &m);
        assert_eq!(c.shadow[0].unwrap().start_row, 0);
        assert_eq!(c.state.motion[0], [0.125, -0.25, 0., 0.]);
        let paused = plan(&view, &m);
        assert_eq!(paused.environment, None);
        assert_eq!(paused.shadow, [None, None]);
        m.sample_index = 2;
        assert!(plan(&view, &m).shadow[0].is_some());
        m.sample_index = 3;
        let d = plan(&view, &m);
        assert!(d.shadow[0].is_some() && d.shadow[1].is_none());
        assert_ne!(d.state.maps[0][3], d.state.maps[1][3]);
        assert_eq!(d.state.motion[0], [0.; 4]);
        assert_eq!(d.state.motion[1], c.state.motion[0]);
        view.eye[2] += 20.;
        let e = plan(&view, &m);
        assert!(e.sky && e.aerial && !e.air);
        m.seed = 1234;
        let f = plan(&view, &m);
        assert!(f.field && f.noise);
        assert_eq!(f.state.maps[0], f.state.maps[1]);
    }

    #[test]
    fn only_a_light_change_refreshes_a_clear_hemisphere() {
        let (view, mut m) = fixture();
        m.layers.clear();
        for quality in [1, 2] {
            let mut schedule = Schedule::default();
            let mut plan = |m: &Medium| schedule.prepare(quality, &view, m, [0.; 4], None, [1.; 3]);
            assert!(plan(&m).environment.is_some());
            for _ in 0..180 {
                m.sample_index += 1;
                m.time_s += 1. / 60.;
                assert!(plan(&m).environment.is_none());
            }
            m.direct *= 0.5;
            assert!(plan(&m).environment.is_some());
        }
    }

    #[test]
    fn projects_complete_frozen_slices_and_staggers_publication() {
        let (mut view, mut m) = fixture();
        let mut schedule = Schedule::default();
        let mut plan = |v: &View, m: &Medium| schedule.prepare(2, v, m, [0.; 4], None, [1.; 3]);
        let initial = plan(&view, &m);
        let mut front = [initial.state.maps[0], initial.state.maps[2]];
        let mut rows = [0; 2];
        let mut frozen = [None; 2];
        for tick in 1..=16 {
            view.eye[0] = tick as f32 * 2.;
            view.sun[0] += 1e-6;
            m.sample_index = tick;
            m.layers[0].offset_en = [tick as f64, 0.];
            let p = plan(&view, &m);
            let i = usize::from(tick % 4 == 0);
            let job = p.shadow[i].unwrap();
            assert!(p.shadow[1 - i].is_none());
            let writer = job.projection(p.state);
            assert_eq!(writer.field_seed[1], rows[i]);
            assert_ne!(job.slice as f32, front[i][3]);
            let snapshot = (writer.sun, writer.maps[i * 2], writer.offsets);
            assert_eq!(snapshot, *frozen[i].get_or_insert(snapshot));
            rows[i] += job.groups * 8;
            assert!(rows[i] <= 512);
            if rows[i] == 512 {
                assert_eq!(p.state.blend[i], 0.5);
                assert_eq!(p.state.maps[i * 2 + 1], front[i]);
                assert_eq!(p.state.motion[i * 2][0], tick as f32 - writer.offsets[0][0]);
                front[i] = writer.maps[i * 2];
                frozen[i] = None;
                rows[i] = 0;
            } else {
                assert_eq!(p.state.blend[i], 1.);
            }
            assert_eq!(p.state.maps[i * 2], front[i]);
        }
        assert_eq!(rows, [0, 0]);
        assert_eq!(front[1][3], 2.);
    }

    #[test]
    fn moving_inside_the_patch_is_free_and_a_cut_cancels_pending_strips() {
        let (mut view, mut m) = fixture();
        let mut schedule = Schedule::default();
        let mut plan = |v: &View, m: &Medium| schedule.prepare(2, v, m, [0.; 4], None, [1.; 3]);
        let initial = plan(&view, &m);
        view.eye[0] = 100.;
        m.sample_index = 1;
        let steady = plan(&view, &m);
        assert_eq!(steady.shadow, [None, None]);
        assert_eq!(steady.state.maps, initial.state.maps);
        view.eye[0] = 140.;
        m.sample_index = 2;
        let partial = plan(&view, &m);
        assert!(partial.shadow[0].unwrap().groups < 64);
        assert_eq!(partial.state.maps, initial.state.maps);
        view.eye[0] = 4000.;
        m.sample_index = 3;
        let cut = plan(&view, &m);
        for i in 0..2 {
            let job = cut.shadow[i].unwrap();
            assert_eq!((job.start_row, job.groups), (0, 64));
            assert_eq!(cut.state.maps[2 * i][0] - initial.state.maps[2 * i][0], 4000.);
            assert_eq!(cut.state.blend[i], 1.);
        }
        m.sample_index = 4;
        assert_eq!(plan(&view, &m).shadow, [None, None]);
    }

    #[test]
    fn low_sun_uses_the_projected_receiver_on_an_elevated_plateau() {
        let (mut view, mut m) = fixture();
        let angle = 5_f32.to_radians();
        view.sun = [angle.cos(), 0., angle.sin(), 0.];
        view.eye[2] = 1002.;
        m.layers[0].base_z = 1300.;
        let footprint = -1000. * view.sun[0] / view.sun[2];
        assert!(footprint < -11000.);
        for quality in [1, 2, 3] {
            for height in [None, Some(1000.)] {
                let plan = Schedule::default().prepare(quality, &view, &m, [0.; 4], height, [1.; 3]);
                let map = plan.state.maps[0];
                let error = (map[0] - footprint).abs();
                assert!(error * map[2] < 0.01, "receiver missed the active map by {error} m");
                if height.is_some() {
                    let resolution = [0., 256., 512., 1024.][quality as usize];
                    assert!(error <= 0.501 / (map[2] * resolution));
                }
            }
        }
    }

    #[test]
    fn fast_and_photo_only_dispatch_full_slices() {
        for quality in [1, 3] {
            let (mut view, mut m) = fixture();
            let mut s = Schedule::default();
            let mut plan = |v: &View, m: &Medium| s.prepare(quality, v, m, [0.; 4], None, [1.; 3]);
            plan(&view, &m);
            m.sample_index = 1;
            m.layers[0].offset_en[0] = 0.25;
            if quality == 3 {
                view.sun[0] += 0.00001;
            }
            let p = plan(&view, &m);
            if quality == 3 {
                assert!(p.shadow.into_iter().all(|job| job.unwrap().groups == 128));
            } else {
                assert_eq!(p.shadow, [None, None]);
                m.sample_index = 8;
                let p = plan(&view, &m);
                assert_eq!(p.shadow[0].unwrap().groups, 32);
                assert!(p.shadow[1].is_none());
            }
        }
    }

    #[test]
    fn closed_deck_skips_projection_and_volume_noise() {
        let (view, mut m) = fixture();
        m.layers[0].kind = CloudKind::Closed;
        m.layers[0].cover = 1.;
        for quality in 1..=3 {
            let plan = Schedule::default().prepare(quality, &view, &m, [0.; 4], None, [1.; 3]);
            assert_eq!(plan.shadow, [None, None]);
            assert!(!plan.noise);
            assert!(plan.state.mean[3] < 0.003);
            assert_eq!(plan.aerial, quality > 1);
        }
    }

    #[test]
    fn rays_include_off_axis_shift() {
        let mut vp = Mat4::perspective_rh(0.75, 1.77, 0.2, 2500.);
        vp.z_axis.x = 0.012;
        vp.z_axis.y = -0.02;
        let [center, right, up] = ray_basis(vp.to_cols_array()).map(|r| Vec3::from_slice(&r));
        let projected = vp.project_point3((center + right - up) * 100.);
        assert!((projected.x - 1.).abs() < 1e-5 && (projected.y + 1.).abs() < 1e-5);
    }
}
