const MATERIAL_ATLAS = true;

@group(0) @binding(69) var finishAtlas: texture_2d_array<f32>;
@group(0) @binding(70) var atlasSampler: sampler;

fn atlasColor(s: Surface, area: Footprint, base: vec3f) -> vec3f {
    let layer = s.effect.w >> 24u;
    if (layer == 0u) { return base; }
    let paint = textureSampleGrad(finishAtlas, atlasSampler, s.uv, i32(layer - 1u), area.across, area.down);
    return base * (1.0 - paint.a) + s.color * paint.rgb;
}
