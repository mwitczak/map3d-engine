use crate::{Emitter, Environment, Signals, Trigger};
use glam::Vec3;

pub(crate) struct Sky {
    pub direction: Vec3,
    pub direct: Vec3,
    pub ambient: Vec3,
    pub background: Vec3,
    pub night: f32,
}

fn direction(azimuth: f32, elevation: f32) -> Vec3 {
    let (east, north) = azimuth.sin_cos();
    let (up, horizontal) = elevation.sin_cos();
    Vec3::new(east * horizontal, north * horizontal, up).normalize()
}

pub(crate) fn sky(environment: Option<&Environment>) -> Sky {
    let daylight = Vec3::new(4.7, 4.35, 3.8);
    let blue = Vec3::new(0.65, 0.81, 0.94);
    let Some(e) = environment else {
        return Sky {
            direction: Vec3::new(-0.45, -0.65, 0.86).normalize(),
            direct: daylight, ambient: Vec3::ONE, background: blue, night: 0.,
        };
    };
    let sun = direction(e.sun_azimuth, e.sun_elevation);
    let mut sky = Sky {
        direction: sun, direct: Vec3::ZERO, night: e.night,
        ambient: Vec3::new(0.13, 0.17, 0.245).lerp(Vec3::ONE, e.daylight),
        background: Vec3::new(0.006, 0.012, 0.039).lerp(blue, e.daylight),
    };
    if sun.z > 0. {
        let low = 1. - ((sun.z - 0.12) / 0.38).clamp(0., 1.);
        let warmth = daylight.lerp(Vec3::new(5.3, 2.45, 0.95), low);
        let warm = low * (sun.z * 9.).min(1.) * e.daylight;
        sky.ambient *= Vec3::ONE.lerp(Vec3::new(1.38, 0.97, 0.68), warm);
        sky.background = sky.background.lerp(Vec3::new(1.0, 0.61, 0.38), warm);
        sky.direct = warmth * (sun.z * 9.).min(1.) * e.daylight;
    } else if let Some(moon) = &e.moon {
        if moon.elevation > 0. {
            sky.direction = direction(moon.azimuth, moon.elevation);
            sky.direct = Vec3::new(0.32, 0.45, 0.75) * moon.strength * e.night;
        }
    }
    if let Some(air) = &e.atmosphere {
        sky.direct *= air.sun_scale;
        let luminance = sky.background.dot(Vec3::new(0.21, 0.72, 0.07));
        let overcast = Vec3::splat(luminance * (1. - 0.6 * e.daylight));
        sky.background = sky.background.lerp(overcast, 1. - air.sun_scale);
    }
    sky
}

const SKY_BLUE: Vec3 = Vec3::new(0.81, 0.985, 1.38);
const SUN_GOLD: Vec3 = Vec3::new(1.03, 1.0, 0.92);

impl Sky {
    pub fn part(&mut self, environment: Option<&Environment>, amount: f32) {
        let Some(e) = environment else { return };
        let up = ((e.sun_elevation.sin() - 0.05) / 0.4).clamp(0., 1.);
        let clear = e.atmosphere.as_ref().map_or(1., |air| air.sun_scale);
        let share = amount * e.daylight * up * up * (3. - 2. * up) * clear;
        self.ambient *= Vec3::ONE.lerp(SKY_BLUE, share);
        self.direct *= Vec3::ONE.lerp(SUN_GOLD, share);
    }
}

const CHANNELS: [Trigger; 7] = [Trigger::Night, Trigger::Headlights, Trigger::Taillights,
    Trigger::Brake, Trigger::Reverse, Trigger::Left, Trigger::Right];

pub(crate) fn channel(trigger: Trigger) -> u8 {
    CHANNELS.iter().position(|&t| t == trigger).unwrap_or(0) as u8
}

