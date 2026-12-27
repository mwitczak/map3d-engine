//! Portable SI weather snapshots. The host integrates wind and owns the clock.
use crate::contract::{named_record, present};
use serde::de::{DeserializeSeed, Error, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use std::marker::PhantomData;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WeatherQuality {
    #[default]
    Fast,
    Volume,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CloudKind {
    Cumulus,
    Sheet,
    Cirrus,
    Closed,
}

fn one() -> f32 {
    1.
}
fn forward() -> f32 {
    0.72
}
fn mist_phase() -> f32 {
    0.6
}
fn erosion() -> f32 {
    0.3
}

named_record!(
    #[derive(PartialEq)]
    CloudLayer {
        kind: CloudKind,
        base_z: f32,
        top_z: f32,
        cover: f32,
        tau: f32,
        #[serde(default = "erosion")]
        erosion: f32,
        #[serde(default = "forward")]
        g: f32,
        #[serde(default, rename = "offsetEN")]
        offset_en: [f64; 2],
    }
);

named_record!(
    #[derive(PartialEq)]
    MistLayer {
        base_z: f32,
        scale_m: f32,
        sigma_per_m: f32,
        #[serde(default)]
        haze: f32,
        #[serde(default = "one")]
        albedo: f32,
        #[serde(default = "mist_phase")]
        g: f32,
        #[serde(default)]
        terrain: bool,
    }
);

fn molecular() -> [f32; 3] {
    [5.802e-6, 13.558e-6, 33.1e-6]
}
fn aerosol() -> [f32; 3] {
    [4.44e-6; 3]
}
fn absorber() -> [f32; 3] {
    [0.65e-6, 1.88e-6, 0.085e-6]
}
fn molecular_height() -> f32 {
    8000.
}
fn aerosol_height() -> f32 {
    1200.
}
fn scattering() -> f32 {
    0.9
}
fn reflectance() -> f32 {
    0.2
}
fn radius() -> f32 {
    6_371_000.
}

named_record!(
    #[derive(PartialEq)]
    ClearAir {
        #[serde(default = "molecular")]
        molecular_per_m: [f32; 3],
        #[serde(default = "aerosol")]
        aerosol_per_m: [f32; 3],
        #[serde(default = "absorber")]
        absorber_per_m: [f32; 3],
        #[serde(default = "molecular_height")]
        molecular_scale_m: f32,
        #[serde(default = "aerosol_height")]
        aerosol_scale_m: f32,
        #[serde(default = "scattering")]
        aerosol_albedo: f32,
        #[serde(default = "reflectance")]
        ground_albedo: f32,
        #[serde(default = "radius")]
        planet_radius_m: f32,
        #[serde(default)]
        origin_altitude_m: f32,
        #[serde(default = "one")]
        solar_scale: f32,
    }
);

impl Default for ClearAir {
    fn default() -> Self {
        Self {
            molecular_per_m: molecular(),
            aerosol_per_m: aerosol(),
            absorber_per_m: absorber(),
            molecular_scale_m: molecular_height(),
            aerosol_scale_m: aerosol_height(),
            aerosol_albedo: scattering(),
            ground_albedo: reflectance(),
            planet_radius_m: radius(),
            origin_altitude_m: 0.,
            solar_scale: 1.,
        }
    }
}

const MAX_MIST: usize = 2;
const MAX_CLOUDS: usize = 3;

// Do not reserve an input-provided size or decode an extra element to find
// the end. The same visitor rejects the first excess item before reading it.
struct Layers<T, const MAX: usize>(PhantomData<T>);

impl<'de, T: Deserialize<'de>, const MAX: usize> Visitor<'de> for Layers<T, MAX> {
    type Value = Vec<T>;

    fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(out, "an array of at most {MAX} weather layers")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut layers = Vec::new();
        while layers.len() < MAX {
            let Some(layer) = seq.next_element()? else { return Ok(layers) };
            layers.push(layer);
        }
        let _ = seq.next_element_seed(self)?;
        Ok(layers)
    }
}

impl<'de, T: Deserialize<'de>, const MAX: usize> DeserializeSeed<'de> for Layers<T, MAX> {
    type Value = ();

    fn deserialize<D: serde::Deserializer<'de>>(self, _: D) -> Result<(), D::Error> {
        Err(D::Error::invalid_length(MAX + 1, &self))
    }
}

fn bounded<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>, const MAX: usize>(d: D) -> Result<Vec<T>, D::Error> {
    d.deserialize_seq(Layers::<T, MAX>(PhantomData))
}

