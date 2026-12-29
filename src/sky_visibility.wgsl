const MATERIAL_SKY = true;

fn skyAlbedo(s: Surface, color: vec3f) -> vec3f {
    return color * (1.0 - f32((s.effect.w >> 16u) & 255u) / 255.0);
}
