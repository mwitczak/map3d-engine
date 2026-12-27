struct WaveField {
    // Unit downwind vector, U10 in m/s and significant height.
    wind: vec4f,
    // Side lengths of the tiles in metres.
    span: vec4f,
    // Angular frequency and wavelength at the peak, horizontal gain and unresolved slope variance.
    shape: vec4f,
}
struct OceanData {
    waves: array<WaveField, 2>,
    // Level, reciprocal of twice the radius, fine sampling switch and time.
    surface: vec4f,
    // Origin and inverse column step of the coastal grid.
    grid: vec4f,
    water: vec4f,
    // RGB extinction per metre and the size of the capillary tile.
    loss: vec4f,
    // Angular count, focus ring, inner length and logarithmic spacing.
    mesh: vec4f,
}