named_record!(#[derive(PartialEq)] Medium {
    #[serde(default)] quality: WeatherQuality,
    /// Trade spatial resolution for a longer air path and wider outer sun map.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")] extended_range: bool,
    /// Resolve sunlit cloud edges on the fast path, including in reflections.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")] cloud_detail: bool,
    #[serde(default)] seed: u32,
    #[serde(default)] sample_index: u32,
    #[serde(default)] time_s: f64,
    #[serde(default)] reset: bool,
    #[serde(default = "one")] direct: f32,
    #[serde(default = "one")] diffuse: f32,
    #[serde(default)] air: ClearAir,
    #[serde(default, deserialize_with = "bounded::<_, MistLayer, MAX_MIST>")] mist: Vec<MistLayer>,
    #[serde(default, deserialize_with = "bounded::<_, CloudLayer, MAX_CLOUDS>")] layers: Vec<CloudLayer>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    total_cover: Option<f32>,
    #[serde(default, rename = "windEN")] wind_en: [f32; 2],
    /// Integrated horizontal displacement of the shallow mist, in metres.
    #[serde(default, rename = "mistOffsetEN")] mist_offset_en: [f64; 2],
    /// Liquid depth in metres per second.
    #[serde(default)] rain_rate: f32,
    /// Water equivalent in metres per second.
    #[serde(default)] snow_water_rate: f32,
    #[serde(default)] snow_cover: f32,
});

impl Default for Medium {
    fn default() -> Self {
        Self {
            quality: WeatherQuality::Fast,
            extended_range: false,
            cloud_detail: false,
            seed: 0,
            sample_index: 0,
            time_s: 0.,
            reset: false,
            direct: 1.,
            diffuse: 1.,
            air: ClearAir::default(),
            mist: vec![],
            layers: vec![],
            total_cover: None,
            wind_en: [0.; 2],
            mist_offset_en: [0.; 2],
            rain_rate: 0.,
            snow_water_rate: 0.,
            snow_cover: 0.,
        }
    }
}

fn fraction(n: f32) -> bool {
    (0.0..=1.0).contains(&n)
}
fn scale(n: f32) -> bool {
    (0.1..=100_000.).contains(&n)
}

impl Medium {
    pub fn valid(&self) -> bool {
        let a = &self.air;
        let mut bottom = -100_000.;
        let mut largest = 0_f32;
        let mut sum = 0_f32;
        if self.layers.len() > MAX_CLOUDS || self.mist.len() > MAX_MIST {
            return false;
        }
        for (index, l) in self.layers.iter().enumerate() {
            if !(l.base_z >= bottom
                // Add before comparing so a decimal top such as 650.1 m
                // survives conversion of both elevations to float32.
                && l.top_z >= l.base_z + 0.1
                && l.top_z <= 100_000.
                && fraction(l.cover)
                && (0.0..=1000.).contains(&l.tau)
                && fraction(l.erosion)
                && l.g.abs() < 1.
                && l.offset_en.iter().all(|v| v.abs() <= 1e12))
                || (index != 0 && l.kind == CloudKind::Cumulus)
                || (l.kind == CloudKind::Closed && l.cover != 1.)
            {
                return false;
            }
            bottom = l.top_z;
            largest = largest.max(l.cover);
            sum += l.cover;
        }
        self.total_cover.is_none_or(|v| fraction(v) && v >= largest && v <= sum + f32::EPSILON)
            && self.mist.iter().all(|m| {
                m.base_z.abs() <= 100_000.
                    && scale(m.scale_m)
                    && (0.0..=10.).contains(&m.sigma_per_m)
                    && fraction(m.haze)
                    && fraction(m.albedo)
                    && m.g.abs() < 1.
            })
            && a.molecular_per_m.into_iter().chain(a.aerosol_per_m).chain(a.absorber_per_m).all(fraction)
            && scale(a.molecular_scale_m)
            && scale(a.aerosol_scale_m)
            && fraction(a.ground_albedo)
            && fraction(a.aerosol_albedo)
            && (100_000.0..=1e8).contains(&a.planet_radius_m)
            && a.origin_altitude_m.abs() <= 100_000.
            && [a.solar_scale, self.direct, self.diffuse].into_iter().all(|v| (0.0..=16.).contains(&v))
            && self.wind_en.iter().all(|v| v.abs() <= 500.)
            && self.mist_offset_en.iter().all(|v| v.abs() <= 1e12)
            && (0.0..=1e12).contains(&self.time_s)
            && [self.rain_rate, self.snow_water_rate].into_iter().all(|v| (0.0..=0.01).contains(&v))
            && fraction(self.snow_cover)
    }

    /// Keep the established particle and surface response. The medium alone supplies
    /// optical extinction and light, so neither is applied through the V1 atmosphere.
    fn response(&self) -> (f32, f32, f32) {
        let rate = |metres_per_second: f32, scale_per_second: f32| -(-metres_per_second / scale_per_second).exp_m1();
        (
            rate(self.rain_rate, 2.222_222_3e-6),
            rate(self.snow_water_rate, 5.555_556e-7),
            (self.wind_en[0].hypot(self.wind_en[1]) / 20.).min(1.),
        )
    }

    pub(crate) fn apply(&self, e: &mut crate::Environment) {
        let wind;
        (e.rain, e.snow, wind) = self.response();
        e.atmosphere = Some(crate::Atmosphere { fog: 0., sun_scale: 1., snow_cover: self.snow_cover, wind });
    }

    pub(crate) fn matches(&self, e: &crate::Environment) -> bool {
        e.clouds.is_none()
            && e.height_fog.is_none()
            && e.atmosphere.as_ref().is_some_and(|a| {
                a.fog == 0.
                    && a.sun_scale == 1.
                    && a.snow_cover == self.snow_cover
                    && (e.rain, e.snow, a.wind) == self.response()
            })
    }
}
