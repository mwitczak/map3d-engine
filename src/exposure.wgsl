struct Meter {
    /// Lowest and highest measured brightness in stops, then the share of dark and bright pixels to skip up to.
    range: vec4f,
    /// Wanted brightness in stops, the limits of the correction and how much of the way to go in this frame.
    aim: vec4f,
}
@group(0) @binding(0) var<uniform> meter: Meter;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> bins: array<atomic<u32>, 256>;
/// The correction in stops: a first follower in X, the one in use in Y.
@group(0) @binding(3) var<storage, read_write> correction: vec4f;

const BINS = 256;
const STRIDE = 4u;
/// A sudden change pulls at most this hard, in stops. A flash of light is over before it adds up.
const PULL = 1.5;

@compute @workgroup_size(8, 8) fn measure(@builtin(global_invocation_id) id: vec3u) {
    let at = STRIDE * id.xy + vec2u(STRIDE / 2u);
    if (any(at >= textureDimensions(hdr))) { return; }
    let light = dot(textureLoad(hdr, at, 0).rgb, vec3f(0.2126, 0.7152, 0.0722));
    // Written so that a value that is not a number is left out.
    if (!(light >= 0.0 && light < 65504.0)) { return; }
    let stops = log2(max(light, 1e-9));
    let place = (stops - meter.range.x) / (meter.range.y - meter.range.x);
    atomicAdd(&bins[u32(clamp(place, 0.0, 0.9999) * f32(BINS))], 1u);
}

@compute @workgroup_size(1) fn adapt() {
    var counts: array<f32, BINS>;
    var total = 0.0;
    for (var i = 0; i < BINS; i++) {
        counts[i] = f32(atomicExchange(&bins[i], 0u));
        total += counts[i];
    }
    if (total == 0.0) { return; }
    // The mean of the pixels between two percentiles. Small lamps and their reflections lie above both.
    let low = total * meter.range.z;
    let high = total * meter.range.w;
    var passed = 0.0;
    var sum = 0.0;
    var weight = 0.0;
    for (var i = 0; i < BINS; i++) {
        let inside = max(0.0, min(passed + counts[i], high) - max(passed, low));
        sum += inside * (f32(i) + 0.5);
        weight += inside;
        passed += counts[i];
    }
    let mean = meter.range.x + (meter.range.y - meter.range.x) * sum / max(weight, 1e-6) / f32(BINS);
    let wanted = clamp(meter.aim.x - mean, meter.aim.y, meter.aim.z);
    let step = meter.aim.w;
    if (step >= 1.0) {
        correction = vec4f(wanted, wanted, 0, 0);
        return;
    }
    let first = correction.x + step * clamp(wanted - correction.x, -PULL, PULL);
    let shown = correction.y + step * (first - correction.y);
    correction = vec4f(first, clamp(shown, meter.aim.y, meter.aim.z), 0, 0);
}