fn mode(trigger: Trigger, signals: Option<&Signals>, seconds: f32) -> u16 {
    match (trigger, signals) {
        (Trigger::Night | Trigger::Downlight, _) => 2,
        (Trigger::Headlights, Some(s)) if s.headlights => 2,
        (Trigger::Taillights, Some(s)) if s.taillights => if s.braking { 1 } else { 3 },
        (Trigger::Brake, Some(s)) if s.braking => 1,
        (Trigger::Reverse, Some(s)) if s.reversing => 1,
        (Trigger::Left | Trigger::Right, Some(s)) => {
            let side = if trigger == Trigger::Left { -1 } else { 1 };
            u16::from((s.indicator == 2 || s.indicator == side) && seconds.fract() < 0.5)
        }
        _ => 0,
    }
}

pub(crate) fn modes(signals: Option<&Signals>, seconds: f32) -> u16 {
    CHANNELS.iter().enumerate().fold(0, |mask, (i, &t)| mask | (mode(t, signals, seconds) << (2*i)))
}

pub(crate) fn emission(source: Option<&Emitter>, signals: Option<&Signals>, seconds: f32) -> [u8; 4] {
    let Some(e) = source else { return [0; 4] };
    let m = mode(e.trigger, signals, seconds);
    if m == 0 { return [0; 4]; }
    let gain = if m == 3 { 0.25 } else { 1. };
    let [r, g, b] = e.radiance.map(|v| (v * gain * (255. / 8.)).round() as u8);
    [r, g, b, u8::from(m >= 2)]
}

pub(crate) const SPOT_EDGE: f32 = 0.76;

pub(crate) fn mark_caster(sources: &[crate::LocalLight], lights: &mut [Light], target: Vec3) -> Option<Light> {
    let distance = |l: &Light| Vec3::from_slice(&l.position).distance_squared(target);
    let light = sources.iter().zip(lights)
        .filter(|(s, _)| s.cast_shadow && s.kind == crate::LightKind::Spot && s.radiance != [0.; 3])
        .map(|(_, l)| l).min_by(|a, b| distance(a).total_cmp(&distance(b)))?;
    light.radiance[3] = 1.;
    Some(*light)
}

pub(crate) const MAX_LIGHTS: usize = 2048;
pub(crate) const GRID_SIDE: usize = 64;
pub(crate) const GRID_CELLS: usize = GRID_SIDE * GRID_SIDE;
const MIN_CELL_METERS: f32 = 8.0;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Light {
    pub position: [f32; 4],
    pub radiance: [f32; 4],
    pub forward: [f32; 4],
}

impl Light {
    pub fn tile_lamp(source: &Emitter, at: Vec3) -> Self {
        let mut light = Self::new(source, at, Vec3::NEG_Z);
        light.forward[3] = 2.;
        light
    }

    pub fn tile_window(source: &Emitter, at: Vec3, angle: f32) -> Self {
        let mut light = Self::new(source, at, Vec3::ZERO);
        let (s, c) = angle.sin_cos();
        light.forward = [c, s, 0., 3.];
        light
    }

    pub fn city_only(&self) -> bool { self.forward[3] > 1.5 }

    pub fn street(&self) -> bool {
        self.forward[3] > 0.5 && self.position[3] > 0. && self.position[3] <= 64.
    }

    pub fn new(source: &Emitter, at: Vec3, forward: Vec3) -> Self {
        let beam = match source.trigger {
            Trigger::Headlights => forward.normalize_or_zero().extend(-1.),
            Trigger::Downlight => Vec3::NEG_Z.extend(1.),
            _ => Vec3::ZERO.extend(0.),
        };
        Self {
            position: at.extend(source.reach).to_array(),
            radiance: Vec3::from(source.radiance).extend(0.).to_array(),
            forward: beam.to_array(),
        }
    }

    pub fn from_local(local: &crate::LocalLight) -> Self {
        let beam = match local.kind {
            crate::LightKind::Point => Vec3::ZERO.extend(0.),
            crate::LightKind::Downlight => Vec3::NEG_Z.extend(1.),
            crate::LightKind::Spot => Vec3::from(local.direction.unwrap_or([0., 0., -1.])).normalize_or_zero().extend(0.),
        };
        Self {
            position: Vec3::from(local.at).extend(local.reach).to_array(),
            radiance: Vec3::from(local.radiance).extend(0.).to_array(),
            forward: beam.to_array(),
        }
    }
}

