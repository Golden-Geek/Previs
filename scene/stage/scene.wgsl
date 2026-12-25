struct Part {
    origin: vec4f,
    orientation: vec4f,
    scale: vec4f,
    center: vec4f,
    size: vec4f,
    color: vec4f,
    shape: vec4f,
    radius: vec4f,
    thickness: vec4f,
}

@group(0) @binding(0) var<uniform> frame: array<vec4f, {{frameLanes}}>;
@group(0) @binding(1) var<storage, read_write> pool: array<Part>;
@group(0) @binding(2) var<storage, read> geometry: array<Part>;
@group(0) @binding(3) var entities: texture_2d<f32>;

const groupSize = {{instancesPerRow}}u;
const radialSegments = {{radialSegments}}u;
const hemisphereSteps = {{hemisphereSteps}}u;
const roundFaceSteps = {{roundFaceSteps}}u;
const tau = 6.28318530718;
const pi = 3.14159265359;
const epsilon = 0.000001;
const quad = array<vec2u, 6>(vec2u(0, 0), vec2u(1, 0), vec2u(1, 1),
                            vec2u(0, 0), vec2u(1, 1), vec2u(0, 1));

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
        textureLoad(entities, vec2i({{column_color}}, row), 0),
        textureLoad(entities, vec2i({{column_shape}}, row), 0),
        textureLoad(entities, vec2i({{column_radius}}, row), 0),
        textureLoad(entities, vec2i({{column_thickness}}, row), 0)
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

struct MeshVertex { position: vec3f, normal: vec3f }

