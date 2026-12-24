struct Part {
    origin: vec4f,
    orientation: vec4f,
    scale: vec4f,
    center: vec4f,
    size: vec4f,
    color: vec4f,
}

@group(0) @binding(0) var<uniform> frame: array<vec4f, {{frameLanes}}>;
@group(0) @binding(1) var<storage, read_write> pool: array<Part>;
@group(0) @binding(2) var<storage, read> geometry: array<Part>;
@group(0) @binding(3) var entities: texture_2d<f32>;

const groupSize = {{instancesPerRow}}u;

@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
    if id.x >= u32(frame[1].x) || id.x / groupSize >= u32(frame[6].y) {
        return;
    }
    let row = i32(id.x / groupSize);
    pool[id.x] = Part(
        textureLoad(entities, vec2i({{column_origin}}, row), 0),
        textureLoad(entities, vec2i({{column_orientation}}, row), 0),
        textureLoad(entities, vec2i({{column_scale}}, row), 0),
        textureLoad(entities, vec2i({{column_center}}, row), 0),
        textureLoad(entities, vec2i({{column_size}}, row), 0),
        textureLoad(entities, vec2i({{column_color}}, row), 0)
    );
}

fn rotate(q: vec4f, v: vec3f) -> vec3f {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

fn project(point: vec3f) -> vec4f {
    var eye = frame[{{uniform_eye}}].xyz;
    let aim = frame[{{uniform_aim}}].xyz - eye;
    var forward = normalize(select(vec3f(0, 0, 1), aim, length(aim) > 0.00001));
    var right = normalize(cross(select(vec3f(0, 1, 0), vec3f(0, 0, 1), abs(forward.y) > 0.999), forward));
    var up = cross(forward, right);
    var aspect = frame[0].x / frame[0].y;
    var slope = tan(radians(clamp(frame[{{uniform_fov}}].x, 1.0, 175.0)) * 0.5);
    var offset = 0.0;
    if frame[5].w > 0.0 {
        eye = frame[2].xyz;
        right = frame[3].xyz;
        up = frame[4].xyz;
        forward = frame[5].xyz;
        slope = frame[2].w;
        offset = -frame[3].w;
        aspect = -frame[4].w / frame[5].w;
    }
    let relative = point - eye;
    let depth = dot(relative, forward);
    let halfHeight = slope * depth + offset;
    let clipZ = (depth - 0.01) * (slope * 1000.0 + offset) / 999.99;
    return vec4f(dot(relative, right) / aspect, dot(relative, up), clipZ, halfHeight);
}

struct Vertex {
    @builtin(position) clip: vec4f,
    @location(0) color: vec4f,
}

fn emptyVertex() -> Vertex {
    return Vertex(vec4f(0, 0, 0, 1), vec4f(0));
}

@vertex
fn vertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) index: u32) -> Vertex {
    if index % groupSize == 0u {
        if index != 0u || corner >= 3u || frame[{{uniform_backgroundEnabled}}].x < 0.5 {
            return emptyVertex();
        }
        let background = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
        let p = background[corner];
        let tint = mix(frame[{{uniform_horizon}}].rgb, frame[{{uniform_sky}}].rgb, (p.y + 1.0) * 0.5);
        let color = select(tint, vec3f(1.0), frame[6].x == 0.0);
        return Vertex(vec4f(p, 0.999999, 1), vec4f(color, 1));
    }
    if index / groupSize >= u32(frame[6].y) { return emptyVertex(); }
    let points = array<vec3f, 8>(
        vec3f(-0.5, -0.5, -0.5), vec3f(0.5, -0.5, -0.5), vec3f(0.5, 0.5, -0.5), vec3f(-0.5, 0.5, -0.5),
        vec3f(-0.5, -0.5, 0.5), vec3f(0.5, -0.5, 0.5), vec3f(0.5, 0.5, 0.5), vec3f(-0.5, 0.5, 0.5)
    );
    let triangles = array<u32, 36>(
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
        0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
        0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2
    );
    let normals = array<vec3f, 6>(
        vec3f(0, 0, -1), vec3f(0, 0, 1), vec3f(-1, 0, 0),
        vec3f(1, 0, 0), vec3f(0, -1, 0), vec3f(0, 1, 0)
    );
    let part = geometry[index];
    let local = (part.center.xyz + points[triangles[corner]] * part.size.xyz) * part.scale.x;
    let clip = project(part.origin.xyz + rotate(part.orientation, local));
    let normal = rotate(part.orientation, normals[corner / 6u]);
    let lighting = 0.45 + 0.55 * max(0.0, dot(normal, normalize(vec3f(-0.4, 0.8, -0.4))));
    return Vertex(clip, vec4f(part.color.rgb * lighting, part.color.a));
}

@fragment
fn pixel(vertex: Vertex) -> @location(0) vec4f {
    if frame[6].x == 0.0 {
        return vec4f(vec3f(vertex.clip.z), vertex.color.a);
    }
    return vertex.color;
}
