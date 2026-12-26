// Appended to indirect.wgsl with gi_probes.wgsl, for frames with light probes.

/// Place in the world of a visible surface. `turn` leads from its coordinates in the image to the world.
fn placeInWorld(p: vec2i, z: f32, turn: mat3x3f) -> vec3f { return view.eye.xyz + turn * place(p, z); }

fn turnToWorld() -> mat3x3f {
    let rows = transpose(view.vp);
    let shift = view.spotShadow.yz;
    return mat3x3f(normalize(rows[0].xyz + shift.x * rows[3].xyz),
        -normalize(rows[1].xyz + shift.y * rows[3].xyz), rows[3].xyz);
}

/// The even light on a surface that faces `n` in the image.
fn fillAt(p: vec2i, z: f32, n: vec3f, up: f32) -> vec3f {
    let turn = turnToWorld();
    return probeFill(placeInWorld(p, z, turn), turn * n, fill(up));
}

/// The same for a pixel that several surfaces share. Only their mean slope is known.
fn fillAcross(p: vec2i, up: f32) -> vec3f {
    let z = distanceAt(p);
    if (z == 0.0) { return fill(up); }
    return probeFill(placeInWorld(p, z, turnToWorld()), vec3f(0, 0, 2.0 * up - 1.0), fill(up));
}
