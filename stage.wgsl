// Previs stage. Each row generates one mesh. The first draw also supplies the
// sky and ground, so clearing an object leaves a useful framing reference.
struct Solid {
    center: vec4f, // xyz position, w shape
    angles: vec4f,
    size: vec4f,
    paint: vec4f,
    surface: vec4f, // roughness, emission, visible
    shade: vec4f, // projected shadow center and radius
}
@group(0) @binding(0) var<uniform> frame: array<vec4f,25>;
@group(0) @binding(1) var<storage, read_write> pool: array<Solid>;
@group(0) @binding(2) var<storage, read> geometry: array<Solid>;
@group(0) @binding(3) var rows: texture_2d<f32>;

fn unit(v: vec3f, fallback: vec3f) -> vec3f {
    let n = length(v);
    return select(fallback, v / max(n,0.00001), n > 0.00001);
}

@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
    if id.x >= u32(frame[1].x) { return; }
    let i = i32(id.x);
    let at = textureLoad(rows, vec2i(2,i), 0).xyz;
    let size = max(textureLoad(rows, vec2i(4,i), 0), vec4f(0.01));
    let sun = unit(frame[15].xyz, vec3f(0,1,0));
    let shadow = at.xz - sun.xz * max(at.y,0.0) / max(0.15,sun.y);
    pool[id.x] = Solid(
        vec4f(at,textureLoad(rows,vec2i(1,i),0).x),
        textureLoad(rows,vec2i(3,i),0),
        size,
        textureLoad(rows,vec2i(5,i),0),
        vec4f(textureLoad(rows,vec2i(6,i),0).x,textureLoad(rows,vec2i(7,i),0).x,textureLoad(rows,vec2i(0,i),0).x,0),
        vec4f(shadow, max(size.x,size.z)*0.82, sun.y)
    );
}

struct Camera {
    eye: vec3f,
    right: vec3f,
    up: vec3f,
    forward: vec3f,
    slope: f32,
    offset: f32,
    aspect: f32,
}
fn camera() -> Camera {
    if frame[5].w > 0.0 {
        return Camera(frame[2].xyz,frame[3].xyz,frame[4].xyz,frame[5].xyz,
            frame[2].w,-frame[3].w,-frame[4].w/frame[5].w);
    }
    let eye = frame[7].xyz;
    let forward = unit(frame[8].xyz-eye,vec3f(0,0,1));
    let across = unit(cross(vec3f(0,1,0),forward),vec3f(1,0,0));
    let vertical = cross(forward,across);
    let a = radians(frame[10].x);
    let right = across*cos(a) + vertical*sin(a);
    return Camera(eye,right,cross(forward,right),forward,tan(radians(frame[9].x)*0.5),0,frame[0].x/frame[0].y);
}

fn project(cam: Camera, point: vec3f) -> vec4f {
    let relative = point - cam.eye;
    let z = dot(relative,cam.forward);
    let w = cam.slope*z + cam.offset;
    return vec4f(dot(relative,cam.right)/cam.aspect, dot(relative,cam.up),
        (z - 0.02)*(cam.slope*2000.0+cam.offset)/1999.98, w);
}

fn rotation(degrees_xyz: vec3f) -> mat3x3f {
    let angle = radians(degrees_xyz*vec3f(-1,-1,1));
    let s = sin(angle);
    let c = cos(angle);
    return mat3x3f(vec3f(c.y*c.z,c.y*s.z,-s.y),
        vec3f(s.x*s.y*c.z-c.x*s.z,s.x*s.y*s.z+c.x*c.z,s.x*c.y),
        vec3f(c.x*s.y*c.z+s.x*s.z,c.x*s.y*s.z-s.x*c.z,c.x*c.y));
}

struct Corner { p: vec3f, n: vec3f }
fn corner(shape: u32, v: u32, uv: vec2f) -> Corner {
    let cell = v/6u;
    if shape == 0u {
        let axis = cell/2u;
        let x = select(vec3f(1,0,0),vec3f(0,1,0),axis==1u);
        let n = select(x,vec3f(0,0,1),axis==2u)*select(-1.0,1.0,cell%2u==1u);
        let right = select(vec3f(1,0,0),vec3f(0,0,1),axis==0u);
        return Corner(0.5*n+(uv.x-0.5)*right+(uv.y-0.5)*cross(n,right), n);
    }
    if shape == 1u {
        let longitude = (f32(cell%20u)+uv.x)*6.2831853/20.0;
        let latitude = ((f32(cell/20u)+uv.y)/12.0-0.5)*3.14159265;
        let sphere = vec3f(cos(longitude)*cos(latitude),sin(latitude),sin(longitude)*cos(latitude));
        return Corner(0.5*sphere,sphere);
    }
    let cone = shape==3u;
    if cell<24u {
        let theta = (f32(cell)+uv.x)*6.2831853/24.0;
        let side = vec3f(cos(theta),0,sin(theta));
        let radius = select(0.5,0.5*(1.0-uv.y),cone);
        return Corner(side*radius+vec3f(0,uv.y-0.5,0),side+vec3f(0,select(0.0,0.5,cone),0));
    }
    let cap = (v-144u)/3u;
    let top = cap>=24u;
    let dir = select(-1.0,1.0,top);
    let phi = f32((cap%24u)+(v%3u)/2u)*6.2831853/24.0;
    let radius = select(0.5,0.0,v%3u==0u);
    return Corner(vec3f(radius*cos(phi),dir*0.5,radius*sin(phi)),vec3f(0,dir,0));
}

