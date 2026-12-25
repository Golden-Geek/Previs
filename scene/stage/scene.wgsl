struct Part {
{{partFields}}
}

@group(0) @binding({{binding_frame}}) var<uniform> frame: array<vec4f, {{frameLanes}}>;
@group(0) @binding({{binding_pool}}) var<storage, read_write> pool: array<Part>;
@group(0) @binding({{binding_parts}}) var<storage, read> geometry: array<Part>;
@group(0) @binding({{binding_rows}}) var entities: texture_2d<f32>;
@group(0) @binding({{binding_backgroundImage}}) var backgroundImage: texture_2d<f32>;

const groupSize = {{instancesPerRow}}u;
const radialSegments = {{radialSegments}}u;
const hemisphereSteps = {{hemisphereSteps}}u;
const roundFaceSteps = {{roundFaceSteps}}u;
const tau = 6.28318530718;
const pi = 3.14159265359;
const epsilon = 0.000001;
const nearMeters: f32 = {{nearMeters}};
const farMeters: f32 = {{farMeters}};
const keyLight = vec3f(-0.4, 0.8, -0.4);
const partRole = 0u;
const backgroundRole = 1u;
const groundRole = 2u;
const shadowRole = 3u;
const quad = array<vec2u, 6>(vec2u(0, 0), vec2u(1, 0), vec2u(1, 1),
                            vec2u(0, 0), vec2u(1, 1), vec2u(0, 1));

fn backgroundVisible() -> bool {
    return frame[{{uniform_backgroundEnabled}}].x > 0.5
        && frame[{{uniform_backgroundKind}}].x != {{background_clear}}.0;
}

@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
    if id.x >= u32(frame[{{register_procedure}}].x) || id.x / groupSize >= u32(frame[{{register_view}}].y) {
        return;
    }
    let row = i32(id.x / groupSize);
    pool[id.x] = Part(
{{partEncoder}}
    );
}

