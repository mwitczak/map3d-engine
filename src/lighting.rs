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

pub(crate) const LIGHTS: usize = 16;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Light {
    pub position: [f32; 4],
    pub radiance: [f32; 4],
    pub forward: [f32; 4],
}

impl Light {
    pub fn new(source: &Emitter, at: Vec3, forward: Vec3) -> Self {
        let beam = match source.trigger {
            Trigger::Headlights => forward.normalize_or_zero().extend(0.),
            Trigger::Downlight => Vec3::NEG_Z.extend(1.),
            _ => Vec3::ZERO.extend(0.),
        };
        Self {
            position: at.extend(source.reach).to_array(),
            radiance: Vec3::from(source.radiance).extend(0.).to_array(),
            forward: beam.to_array(),
        }
    }
}

pub(crate) fn nearest<'a>(target: Vec3, lights: impl Iterator<Item = &'a Light>) -> ([Light; LIGHTS], usize) {
    let mut selected = [Light::default(); LIGHTS];
    let mut distances = [f32::INFINITY; LIGHTS];
    let mut count = 0;
    for light in lights {
        let d = Vec3::from_slice(&light.position).distance_squared(target);
        let mut i = 0;
        while i < count && (distances[i] < d || (distances[i] == d &&
            bytemuck::bytes_of(&selected[i]) <= bytemuck::bytes_of(light))) {
            i += 1;
        }
        if i >= LIGHTS { continue; }
        count = (count + 1).min(LIGHTS);
        selected[i..count].rotate_right(1);
        distances[i..count].rotate_right(1);
        selected[i] = *light;
        distances[i] = d;
    }
    (selected, count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::FRAC_PI_2;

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
    }

    #[test]
    fn nearby_lights_are_bounded_and_ties_ignore_traversal_order() {
        let e = Emitter { trigger: Trigger::Night, radiance: [1.; 3], reach: 12. };
        let lights: Vec<_> = (-10..=10).map(|x| Light::new(&e, Vec3::X * x as f32, Vec3::Y)).collect();
        let (a, n) = nearest(Vec3::ZERO, lights.iter());
        let (b, m) = nearest(Vec3::ZERO, lights.iter().rev());
        assert_eq!((n, m), (LIGHTS, LIGHTS));
        assert_eq!(bytemuck::bytes_of(&a), bytemuck::bytes_of(&b));
        assert_eq!(a[0].position, [0., 0., 0., 12.]);
        assert_eq!(a[n-1].position[0].abs(), 8.);
    }
}
