// The feet of trunks, posts and shrubs from straight above.

/// The middle of the map, then half its width in metres.
@group(0) @binding(0) var<uniform> place: vec4f;

struct Foot {
    @builtin(position) clip: vec4f,
    /// Metres from the middle of the foot, along its sides.
    @location(0) offset: vec2f,
    @location(1) @interpolate(flat) half: vec3f,
    @location(2) @interpolate(flat) reach: f32,
    @location(3) @interpolate(flat) strength: f32,
    @location(4) @interpolate(flat) up: f32,
}

/// `shape` holds half the sides of a box and the radius of its round edge, `turn` its direction and how dense it is.
@vertex fn vsFoot(@builtin(vertex_index) corner: u32, @location(0) at: vec3f, @location(1) shape: vec3f, @location(2) turn: vec3f) -> Foot {
    // A wider foot hides the sky from ground farther away.
    let girth = min(shape.x, shape.y) + shape.z;
    let reach = clamp(4.0 * girth, 0.45, 1.8);
    let side = vec2f(f32(corner & 1u), f32(corner >> 1u)) * 2.0 - vec2f(1);
    let local = side * (shape.xy + shape.z + reach + 0.4);
    let world = at.xy + vec2f(local.x * turn.x - local.y * turn.y, local.x * turn.y + local.y * turn.x);
    return Foot(vec4f((world - place.xy) / place.w, 0, 1), local, shape, reach, turn.z, at.z - place.z);
}

@fragment fn shadeFoot(f: Foot) -> @location(0) vec4f {
    let away = max(0.0, length(max(abs(f.offset) - f.half.xy, vec2f(0))) - f.half.z);
    // The map keeps the greatest height, so a foot must not raise the ground beyond its reach.
    if (away >= f.reach) { discard; }
    let girth = min(f.half.x, f.half.y) + f.half.z;
    // The part of the sky that an upright round body hides, faded out at the reach of the foot.
    let hidden = asin(girth / (girth + away)) / 1.5707963;
    let edge = 1.0 - away / f.reach;
    return vec4f(f.strength * hidden * edge * (2.0 - edge), f.up, 0, 0);
}
