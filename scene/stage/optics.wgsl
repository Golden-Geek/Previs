@group(0) @binding({{binding_resolve}}) var lensSurface: texture_2d<f32>;

const coverageLevels = 127.0;
const blurLevels = 31.0;
const lensCodeBase = 1024u;
const diagonal = 0.70710678;

fn encodeLensCode(code: u32) -> f32 {
    // Positive normal half values are exactly representable in f32. Shift
    // their mantissa and rebase the exponent without requiring shader f16.
    return bitcast<f32>((((code >> 10u) + 112u) << 23u) | ((code & 1023u) << 13u));
}

fn decodeLensCode(alpha: f32) -> u32 {
    let bits = bitcast<u32>(alpha);
    return ((((bits >> 23u) - 112u) << 10u) | ((bits >> 13u) & 1023u)) - lensCodeBase;
}

fn resolving() -> bool {
    return frame[{{register_procedure}}].w == -3.0;
}

fn depthView() -> bool {
    return frame[{{register_view}}].x == {{view_depth}}.0;
}

fn lensInput(color: vec4f, depthMeters: f32) -> vec4f {
    if frame[{{register_view}}].w < 0.5 || frame[{{uniform_defocusAmount}}].x <= 0.0 { return color; }
    let coverage = u32(round(clamp(color.a, 0.0, 1.0) * coverageLevels));
    if coverage == 0u { return vec4f(0); }
    let focus = frame[{{uniform_focusDistance}}].x;
    let coc = clamp(1.0 - focus / max(depthMeters, nearMeters), -1.0, 1.0);
    let blur = u32(round(coc * blurLevels) + blurLevels);
    // The host's private resolve target stores half floats. Use one exact
    // normal half code for 7 coverage bits and 6 signed defocus bits.
    let encoded = encodeLensCode(lensCodeBase + (coverage << 6u) + blur);
    return vec4f(color.rgb * (encoded / color.a), encoded);
}

struct LensSample { color: vec4f, defocus: f32 }

fn lensSample(pixel: vec2i, last: vec2i, offset: vec2f) -> LensSample {
    let value = textureLoad(lensSurface, clamp(pixel + vec2i(round(offset)), vec2i(0), last), 0);
    if value.a <= 0.0 { return LensSample(vec4f(0), 1.0); }
    let code = decodeLensCode(value.a);
    let coverage = f32(code >> 6u) / coverageLevels;
    let defocus = f32(code & 63u) / blurLevels - 1.0;
    return LensSample(vec4f(value.rgb * (coverage / value.a), coverage), defocus);
}

fn defocusTap(pixel: vec2i, last: vec2i, offset: vec2f, center: LensSample) -> vec4f {
    let tap = lensSample(pixel, last, offset);
    // Unlike far detail, a near silhouette must not bleed into this gather.
    let weight = smoothstep(-0.2, 0.0, tap.defocus - center.defocus);
    return mix(center.color, tap.color, weight);
}

fn foregroundTap(pixel: vec2i, last: vec2i, offset: vec2f, radius: f32, defocus: f32) -> vec4f {
    let tap = lensSample(pixel, last, offset);
    let span = length(offset);
    let coverage = smoothstep(span - 0.65, span + 0.65, -tap.defocus * radius);
    let separation = smoothstep(0.06, 0.28, defocus - tap.defocus);
    return tap.color * (coverage * separation);
}

fn resolveLens(position: vec2f) -> vec4f {
    let pixel = vec2i(position);
    let amount = frame[{{uniform_defocusAmount}}].x;
    if amount <= 0.0 { return textureLoad(lensSurface, pixel, 0); }
    let last = vec2i(textureDimensions(lensSurface)) - vec2i(1);
    let center = lensSample(pixel, last, vec2f(0));
    let maxRadius = min(28.0, 0.06 * frame[{{register_extent}}].y) * amount;
    let radius = abs(center.defocus) * maxRadius;
    var color = center.color;
    if radius > 0.5 {
        let axis = 0.78 * radius;
        let angle = diagonal * 0.54 * radius;
        let taps = defocusTap(pixel, last, vec2f( axis, 0), center)
                 + defocusTap(pixel, last, vec2f(-axis, 0), center)
                 + defocusTap(pixel, last, vec2f(0,  axis), center)
                 + defocusTap(pixel, last, vec2f(0, -axis), center)
                 + defocusTap(pixel, last, vec2f( angle,  angle), center)
                 + defocusTap(pixel, last, vec2f(-angle,  angle), center)
                 + defocusTap(pixel, last, vec2f( angle, -angle), center)
                 + defocusTap(pixel, last, vec2f(-angle, -angle), center);
        color = mix(color, (taps + 2.0 * color) * 0.1, smoothstep(0.5, 1.8, radius));
    }
    if maxRadius > 1.0 {
        let axis = max(1.0, 0.28 * maxRadius);
        let angle = diagonal * 0.58 * maxRadius;
        let front = (foregroundTap(pixel, last, vec2f( axis, 0), maxRadius, center.defocus)
                   + foregroundTap(pixel, last, vec2f(-axis, 0), maxRadius, center.defocus)
                   + foregroundTap(pixel, last, vec2f(0,  axis), maxRadius, center.defocus)
                   + foregroundTap(pixel, last, vec2f(0, -axis), maxRadius, center.defocus)
                   + foregroundTap(pixel, last, vec2f( angle,  angle), maxRadius, center.defocus)
                   + foregroundTap(pixel, last, vec2f(-angle,  angle), maxRadius, center.defocus)
                   + foregroundTap(pixel, last, vec2f( angle, -angle), maxRadius, center.defocus)
                   + foregroundTap(pixel, last, vec2f(-angle, -angle), maxRadius, center.defocus)) * 0.125;
        color = front + color * (1.0 - front.a);
    }
    return color;
}
