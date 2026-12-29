struct Weather {
    surface: vec4f,
    fog: vec4f,
    drift: vec4f,
    field: vec4u,
    layer: vec4f,
    seasons: vec4f,
}
struct View {
    vp: mat4x4f,
    lightVP: mat4x4f,
    eye: vec4f,
    sun: vec4f,
    lens: vec4f,
    cutaway: vec4f,
    direct: vec4f,
    ambient: vec4f,
    lightGrid: vec4f,
    weather: Weather,
    photo: vec4f,
    effects: vec4f,
    display: vec4f,
    extra: vec4f,
    look: vec4f,
    volume: vec4f,
    air: vec4f,
    nearVP: mat4x4f,
    spotVP: mat4x4f,
    nearSun: vec4f,
    spotShadow: vec4f,
    shelterVP: mat4x4f,
    groundVP: mat4x4f,
    ground: vec4f,
    shelter: vec4f,
    bokeh: vec4f,
    grade: vec4f,
    roots: vec4f,
    wallLight: array<vec4f, 2>,
    veil: vec4f,
    disc: vec4f,
    pathInfo: vec4f,
    pathBounds: vec4f,
    pathPoints: array<vec4f, 9>,
    city: vec4f,
    streetGrid: vec4f,
    cityMap: vec4f,
    upward: vec4f,
}
@group(0) @binding(0) var<uniform> view: View;

const REVERSED_DEPTH: bool = false;

fn reversedDepth() -> bool {
    return REVERSED_DEPTH && view.extra.w == 0.0;
}

fn skyDepth() -> f32 {
    return select(1.0, 0.0, reversedDepth());
}

fn cameraSky(d: f32) -> bool {
    return select(d >= 1.0, d <= 0.0, reversedDepth());
}

fn cameraAhead(z: f32, d: f32) -> bool {
    return select(z <= d, z >= d, reversedDepth());
}

fn cameraDivisor(d: f32) -> f32 {
    return view.lens.x + select(1.0 - d, d, reversedDepth()) * (view.lens.y - view.lens.x);
}

fn cameraDistance(d: f32) -> f32 {
    return view.lens.x * view.lens.y / cameraDivisor(d);
}