fn boxVertex(corner: u32, halfSize: vec3f) -> MeshVertex {
    let points = array<vec3f, 8>(
        vec3f(-1, -1, -1), vec3f(1, -1, -1), vec3f(1, 1, -1), vec3f(-1, 1, -1),
        vec3f(-1, -1, 1), vec3f(1, -1, 1), vec3f(1, 1, 1), vec3f(-1, 1, 1)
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
    return MeshVertex(points[triangles[corner]] * halfSize, normals[corner / 6u]);
}

fn radialVertex(corner: u32, halfSize: vec3f, cone: bool) -> MeshVertex {
    let sides = radialSegments * 6u;
    if corner < sides {
        let uv = quad[corner % 6u];
        let theta = f32(corner / 6u + uv.x) * tau / f32(radialSegments);
        let radial = vec2f(cos(theta), sin(theta));
        let radius = select(1.0, 1.0 - f32(uv.y), cone);
        let p = vec3f(radial.x * radius, 2.0 * f32(uv.y) - 1.0, radial.y * radius) * halfSize;
        let n = vec3f(radial.x, select(0.0, 0.5, cone), radial.y);
        return MeshVertex(p, normalize(n / max(halfSize, vec3f(epsilon))));
    }
    let cap = (corner - sides) / 3u;
    let height = select(-1.0, 1.0, cap >= radialSegments);
    let v = corner % 3u;
    let flip = select(v, 3u - v, height < 0.0 && v != 0u);
    let theta = f32(cap % radialSegments + flip / 2u) * tau / f32(radialSegments);
    let r = select(1.0, 0.0, v == 0u);
    return MeshVertex(vec3f(r * cos(theta), height, r * sin(theta)) * halfSize, vec3f(0, height, 0));
}

fn globeVertex(corner: u32, halfSize: vec3f, capsule: bool) -> MeshVertex {
    let grid = vec2u(corner / 6u % radialSegments, corner / (6u * radialSegments)) + quad[corner % 6u];
    let theta = f32(grid.x) * tau / f32(radialSegments);
    let upper = grid.y > hemisphereSteps;
    var lat = f32(grid.y) * pi / f32(2u * hemisphereSteps) - pi * 0.5;
    if capsule && upper { lat -= pi / f32(2u * hemisphereSteps); }
    let radial = cos(lat);
    let n = vec3f(cos(theta) * radial, sin(lat), sin(theta) * radial);
    var radii = halfSize;
    var offset = 0.0;
    if capsule {
        radii.y = min(halfSize.y, min(halfSize.x, halfSize.z));
        offset = select(-1.0, 1.0, upper) * (halfSize.y - radii.y);
    }
    return MeshVertex(n * radii + vec3f(0, offset, 0), normalize(n / max(radii, vec3f(epsilon))));
}

fn roundedStep(step: u32, halfExtent: f32, radius: f32) -> f32 {
    if step == 0u { return -halfExtent; }
    if step == roundFaceSteps { return halfExtent; }
    let t = f32(step - 1u) / f32(roundFaceSteps - 2u);
    return (2.0 * t - 1.0) * (halfExtent - radius);
}

fn roundedVertex(corner: u32, halfSize: vec3f, requested: f32) -> MeshVertex {
    let span = min(halfSize.x, min(halfSize.y, halfSize.z));
    if span <= epsilon { return boxVertex(corner % 36u, halfSize); }
    let radius = min(select(span * 0.3, requested, requested > 0.0), span);
    let cell = corner / 6u;
    let face = cell / (roundFaceSteps * roundFaceSteps);
    let axis = face / 2u;
    let axes = array<vec3f, 3>(vec3f(1, 0, 0), vec3f(0, 1, 0), vec3f(0, 0, 1));
    let n = axes[axis] * select(-1.0, 1.0, face % 2u == 1u);
    let u = axes[(axis + 1u) % 3u];
    let v = cross(n, u);
    let grid = vec2u(cell % roundFaceSteps, cell / roundFaceSteps % roundFaceSteps) + quad[corner % 6u];
    let p = n * dot(abs(n), halfSize) +
            u * roundedStep(grid.x, dot(abs(u), halfSize), radius) +
            v * roundedStep(grid.y, dot(abs(v), halfSize), radius);
    let core = halfSize - vec3f(radius);
    let base = clamp(p, -core, core);
    let delta = p - base;
    let distance = length(delta);
    let normal = select(n, delta / max(distance, epsilon), distance > epsilon);
    return MeshVertex(base + radius * normal, normal);
}

fn ringVertex(corner: u32, halfSize: vec3f, requested: f32) -> MeshVertex {
    let span = max(min(halfSize.x, halfSize.z), epsilon);
    let wall = clamp(select(0.35, requested / span, requested > 0.0), 0.002, 0.98);
    let grid = vec2u(corner / 6u % radialSegments, corner / (6u * radialSegments)) + quad[corner % 6u];
    let theta = f32(grid.x) * tau / f32(radialSegments);
    let phi = f32(grid.y) * tau / f32(2u * hemisphereSteps);
    let tube = vec3f(halfSize.x * wall * 0.5, halfSize.y, halfSize.z * wall * 0.5);
    let radial = vec3f(cos(theta), 0, sin(theta));
    let n = radial * cos(phi) + vec3f(0, sin(phi), 0);
    return MeshVertex(radial * (halfSize - tube) + tube * n, normalize(n / max(tube, vec3f(epsilon))));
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
    let part = geometry[index];
    let halfSize = part.size.xyz * 0.5;
    var mesh: MeshVertex;
    switch u32(part.shape.x) {
        case 0u, {{shape_box}}u: {
            if corner >= 36u { return emptyVertex(); }
            mesh = boxVertex(corner, halfSize);
        }
        case {{shape_plane}}u: {
            if halfSize.y > 0.0 {
                if corner >= 36u { return emptyVertex(); }
                mesh = boxVertex(corner, halfSize);
            } else {
                if corner >= 6u { return emptyVertex(); }
                let uv = 2.0 * vec2f(quad[corner]) - vec2f(1);
                mesh = MeshVertex(vec3f(uv.x * halfSize.x, 0, -uv.y * halfSize.z), vec3f(0, 1, 0));
            }
        }
        case {{shape_sphere}}u, {{shape_capsule}}u: {
            let capsule = u32(part.shape.x) == {{shape_capsule}}u;
            let bands = 2u * hemisphereSteps + u32(capsule);
            if corner >= radialSegments * bands * 6u { return emptyVertex(); }
            mesh = globeVertex(corner, halfSize, capsule);
        }
        case {{shape_cylinder}}u, {{shape_cone}}u: {
            let cone = u32(part.shape.x) == {{shape_cone}}u;
            if corner >= radialSegments * (9u + 3u * u32(!cone)) { return emptyVertex(); }
            mesh = radialVertex(corner, halfSize, cone);
        }
        case {{shape_rounded}}u: {
            if corner >= 36u * roundFaceSteps * roundFaceSteps { return emptyVertex(); }
            mesh = roundedVertex(corner, halfSize, part.radius.x);
        }
        case {{shape_ring}}u: {
            if corner >= radialSegments * 2u * hemisphereSteps * 6u { return emptyVertex(); }
            mesh = ringVertex(corner, halfSize, part.thickness.x);
        }
        default: { return emptyVertex(); }
    }
    let local = (part.center.xyz + mesh.position) * part.scale.x;
    let clip = project(part.origin.xyz + rotate(part.orientation, local));
    let normal = rotate(part.orientation, mesh.normal);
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
