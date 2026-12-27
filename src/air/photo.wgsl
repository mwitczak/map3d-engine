// Allocate three quarters of the air samples to the first 2048 m. A logarithmic
// tail covers broad haze and detached high layers. Cuts can split a stratum.
fn photoAirIndex(d: f32, budget: f32) -> f32 {
    if (d <= FOG_RANGE) { return floor(budget * 0.75 * sqrt(d / FOG_RANGE)); }
    return floor(budget * (0.75 + 0.25 * log2(min(d, aerialRange()) / FOG_RANGE) / log2(aerialRange() / FOG_RANGE)));
}

// Return premultiplied in-scattering and transmission. A sky endpoint includes
// the radiance beyond the last interval and has no surface contribution.
fn photoPath(start: vec3f, ray: vec3f, d: f32, sky: bool, turn: f32) -> vec4f {
    let sunSteps = select(4u, select(6u, 8u, flight.phase.z >= 64u), flight.phase.z >= 32u);
    let primary = f32(16u * sunSteps);
    let fog = 0.5 * primary;
    var path = PASS_AIR;
    var referenceAir = PASS_AIR;
    var cursor = 0.0;
    var rotation = fract(turn);

    // The contract orders non-overlapping bands by height. Reverse them on
    // descent. The last iteration closes the ray at the surface or sky join.
    for (var j = 0u; j <= 3u; j++) {
        if (path.a < 0.0001 || cursor >= d) { break; }
        let i = select(2u - min(j,2u), j, ray.z >= 0.0);
        var hit = vec2f(0);
        var volume = false;
        var limit = d;
        if (j < 3u) {
            hit = cloudInterval(start, ray, d, i);
            if (hit.y <= hit.x) { continue; }
            volume = i == 0u && wx.flags.y > 0.0;
            limit = select(0.5 * (hit.x + hit.y), hit.y, volume);
        } else if (sky) {
            // The spherical sky table supplies clear air past the last medium.
            limit = min(d, max(cursor, aerialRange()));
        }

        // Entering the low volume and reaching each mist cutoff makes at most four pieces.
        for (var piece = 0u; piece < 4u; piece++) {
            if (cursor >= limit || path.a < 0.0001) { break; }
            let inside = volume && cursor >= hit.x;
            var end = limit;
            if (volume && !inside) { end = min(end, hit.x); }
            if (cursor < FOG_RANGE) { end = min(end, FOG_RANGE); }
            if (cursor < aerialRange()) { end = min(end, aerialRange()); }

            var steps = photoAirIndex(end, fog) - photoAirIndex(cursor, fog);
            if (inside) {
                let fractions = (vec2f(cursor,end)-hit.x) / (hit.y-hit.x);
                let prefix = floor(clamp(fractions,vec2f(0),vec2f(1))*primary+0.5);
                steps = prefix.y - prefix.x;
            }
            let n = u32(clamp(steps, 1.0, primary));
            var previous = cursor;
            for (var k = 1u; k <= n; k++) {
                let u = f32(k)/f32(n);
                var next = end;
                if (k < n) {
                    if (inside) {
                        next = mix(cursor, end, u);
                    } else if (end <= FOG_RANGE) {
                        let root = mix(sqrt(cursor), sqrt(end), u);
                        next = root * root;
                    } else {
                        next = exp2(mix(log2(cursor), log2(end), u));
                    }
                }
                let ds = next - previous;
                let origin = start + ray * previous;
                let clear = clearInterval(origin, ray, ds);
                var cloud = vec4f(0);
                if (inside) {
                    let p = origin + ray * (ds * rotation);
                    let tau = cloudDensity(p, ds) * ds;
                    if (tau > 0.0) { cloud = vec4f(cloudLight(p,ray,sunSteps)*tau, tau); }
                }
                let stepAir = mixedMedium(origin, ray, ds, clear, cloud, fract(rotation+0.381966));
                path = thenPath(path, stepAir);
                if (sky) { referenceAir = thenPath(referenceAir, clear); }
                if (path.a < 0.0001) { break; }
                previous = next;
                rotation = fract(rotation + 0.754877666);
            }
            cursor = end;
        }
        if (j < 3u && !volume && path.a >= 0.0001) {
            path = thenPath(path, sheetOptics(start, ray, d, i));
        }
    }

    if (!sky) { return path; }
    // Remove the already integrated clear foreground before applying local
    // attenuation. Keep the ratio bounded near an opaque segment.
    let clear = clearSky(ray);
    let remaining = max(vec3f(0), clear.rgb - referenceAir.rgb);
    let transmission = min(1.0, path.a / max(referenceAir.a, 0.00001));
    return vec4f(path.rgb + transmission * remaining, transmission * clear.a);
}

struct PhotoRay {
    start: vec3f,
    ray: vec3f,
    lengthM: f32,
}

// An oblique near plane replaces the clip z row. Solve clip.z / clip.w
// along the reflected ray instead of linearizing as a perspective depth.
// The virtual eye to plane segment is never part of the reflected medium.
fn photoRay(pixel: vec2f, depth: f32) -> PhotoRay {
    if (view.extra.w == 0.0) {
        let direction = pathRay(pixel / vec2f(flight.size.xy));
        let ray = normalize(direction);
        let d = select(hitZ(depth) * length(direction), horizonDistance(ray), depth >= 1.0);
        return PhotoRay(wx.eye.xyz, ray, d);
    }
    let uv = pixel * view.weather.drift.xy * 0.5;
    let ray = normalize(pathRay(uv)) * vec3f(1,1,-1);
    let entry = (view.volume.y - view.eye.z) / max(ray.z, 1e-7);
    if (ray.z <= 0.0 || entry <= 0.0 || entry >= FULL_SKY) {
        return PhotoRay(view.eye.xyz, ray, 0.0);
    }
    let start = view.eye.xyz + ray * entry;
    if (depth >= 1.0) { return PhotoRay(start, ray, FULL_SKY); }
    let a = view.vp * vec4f(start, 1.0);
    let b = view.vp * vec4f(ray, 0.0);
    let lengthM = (depth * a.w - a.z) / max(b.z - depth * b.w, 1e-8);
    return PhotoRay(start, ray, clamp(lengthM, 0.0, FULL_SKY));
}

fn photoOverlay(clip: vec4f) -> vec4f {
    let path = photoRay(clip.xy,clip.z);
    return photoPath(path.start,path.ray,path.lengthM,false,fract(grain(clip.xy)+flight.drift.z));
}

@fragment fn resolvePhoto(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let pixel = vec2i(pos.xy);
    let depth = textureLoad(hitDepth, pixel, 0);
    let segment = photoRay(pos.xy,depth);
    let mirror = view.extra.w > 0.0;
    if (mirror && segment.lengthM == 0.0) { return vec4f(0); }
    let sky = depth >= 1.0;
    let turn = fract(grain(pos.xy) + flight.drift.z);
    let path = photoPath(segment.start,segment.ray,segment.lengthM,sky,turn);
    var color = path.rgb;
    if (!sky) {
        var surface = textureLoad(litImage, pixel, 0).rgb;
        if (!mirror) { surface *= airContact(pixel, depth); }
        color += path.a * surface;
    }
    // Range from the plane in kilometres. -1 is sky and 0 is no usable hit.
    let range = select(segment.lengthM * 0.001, -1.0, sky);
    return vec4f(color, select(select(0.0, path.a, sky), range, mirror));
}
