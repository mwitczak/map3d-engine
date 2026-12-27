use super::{contract::*, random::choose, Program};
use crate::{content_hash, Finish, Material, Source};

pub(super) struct Surface {
    pub primary: bool,
    pub finish: Option<Finish>,
    pub rows: Option<f32>,
    pub weather: [bool; 2],
    pub emissive: bool,
}

pub(super) fn surface(program: &Program, set: &str, hash: u32, bias: i32) -> String {
    let Some(list) = program.rules.palettes.get(set) else { return set.to_owned(); };
    let weight = |w: &Choice| {
        let factor = if w.random_key & 1 == 0 { 2048 + bias } else { 2048 - bias };
        ((w.weight * factor as u32 + 1024) / 2048).max(u32::from(w.weight > 0))
    };
    choose(list, hash, weight).value.clone()
}

fn rgb(names: &Map<[u8; 3]>, value: &str) -> Option<[u8; 3]> {
    if let Some(&v) = names.get(value) { return Some(v); }
    let text = value.strip_prefix('#')?;
    if !text.is_ascii() || !matches!(text.len(), 3 | 6) { return None; }
    let step = text.len() / 3;
    let mut result = [0; 3];
    for (i, c) in result.iter_mut().enumerate() {
        let byte = u8::from_str_radix(&text[i * step..(i + 1) * step], 16).ok()?;
        *c = if step == 1 { byte * 17 } else { byte };
    }
    Some(result)
}

#[derive(Default)]
pub(super) struct Bank {
    materials: Map<Material>,
    finishes: Map<Finish>,
    rows: Map<f32>,
    wet: Vec<String>,
    snow: Vec<String>,
}

impl Bank {
    pub fn color(&mut self, p: &Program, limit: u32, material: String, color: &Option<TextFact>, reasons: &mut Vec<String>) -> String {
        let Some(fact) = color.as_ref().filter(|v| v.origin.confirmed()) else { return material; };
        let Some(target) = rgb(&p.rules.color_names, &fact.value) else {
            reasons.push("color.unsupported".into());
            return material;
        };
        let original = &p.materials[&material];
        let surface = &p.surfaces[&material];
        if surface.emissive {
            reasons.push("color.emissive".into());
            return material;
        }
        let distance = |m: &Material| m.color.iter().zip(target).map(|(x, y)| {
            let d = (x * 255.).round().clamp(0., 255.) as i32 - i32::from(y);
            d * d
        }).sum::<i32>();
        let [r, g, b] = target;
        let name = format!("mapped.{material}.{r:02x}{g:02x}{b:02x}");
        // A vehicle, sign or vegetation pack must not become a facade
        // palette just because one of its colours happens to be closer.
        let (key, nearest) = p.materials.iter().filter(|(k, m)| {
            let other = &p.surfaces[*k];
            **k == material || other.primary && !other.emissive && other.finish == surface.finish
                && other.weather == surface.weather && other.rows == surface.rows && m.metallic == original.metallic
        }).min_by_key(|(k, m)| (distance(m), **k != material, (m.roughness - original.roughness).abs().to_bits(),
            m.color.map(f32::to_bits), m.roughness.to_bits())).expect("resolved material");
        if distance(nearest) == 0 && (limit == 0 || nearest.roughness == original.roughness) { return key.clone(); }
        if self.materials.contains_key(&name) { return name; }
        if self.materials.len() >= limit as usize || p.materials.contains_key(&name) {
            reasons.push(format!("color.quantized:{}", fact.value));
            return key.clone();
        }
        let mut m = original.clone();
        m.color = target.map(|n| f32::from(n) / 255.);
        self.materials.insert(name.clone(), m);
        if let Some(f) = surface.finish { self.finishes.insert(name.clone(), f); }
        if let Some(angle) = surface.rows { self.rows.insert(name.clone(), angle); }
        let [wet, snow] = surface.weather;
        if wet { self.wet.push(name.clone()); }
        if snow { self.snow.push(name.clone()); }
        name
    }

    pub fn finish(self) -> Option<Source> {
        if self.materials.is_empty() { return None; }
        let text = serde_json::json!({
            "format": 1, "id": "mapped.building-colors", "version": "1.0.0",
            "materials": self.materials, "finishes": self.finishes, "rows": self.rows, "models": {},
            "weather": { "wet": self.wet, "snow": self.snow }
        }).to_string();
        Some(Source { sha256: content_hash(&text), text, priority: 2 })
    }
}