struct Output {
    @builtin(position) clip: vec4f,
    @location(0) world: vec3f,
    @location(1) normal: vec3f,
    @location(2) color: vec3f,
    @location(3) style: vec3f, // 0 object, 1 ground, 2 shadow, 3 sky
    @location(4) edge: vec3f,
}
@vertex
fn vertex(@builtin(vertex_index) v: u32, @builtin(instance_index) index: u32) -> Output {
    let cam = camera();
    let solid = geometry[index];
    let quad = array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(0,1),vec2f(0,1),vec2f(1,0),vec2f(1,1));
    let uv = quad[v%6u];
    let blank = vec3f(0);
    if index==0u && v>=1452u && v<1455u {
        let point = array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
        let xy = point[v-1452u];
        let ray = cam.forward+cam.slope*(cam.right*cam.aspect*xy.x+cam.up*xy.y);
        return Output(vec4f(xy,0.999999,1),ray,blank,blank,vec3f(3,0,0),blank);
    }
    if index==0u && v>=1440u && v<1446u {
        let xz = (uv-0.5)*1500.0+cam.eye.xz;
        let ground = vec3f(xz.x,0,xz.y);
        return Output(project(cam,ground),ground,blank,blank,vec3f(1,0,0),blank);
    }
    let hidden = Output(vec4f(0,0,-1,1),blank,blank,blank,blank,blank);
    if solid.surface.z<0.5 { return hidden; }
    if v>=1446u && v<1452u && frame[6].x<0.5 {
        let q = uv*2.0-1.0;
        let xz = solid.shade.xy+q*solid.shade.z;
        let p = vec3f(xz.x,0.0,xz.y);
        var clip = project(cam,p);
        clip.z -= 0.00001*clip.w;
        return Output(clip,p,blank,blank,vec3f(2,q),blank);
    }
    let shape = u32(solid.center.w);
    let count = array<u32,4>(36u,1440u,288u,216u);
    if v>=count[min(shape,3u)] { return hidden; }
    let c = corner(shape,v,uv);
    let rot = rotation(solid.angles.xyz);
    let pos = solid.center.xyz + rot*(c.p*solid.size.xyz);
    let n = normalize(rot*(c.n/solid.size.xyz));
    let bary = array<vec3f,3>(vec3f(1,0,0),vec3f(0,1,0),vec3f(0,0,1));
    return Output(project(cam,pos),pos,n,solid.paint.xyz,vec3f(0,solid.surface.xy),bary[v%3u]);
}

@fragment
fn pixel(in: Output) -> @location(0) vec4f {
    let cam = camera();
    let sun = unit(frame[15].xyz,vec3f(0,1,0));
    let power = frame[16].rgb*frame[17].x;
    let sky = in.style.x>2.5;
    let ground = in.style.x>0.5;
    let z = select(dot(in.world-cam.eye,cam.forward),2000.0,sky);
    let grid_step = max(fwidth(in.world.xz),vec2f(0.0001));
    let wire_step = max(fwidth(in.edge),vec3f(0.00001));
    if in.style.x>1.5 && !sky && length(in.style.yz)>1.0 { discard; }
    if frame[6].x>0.5 {
        let depth = clamp((z-frame[22].x)/max(frame[23].x-frame[22].x,0.001),0.0,1.0);
        return vec4f(vec3f(select(depth,1.0-depth,frame[24].x>0.5)),1);
    }
    let mist = frame[12].rgb;
    if sky {
        let dir = normalize(in.world);
        let glow = max(dot(dir,sun),0.0);
        let color = mix(mist,frame[11].rgb,smoothstep(-0.15,0.7,dir.y));
        return vec4f(color+power*(0.14*pow(glow,12.0)+0.86*pow(glow,1600.0)),1);
    }
    let fog = 1.0-exp(-max(0.0,z-5.0)*0.027);
    if ground {
        let d = abs(fract(in.world.xz-0.5)-0.5)/grid_step;
        let grid = (1.0-smoothstep(0.0,1.25,min(d.x,d.y)))*(1.0-smoothstep(0.1,0.8,max(grid_step.x,grid_step.y)));
        let falloff = select(0.0,1.0-smoothstep(0.16,1.0,length(in.style.yz)),in.style.x>1.5);
        let light = vec3f(0.28) + max(0.0,sun.y)*power*(1.0-0.87*falloff);
        return vec4f(mix((frame[13].rgb+grid*frame[14].x*0.24)*light,mist,fog),1);
    }
    let n = normalize(in.normal);
    let view = unit(cam.eye-in.world,-cam.forward);
    let half_way = unit(sun+view,sun);
    let diffuse = max(dot(n,sun),0.0);
    let spec = pow(max(0.0,dot(n,half_way)),mix(140.0,6.0,in.style.y))*0.22*(1.0-in.style.y);
    let ambient = mix(vec3f(0.16,0.115,0.085),vec3f(0.31,0.4,0.57),0.5+0.5*n.y);
    let rim = pow(1.0-clamp(dot(view,n),0.0,1.0),4.0);
    var paint = in.color*(ambient+diffuse*power+in.style.z)+power*spec+rim*frame[11].rgb*0.46;
    if frame[18].x>0.5 { paint = in.color; }
    let wire_only = frame[18].x>1.5;
    if wire_only { paint = vec3f(0.016,0.024,0.045); }
    let edges = smoothstep(vec3f(0),wire_step*frame[21].x,in.edge);
    let wire = 1.0-min(edges.x,min(edges.y,edges.z));
    let result = mix(paint,frame[19].rgb,wire*select(frame[20].x,1.0,wire_only));
    return vec4f(mix(result,mist,fog),1);
}