fn rotate(q: vec4f, v: vec3f) -> vec3f {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

struct Camera {
    eye: vec3f,
    right: vec3f,
    up: vec3f,
    forward: vec3f,
    aspect: f32,
    slope: f32,
    offset: f32,
    metersPerUnit: f32,
    near: f32,
    far: f32,
}

fn camera() -> Camera {
    var eye = frame[{{uniform_eye}}].xyz;
    let aim = frame[{{uniform_aim}}].xyz - eye;
    var forward = normalize(select(vec3f(0, 0, 1), aim, length(aim) > 0.00001));
    var right = normalize(cross(select(vec3f(0, 1, 0), vec3f(0, 0, 1), abs(forward.y) > 0.999), forward));
    var up = cross(forward, right);
    var aspect = frame[{{register_extent}}].x / frame[{{register_extent}}].y;
    var slope = tan(radians(clamp(frame[{{uniform_fov}}].x, 1.0, 175.0)) * 0.5);
    var offset = 0.0;
    if frame[{{register_forward}}].w > 0.0 {
        eye = frame[{{register_projectionEye}}].xyz;
        right = frame[{{register_right}}].xyz;
        up = frame[{{register_up}}].xyz;
        forward = frame[{{register_forward}}].xyz;
        slope = frame[{{register_projectionEye}}].w;
        offset = -frame[{{register_right}}].w;
        aspect = -frame[{{register_up}}].w / frame[{{register_forward}}].w;
    }
    let metersPerUnit = frame[{{uniform_metersPerUnit}}].x;
    return Camera(eye, right, up, forward, aspect, slope, offset,
        metersPerUnit, nearMeters / metersPerUnit, farMeters / metersPerUnit);
}

fn project(view: Camera, point: vec3f) -> vec4f {
    let relative = point - view.eye;
    let depth = dot(relative, view.forward);
    let halfHeight = view.slope * depth + view.offset;
    let clipZ = (depth - view.near) * (view.slope * view.far + view.offset) / (view.far - view.near);
    return vec4f(dot(relative, view.right) / view.aspect, dot(relative, view.up), clipZ, halfHeight);
}

struct Vertex {
    @builtin(position) clip: vec4f,
    @location(0) color: vec4f,
    @location(1) world: vec3f,
    @location(2) @interpolate(flat) role: u32,
}

fn emptyVertex() -> Vertex {
    return Vertex(vec4f(0, 0, 0, 1), vec4f(0), vec3f(0), partRole);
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
fn vertex(@builtin(vertex_index) vertexId: u32, @builtin(instance_index) index: u32) -> Vertex {
    let backdropTriangle = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
    if resolving() {
        return Vertex(vec4f(backdropTriangle[vertexId], 0, 1), vec4f(0), vec3f(0), backgroundRole);
    }
    let slot = index % groupSize;
    let view = camera();
    let groundHeight = frame[{{uniform_groundHeight}}].x;
    let groundEnabled = frame[{{uniform_groundEnabled}}].x > 0.5;
    let gridEnabled = frame[{{uniform_gridEnabled}}].x > 0.5;
    // The host dispatches one group for an empty world. The leading triangle
    // and quad are independent of the number and order of drawable rows.
    if vertexId < {{environmentVertices}}u {
        if index != 0u { return emptyVertex(); }
        if vertexId < {{backgroundVertices}}u {
            if backgroundVisible() || frame[{{uniform_horizonEnabled}}].x > 0.5 {
                return Vertex(vec4f(backdropTriangle[vertexId], 0.999999, 1), vec4f(0), vec3f(0), backgroundRole);
            }
            return emptyVertex();
        }
        if !groundEnabled && !gridEnabled { return emptyVertex(); }
        // Cover the camera frustum out to its far plane, including wide views.
        let halfSpan = view.far + (1.0 + abs(view.aspect)) * (abs(view.slope) * view.far + abs(view.offset));
        let p = view.eye.xz + halfSpan * (2.0 * vec2f(quad[vertexId - {{backgroundVertices}}u]) - vec2f(1));
        let point = vec3f(p.x, groundHeight, p.y);
        return Vertex(project(view, point), vec4f(0), point, groundRole);
    }
    if index / groupSize >= u32(frame[{{register_view}}].y) { return emptyVertex(); }
    let corner = vertexId - {{environmentVertices}}u;
    let part = geometry[index];
    let shadow = slot == {{draw_shadow}}u;
    if shadow && (depthView() || !groundEnabled || view.eye.y <= groundHeight
        || frame[{{uniform_shadowsEnabled}}].x < 0.5 || part.castsShadow.x < 0.5) {
        return emptyVertex();
    }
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
    let point = part.origin.xyz + rotate(part.orientation, local);
    if shadow {
        let height = point.y - groundHeight;
        let p = point.xz - keyLight.xz / keyLight.y * max(height, 0.0);
        let projected = vec3f(p.x, groundHeight, p.y);
        var clip = project(view, projected);
        clip.z -= 0.000002 * clip.w;
        return Vertex(clip, vec4f(height, 0, 0, 0), projected, shadowRole);
    }
    let clip = project(view, point);
    let normal = rotate(part.orientation, mesh.normal);
    var tint = part.color.rgb;
    if frame[{{uniform_lightingEnabled}}].x > 0.5 {
        let ambient = frame[{{uniform_ambient}}].rgb;
        let intensity = max(frame[{{uniform_lightIntensity}}].x, 0.0);
        let diffuse = max(0.0, dot(normal, normalize(keyLight)));
        tint *= 0.45 * ambient + vec3f(0.55 * diffuse * intensity);
    }
    return Vertex(clip, vec4f(tint, part.color.a), point, partRole);
}

fn withFog(color: vec3f, distance: f32) -> vec3f {
    let density = max(frame[{{uniform_fogDensity}}].x, 0.0);
    let amount = select(0.0, 1.0 - exp(-distance * density), frame[{{uniform_fogEnabled}}].x > 0.5);
    return mix(color, frame[{{uniform_fogColor}}].rgb, amount);
}

fn premultiplied(color: vec4f) -> vec4f {
    return vec4f(color.rgb * color.a, color.a);
}

fn backdrop(pixel: vec2f) -> vec4f {
    let size = vec2f(textureDimensions(backgroundImage));
    let outputSize = frame[{{register_extent}}].xy;
    let ratios = outputSize / size;
    let scale = max(ratios.x, ratios.y);
    let point = (pixel - outputSize * 0.5) / scale + size * 0.5 - 0.5;
    let low = vec2i(floor(point));
    let last = vec2i(size) - 1;
    let a = clamp(low, vec2i(0), last);
    let b = clamp(low + 1, vec2i(0), last);
    let blend = fract(point);
    let top = mix(textureLoad(backgroundImage, a, 0),
        textureLoad(backgroundImage, vec2i(b.x, a.y), 0), blend.x);
    let bottom = mix(textureLoad(backgroundImage, vec2i(a.x, b.y), 0),
        textureLoad(backgroundImage, b, 0), blend.x);
    return mix(top, bottom, blend.y);
}

@fragment
fn pixel(vertex: Vertex) -> @location(0) vec4f {
    if resolving() { return resolveLens(vertex.clip.xy); }
    let view = camera();
    let ndc = (vertex.clip.xy / frame[{{register_extent}}].xy * 2.0 - vec2f(1.0)) * vec2f(1, -1);
    let rayY = view.forward.y + view.slope * (view.up.y * ndc.y + view.right.y * ndc.x * view.aspect);
    let horizonSlope = view.slope * length(vec2f(view.right.y * view.aspect, view.up.y));
    let horizonWidth = max(max(fwidth(rayY) * 1.4, horizonSlope * 0.016), epsilon);
    let grid = vertex.world.xz / max(frame[{{uniform_gridSpacing}}].x, epsilon);
    let width = max(fwidth(grid), vec2f(epsilon));
    let distanceToLine = abs(fract(grid + 0.5) - 0.5);
    let axisCoverage = vec2f(1) - smoothstep(vec2f(0), width * 0.85, distanceToLine);
    let gridCoverage = max(axisCoverage.x, axisCoverage.y) * (1.0 - smoothstep(0.2, 0.5, max(width.x, width.y)));
    if vertex.role == backgroundRole {
        var sky = vec4f(0);
        if backgroundVisible() {
            sky = premultiplied(mix(frame[{{uniform_backgroundBottom}}], frame[{{uniform_sky}}], ndc.y * 0.5 + 0.5));
            if frame[{{uniform_backgroundKind}}].x == {{background_texture}}.0 {
                let picture = backdrop(vertex.clip.xy);
                sky = picture + sky * (1.0 - picture.a);
            }
        }
        if frame[{{uniform_horizonEnabled}}].x > 0.5 && view.slope > epsilon {
            let line = 0.72 * (1.0 - smoothstep(0.0, horizonWidth, abs(rayY)));
            sky = vec4f(vec3f(line), line) + sky * (1.0 - line);
        }
        if sky.a <= 0.0 { discard; }
        if depthView() { return vec4f(vec3f(vertex.clip.z) * sky.a, sky.a); }
        return lensInput(sky, farMeters);
    }
    var color = vertex.color;
    if vertex.role == groundRole || vertex.role == shadowRole {
        let groundEnabled = frame[{{uniform_groundEnabled}}].x > 0.5;
        let gridEnabled = frame[{{uniform_gridEnabled}}].x > 0.5;
        let line = select(0.0, gridCoverage, gridEnabled);
        let base = frame[{{uniform_groundColor}}];
        color = vec4f(mix(base.rgb, vec3f(0.65), line * 0.65), base.a);
        if !groundEnabled { color = vec4f(0.65, 0.65, 0.65, line); }
        if vertex.role == shadowRole {
            if vertex.color.x <= epsilon { discard; }
            color = vec4f(color.rgb * 0.42, color.a);
        }
        if color.a <= 0.001 { discard; }
    }
    if depthView() {
        return premultiplied(vec4f(vec3f(vertex.clip.z), color.a));
    }
    let distanceMeters = distance(view.eye, vertex.world) * view.metersPerUnit;
    let depthMeters = dot(vertex.world - view.eye, view.forward) * view.metersPerUnit;
    return lensInput(premultiplied(vec4f(withFog(color.rgb, distanceMeters), color.a)), depthMeters);
}