pub(crate) struct LightGrid {
    pub lights: Vec<Light>,
    pub cells: Vec<u32>,
    pub grid: [f32; 4],
    counts: Vec<u32>,
    cursors: Vec<u32>,
}

impl Default for LightGrid {
    fn default() -> Self {
        Self {
            lights: Vec::new(),
            cells: vec![0; GRID_CELLS * 2],
            grid: [0.; 4],
            counts: vec![0; GRID_CELLS],
            cursors: vec![0; GRID_CELLS],
        }
    }
}

fn for_each_cell(light: &Light, origin_x: f32, origin_y: f32, step: f32, inv_step: f32, side: usize, mut f: impl FnMut(usize)) {
    let r = light.position[3];
    let dx = light.position[0] - origin_x;
    let dy = light.position[1] - origin_y;
    let cx0 = ((dx - r) * inv_step).floor().max(0.) as i32;
    let cy0 = ((dy - r) * inv_step).floor().max(0.) as i32;
    let cx1 = ((dx + r) * inv_step).floor().min((side - 1) as f32) as i32;
    let cy1 = ((dy + r) * inv_step).floor().min((side - 1) as f32) as i32;
    let r2 = r * r;
    for cy in cy0..=cy1 {
        let y0 = cy as f32 * step;
        let ay = (y0 - dy).max(0.).max(dy - (y0 + step));
        let ay2 = ay * ay;
        if ay2 > r2 { continue; }
        for cx in cx0..=cx1 {
            let x0 = cx as f32 * step;
            let ax = (x0 - dx).max(0.).max(dx - (x0 + step));
            if ax * ax + ay2 <= r2 {
                f(cy as usize * side + cx as usize);
            }
        }
    }
}

impl LightGrid {
    pub fn build<'a>(&mut self, target: Vec3, sources: impl Iterator<Item = &'a Light>) -> usize {
        self.lights.clear();
        self.lights.extend(sources.copied().filter(|l| l.position[3] > 0.));
        if self.lights.is_empty() {
            self.grid = [0.; 4];
            self.cells.resize(GRID_CELLS * 2, 0);
            self.cells[..GRID_CELLS * 2].fill(0);
            return 0;
        }
        if self.lights.len() > MAX_LIGHTS {
            self.lights.sort_unstable_by(|a, b| {
                let da = Vec3::from_slice(&a.position).distance_squared(target);
                let db = Vec3::from_slice(&b.position).distance_squared(target);
                da.total_cmp(&db).then_with(|| bytemuck::bytes_of(a).cmp(bytemuck::bytes_of(b)))
            });
            self.lights.truncate(MAX_LIGHTS);
        }

        let (mut min_x, mut min_y) = (f32::INFINITY, f32::INFINITY);
        let (mut max_x, mut max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
        for l in &self.lights {
            let (x, y, r) = (l.position[0], l.position[1], l.position[3]);
            min_x = min_x.min(x - r);
            min_y = min_y.min(y - r);
            max_x = max_x.max(x + r);
            max_y = max_y.max(y + r);
        }
        let origin_x = min_x.floor() - 1.0;
        let origin_y = min_y.floor() - 1.0;
        let span = (max_x - origin_x).max(max_y - origin_y) + 2.0;
        let step = (span / GRID_SIDE as f32).max(MIN_CELL_METERS);
        let inv_step = 1.0 / step;
        self.grid = [origin_x, origin_y, inv_step, GRID_SIDE as f32];

        self.counts.fill(0);
        for l in &self.lights {
            for_each_cell(l, origin_x, origin_y, step, inv_step, GRID_SIDE, |cell| self.counts[cell] += 1);
        }
        let mut offset = (GRID_CELLS * 2) as u32;
        self.cells.resize(GRID_CELLS * 2, 0);
        for cell in 0..GRID_CELLS {
            let count = self.counts[cell];
            self.cells[cell * 2] = offset;
            self.cells[cell * 2 + 1] = count;
            self.cursors[cell] = offset;
            offset += count;
        }
        self.cells.resize(offset as usize, 0);
        for (i, l) in self.lights.iter().enumerate() {
            let idx = i as u32;
            for_each_cell(l, origin_x, origin_y, step, inv_step, GRID_SIDE, |cell| {
                let pos = self.cursors[cell] as usize;
                self.cells[pos] = idx;
                self.cursors[cell] = (pos + 1) as u32;
            });
        }
        self.lights.len()
    }
}

