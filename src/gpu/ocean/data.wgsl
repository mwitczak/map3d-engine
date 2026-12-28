struct WaveField {
    wind: vec4f,
    span: vec4f,
    shape: vec4f,
    breaking: vec4f,
    foam: vec4f,
}

fn slopeBase(index: u32) -> u32 { return 1u + 6u * index; }

fn crestFoam(crest: vec2f, compression: f32, speed: f32) -> vec3f {
    let breeze = smoothstep(3.5,12.5,speed);
    let gale = smoothstep(11.0,35.0,speed);
    let peak = 0.74 * compression + 0.71 * crest.x + 0.20 * crest.y;
    let threshold = 0.80 - 0.42*breeze - 0.18*gale;
    let cap = smoothstep(threshold, threshold+0.28, peak) * smoothstep(3.0, 7.0, speed);
    let train = smoothstep(threshold-0.18,threshold+0.15,0.25*compression+0.88*crest.y+0.15*crest.x);
    let foam = smoothstep(0.18, 0.61, peak + 0.38 * crest.y);
    return vec3f(max(cap,train*(0.54*breeze+0.32*gale)),train,foam);
}

struct OceanData {
    waves: array<WaveField, 2>,
    surface: vec4f,
    grid: vec4f,
    water: vec4f,
    loss: vec4f,
    mesh: vec4f,
}