pub(crate) struct StreetGrid {
    pub quality: crate::CityQuality,
    pub lights: Vec<Light>,
    pub windows: Vec<Light>,
    pub cells: Vec<u32>,
    pub grid: [f32; 4],
    pub emission: [f32; 4],
}

impl StreetGrid {
    pub fn build<'a>(quality: crate::CityQuality, sources: impl Iterator<Item = &'a Light>) -> Self {
        use crate::CityQuality::*;
        let (limit, widest, taps) = match quality {
            Low => (16_384, 128, 6u32),
            Medium => (32_768, 256, 10),
            High => (65_536, 384, 16),
        };
        let mut lights = Vec::new();
        let mut windows = Vec::new();
        for light in sources {
            if light.street() && lights.len() < limit {
                lights.push(*light);
            } else if light.forward[3] == 3. && windows.len() < limit {
                windows.push(*light);
            }
        }
        if lights.is_empty() {
            return Self { quality, lights, windows, grid: [0.; 4], cells: Vec::new(), emission: [0.; 4] };
        }
        let mut lo = glam::Vec2::splat(f32::INFINITY);
        let mut hi = glam::Vec2::splat(f32::NEG_INFINITY);
        for light in &lights {
            let [x, y, _, r] = light.position;
            lo = lo.min(glam::Vec2::new(x, y) - glam::Vec2::splat(r));
            hi = hi.max(glam::Vec2::new(x, y) + glam::Vec2::splat(r));
        }
        let origin = lo.floor() - glam::Vec2::ONE;
        let span = (hi - origin).max_element() + 2.;
        let side = ((span / 18.).ceil() as usize).clamp(1, widest);
        let step = (span / side as f32).ceil().max(18.);
        let grid = [origin.x, origin.y, 1. / step, side as f32];
        let visit = |i, callback: &mut dyn FnMut(usize)| {
            for_each_cell(&lights[i], origin.x, origin.y, step, grid[2], side, callback);
        };
        let mut cells = vec![0u32; 2 * side * side];
        for i in 0..lights.len() {
            visit(i, &mut |cell| cells[2 * cell + 1] = (cells[2 * cell + 1] + 1).min(taps));
        }
        let mut end = cells.len() as u32;
        for header in cells.chunks_exact_mut(2) {
            header[0] = end;
            end += header[1];
        }
        cells.resize(end as usize, u32::MAX);
        for i in 0..lights.len() {
            visit(i, &mut |cell| {
                let at = origin + step * glam::Vec2::new((cell % side) as f32 + 0.5, (cell / side) as f32 + 0.5);
                let start = cells[2 * cell] as usize;
                let count = cells[2 * cell + 1] as usize;
                let cost = |id: u32| {
                    if id == u32::MAX { return f32::INFINITY; }
                    let [x, y, _, reach] = lights[id as usize - MAX_LIGHTS].position;
                    at.distance_squared(glam::Vec2::new(x, y)) / (reach * reach)
                };
                let id = (MAX_LIGHTS + i) as u32;
                let score = cost(id);
                let entries = &mut cells[start..start + count];
                if let Some(k) = entries.iter().position(|&old| old == u32::MAX || score < cost(old)) {
                    entries[k..].rotate_right(1);
                    entries[k] = id;
                }
            });
        }
        let mut streets = Self { quality, lights, windows, grid, cells, emission: [0.; 4] };
        streets.upward(32 * (quality as usize + 2));
        streets
    }

    fn upward(&mut self, side: usize) {
        let [x, y, inv, width] = self.grid;
        let span = width / inv;
        let pitch = (span / (side - 18) as f32).max(56.);
        let center = [x + span * 0.5, y + span * 0.5];
        let height = self.lights.iter().map(|lamp| lamp.position[2]).sum::<f32>() / self.lights.len() as f32;
        self.emission = [self.cells.len() as f32, side as f32, pitch.recip(), height];
        self.cells.reserve(side * side * 5 / 4);
        self.diffuse(center, side, pitch);
        self.diffuse(center, side / 2, 4. * pitch);
    }

    fn diffuse(&mut self, center: [f32; 2], side: usize, pitch: f32) {
        let mut field = vec![Vec3::ZERO; side * side];
        let middle = 0.5 * (side - 1) as f32;
        for lamp in &self.lights {
            let [east, north, _, reach] = lamp.position;
            let u = (east - center[0]) / pitch + middle;
            let v = (north - center[1]) / pitch + middle;
            let offset = v as usize * side + u as usize;
            let flux = Vec3::from_slice(&lamp.radiance) * (0.25 * (reach / pitch).powi(2));
            let (a, b) = (u.fract(), v.fract());
            field[offset] += flux * (1. - a) * (1. - b);
            field[offset + 1] += flux * a * (1. - b);
            field[offset + side] += flux * (1. - a) * b;
            field[offset + side + 1] += flux * a * b;
        }
        let mut scratch = vec![Vec3::ZERO; field.len()];
        for _ in 0..6 {
            for (y, row) in field.chunks_exact(side).enumerate() {
                for x in 0..side {
                    let mut sum = Vec3::ZERO;
                    for &v in &row[x.saturating_sub(2)..(x + 3).min(side)] { sum += v; }
                    scratch[x * side + y] = sum * 0.2;
                }
            }
            std::mem::swap(&mut field, &mut scratch);
        }
        self.cells.extend(field.into_iter().map(|value| {
            let [r, g, b] = value.to_array().map(|v| (v.sqrt() * 127.5).round() as u8);
            u32::from_le_bytes([r, g, b, 0])
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::FRAC_PI_2;

    #[test]
    fn a_clear_sky_turns_shade_blue_and_leaves_night_clouds_and_low_sun_alone() {
        let input: crate::FrameInput = serde_json::from_str(include_str!("../fixtures/dynamic.json")).unwrap();
        let mut e = input.dynamics.unwrap().environment.unwrap();
        (e.sun_elevation, e.daylight, e.night, e.atmosphere) = (1., 1., 0., None);
        let look = |e: Option<&Environment>, amount| {
            let mut sky = sky(e);
            sky.part(e, amount);
            (sky.ambient, sky.direct)
        };
        let light = |c: Vec3| c.dot(Vec3::new(0.2126, 0.7152, 0.0722));
        let (plain, tinted) = (look(Some(&e), 0.), look(Some(&e), 1.));
        assert_eq!(plain, (sky(Some(&e)).ambient, sky(Some(&e)).direct));
        assert!(tinted.0.z / tinted.0.x > 1.5 * plain.0.z / plain.0.x);
        assert!(tinted.1.z / tinted.1.x < plain.1.z / plain.1.x);
        assert!((light(tinted.0) / light(plain.0) - 1.).abs() < 0.05);
        assert!((light(tinted.1) / light(plain.1) - 1.).abs() < 0.05);
        assert_eq!(look(None, 1.), look(None, 0.));
        for (elevation, daylight) in [(0.04, 1.), (1., 0.)] {
            let mut other = e.clone();
            (other.sun_elevation, other.daylight) = (elevation, daylight);
            assert_eq!(look(Some(&other), 1.), look(Some(&other), 0.));
        }
        e.atmosphere = Some(serde_json::from_value(serde_json::json!({ "fog": 0, "wind": 0, "sunScale": 0, "snowCover": 0 })).unwrap());
        assert_eq!(look(Some(&e), 1.), look(Some(&e), 0.));
    }

    #[test]
    fn horizon_zenith_and_lunar_directions_are_in_world_coordinates() {
        let input: crate::FrameInput = serde_json::from_str(include_str!("../fixtures/dynamic.json")).unwrap();
        let mut e = input.dynamics.unwrap().environment.unwrap();
        e.sun_azimuth = FRAC_PI_2;
        assert!(sky(Some(&e)).direction.x > 0.9);
        e.sun_elevation = FRAC_PI_2;
        assert!(sky(Some(&e)).direction.abs_diff_eq(Vec3::Z, 1e-6));
        e.sun_elevation = -0.5;
        e.night = 1.;
        e.daylight = 0.;
        let dark = sky(Some(&e));
        assert_eq!(dark.direct, Vec3::ZERO);
        assert!(dark.ambient.max_element() < 1.);
        e.moon = Some(crate::Moon { azimuth: 0., elevation: 0.4, strength: 0.8 });
        let moon = sky(Some(&e));
        assert!(moon.direction.y > 0.9 && moon.direct.z > moon.direct.x);
        e.moon.as_mut().unwrap().elevation = -0.2;
        assert_eq!(sky(Some(&e)).direct, Vec3::ZERO);
        assert_eq!(sky(None).ambient, Vec3::ONE);
    }

    #[test]
    fn overcast_scales_directional_energy_without_changing_the_light_angle() {
        let input: crate::FrameInput = serde_json::from_str(include_str!("../fixtures/dynamic.json")).unwrap();
        let mut e = input.dynamics.unwrap().environment.unwrap();
        let clear = sky(Some(&e));
        assert!(clear.direct.min_element() > 0.);
        e.atmosphere = Some(crate::Atmosphere { wind: 0., snow_cover: 0., sun_scale: 0.5, fog: 0. });
        let cloudy = sky(Some(&e));
        assert_eq!(cloudy.direction, clear.direction);
        assert_eq!(cloudy.direct, clear.direct * 0.5);
        assert_eq!(cloudy.ambient, clear.ambient);
        assert!(cloudy.background.length() < clear.background.length());
        e.atmosphere.as_mut().unwrap().sun_scale = 0.;
        let grey = sky(Some(&e)).background;
        assert_eq!(grey, Vec3::splat(grey.x));
        assert!(grey.x > 0. && grey.length() < cloudy.background.length());
        e.atmosphere.as_mut().unwrap().sun_scale = 1.;
        assert_eq!(sky(Some(&e)).background, clear.background);
    }

    #[test]
    fn signal_activation_and_blink_phase_are_frame_local() {
        let mut signals = Signals { headlights: true, taillights: true, braking: false,
            reversing: false, indicator: -1 };
        let light = |trigger, signals: &Signals, time| {
            let e = Emitter { radiance: [8., 4., 0.], trigger, reach: 0. };
            emission(Some(&e), Some(signals), time)
        };
        assert_eq!(light(Trigger::Headlights, &signals, 0.), [255, 128, 0, 1]);
        assert_eq!(light(Trigger::Taillights, &signals, 0.), [64, 32, 0, 1]);
        assert_eq!(light(Trigger::Left, &signals, 0.5), [0; 4]);
        assert_eq!(light(Trigger::Right, &signals, 0.1), [0; 4]);
        assert_eq!(light(Trigger::Left, &signals, 1.1), [255, 128, 0, 0]);
        signals.indicator = 2;
        signals.braking = true;
        assert_eq!(light(Trigger::Left, &signals, 0.), light(Trigger::Right, &signals, 0.));
        assert_eq!(light(Trigger::Taillights, &signals, 0.), [255, 128, 0, 0]);
        assert_eq!(light(Trigger::Brake, &signals, 0.), [255, 128, 0, 0]);
        assert_eq!(light(Trigger::Reverse, &signals, 0.), [0; 4]);
    }

    #[test]
    fn downlights_face_the_ground_independently_of_heading() {
        let e = Emitter { trigger: Trigger::Downlight, radiance: [1.; 3], reach: 18. };
        assert_eq!(emission(Some(&e), None, 0.)[3], 1);
        assert_eq!(Light::new(&e, Vec3::Z, Vec3::X).forward, [0., 0., -1., 1.]);
        let local = crate::LocalLight {
            at: [1., 2., 5.], radiance: [3., 2., 1.], reach: 16.,
            kind: crate::LightKind::Spot, direction: Some([2., 0., 0.]), cast_shadow: false,
        };
        assert_eq!(Light::from_local(&local).forward, [1., 0., 0., 0.]);
        let vehicle = Emitter { trigger: Trigger::Headlights, ..e };
        assert_eq!(Light::new(&vehicle, Vec3::Z, Vec3::X).forward, [1., 0., 0., -1.]);
    }

    #[test]
    fn the_closest_spot_that_asks_for_a_shadow_gets_the_map() {
        let source = |x: f32, kind, cast_shadow| crate::LocalLight {
            at: [x, 0., 1.], radiance: [3., 2., 1.], reach: 30., kind, direction: Some([0., 1., 0.]), cast_shadow,
        };
        use crate::LightKind::{Point, Spot};
        let mut sources = vec![source(9., Spot, true), source(0., Spot, false), source(4., Spot, true), source(1., Point, true)];
        let mark = |sources: &[crate::LocalLight]| {
            let mut lights: Vec<_> = sources.iter().map(Light::from_local).collect();
            let chosen = mark_caster(sources, &mut lights, Vec3::ZERO);
            (chosen.map(|l| l.position[0]), lights.iter().map(|l| l.radiance[3]).collect::<Vec<_>>())
        };
        assert_eq!(mark(&sources), (Some(4.), vec![0., 0., 1., 0.]));
        sources[2].radiance = [0.; 3];
        assert_eq!(mark(&sources), (Some(9.), vec![1., 0., 0., 0.]));
        assert_eq!(mark(&sources[1..2]), (None, vec![0.]));
        assert!(include_str!("world.wgsl").contains(&format!("smoothstep({SPOT_EDGE}, ")));
    }

    #[test]
    fn city_streets_keep_both_ends_of_a_district_and_a_local_upward_field() {
        let source = Emitter { trigger: Trigger::Downlight, radiance: [4., 2., 1.], reach: 18. };
        let lamps: Vec<_> = (0..2200).map(|i| Light::tile_lamp(&source,
            Vec3::new((i % 50) as f32 * 32., (i / 50) as f32 * 32., 7.))).collect();
        let streets = StreetGrid::build(crate::CityQuality::Low, lamps.iter());
        assert_eq!(streets.lights.len(), lamps.len());
        let [x, y, inv, side] = streets.grid;
        for i in [0, 2199] {
            let [u, v, ..] = lamps[i].position;
            let index = 2 * (((v - y) * inv) as usize * side as usize + ((u - x) * inv) as usize);
            let start = streets.cells[index] as usize;
            let count = streets.cells[index + 1] as usize;
            assert!(count <= 6);
            assert!(streets.cells[start..start + count].contains(&((MAX_LIGHTS + i) as u32)));
        }
        let field = &streets.cells[streets.emission[0] as usize..];
        assert_eq!(field.len(), 64 * 64 + 32 * 32);
        for (map, size) in [(&field[..64 * 64], 64), (&field[64 * 64..], 32)] {
            assert!(map.iter().any(|&v| v != 0));
            for i in 0..size {
                assert_eq!(map[i] | map[map.len() - 1 - i] | map[i * size] | map[i * size + size - 1], 0);
            }
        }
        let [r, g, b, _] = field.iter().copied().max().unwrap().to_le_bytes();
        assert!(r > g && g > b && b > 0);
        assert_eq!(streets.emission[3], 7.);
        let empty = StreetGrid::build(crate::CityQuality::Low, std::iter::empty());
        assert!(empty.cells.is_empty());
        assert_eq!(empty.emission, [0.; 4]);
    }

    #[test]
    fn city_window_points_take_no_street_slots_and_emit_no_upward_flux() {
        let glass = Emitter { trigger: Trigger::Night, radiance: [3., 1., 0.8], reach: 0. };
        let window = Light::tile_window(&glass, Vec3::new(0., 0., 5.), 0.);
        assert!(window.city_only() && !window.street());
        assert_eq!(window.forward, [1., 0., 0., 3.]);
        let mut sources = vec![window; 16_385];
        let windows = StreetGrid::build(crate::CityQuality::Low, sources.iter());
        assert_eq!(windows.windows.len(), 16_384);
        assert!(windows.cells.is_empty() && windows.lights.is_empty());
        assert_eq!(windows.emission, [0.; 4]);
        let head = Emitter { trigger: Trigger::Downlight, reach: 20., ..glass };
        sources.push(Light::tile_lamp(&head, Vec3::new(0., 0., 8.)));
        let both = StreetGrid::build(crate::CityQuality::Low, sources.iter());
        assert_eq!(both.lights.len(), 1);
        assert_eq!(both.emission[3], 8.);
    }

    #[test]
    fn city_street_row_keeps_every_reaching_head_across_cell_boundaries() {
        let source = Emitter { trigger: Trigger::Downlight, radiance: [5.3, 3.37, 1.78], reach: 36. };
        let row: Vec<_> = (0..100).map(|i| Light::tile_lamp(&source, Vec3::new(i as f32 * 38., 0., 6.23))).collect();
        for quality in [crate::CityQuality::Low, crate::CityQuality::Medium] {
            let g = StreetGrid::build(quality, row.iter());
            let [x, y, inv, side] = g.grid;
            for (i, lamp) in row.iter().enumerate() {
                for d in -35..=35 {
                    let col = ((lamp.position[0] + d as f32 - x) * inv) as usize;
                    let cell = 2 * (col + (-y * inv) as usize * side as usize);
                    let start = g.cells[cell] as usize;
                    let end = start + g.cells[cell + 1] as usize;
                    assert!(g.cells[start..end].contains(&((MAX_LIGHTS + i) as u32)));
                }
            }
        }
    }

    #[test]
    fn light_grid_handles_hundreds_of_lights_and_bounded_overflow() {
        let e = Emitter { trigger: Trigger::Downlight, radiance: [2., 1.5, 1.], reach: 18. };
        let lights: Vec<_> = (0..240).map(|i| {
            let x = (i % 20) as f32 * 25.0 - 240.0;
            let y = (i / 20) as f32 * 25.0 - 150.0;
            Light::new(&e, Vec3::new(x, y, 6.0), Vec3::Y)
        }).collect();
        let mut grid = LightGrid::default();
        assert_eq!(grid.build(Vec3::ZERO, lights.iter()), 240);
        let [ox, oy, inv, side] = grid.grid;
        let query = |x: f32, y: f32| {
            let cx = ((x - ox) * inv).floor() as usize;
            let cy = ((y - oy) * inv).floor() as usize;
            let header = (cy * side as usize + cx) * 2;
            let start = grid.cells[header] as usize;
            let count = grid.cells[header + 1] as usize;
            grid.cells[start..start + count].iter().map(|&idx| grid.lights[idx as usize]).collect::<Vec<_>>()
        };
        assert!(query(10., 0.).iter().any(|l| (l.position[0] - 10.).abs() < 1e-4));
        assert!(grid.cells.len() >= GRID_CELLS * 2 + 240);

        let too_many: Vec<_> = (-1200..=1200).map(|x| Light::new(&e, Vec3::X * x as f32, Vec3::Y)).collect();
        let mut ga = LightGrid::default();
        let mut gb = LightGrid::default();
        assert_eq!(ga.build(Vec3::ZERO, too_many.iter()), MAX_LIGHTS);
        assert_eq!(gb.build(Vec3::ZERO, too_many.iter().rev()), MAX_LIGHTS);
        assert_eq!(bytemuck::cast_slice::<Light, u8>(&ga.lights), bytemuck::cast_slice::<Light, u8>(&gb.lights));

        assert_eq!(grid.build(Vec3::ZERO, std::iter::empty()), 0);
        assert_eq!(grid.grid, [0.; 4]);
    }
}
