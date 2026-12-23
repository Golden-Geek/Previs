// Previs stage. Each row generates a mesh and its projected silhouette. The first draw also supplies the
// sky and ground, so clearing an object leaves a useful framing reference.
struct Solid {
    center: vec4f, // xyz position, w shape
    angles: vec4f, // motion cycles in w
    size: vec4f, // model variation in w
    paint: vec4f,
    surface: vec4f, // roughness, emission, active row count
    shade: vec4f, // projection per meter of height, sun elevation and contact radius
    mesh: array<vec4f,8>, // vertices and face indices, split over the row's two instances
    lights: vec4u, // active light bitmap stored in the first record
}
@group(0) @binding(0) var<uniform> frame: array<vec4f,31>;
@group(0) @binding(1) var<storage, read_write> pool: array<Solid>;
@group(0) @binding(2) var<storage, read> geometry: array<Solid>;
@group(0) @binding(3) var rows: texture_2d<f32>;
@group(0) @binding(19) var lens_surface: texture_2d<f32>;

fn unit(v: vec3f, fallback: vec3f) -> vec3f {
    let n = length(v);
    return select(fallback, v / max(n,0.00001), n > 0.00001);
}

// Convert a default Golden Progress curve back to linear source time.
// Retiming a block or editing its keys still changes the motion.
fn source_progress(value: f32) -> f32 {
    return 0.5-sin(asin(clamp(1.0-2.0*value,-1.0,1.0))/3.0);
}

// Package stages are loop-free. Build the bitmap once per dispatch. Empty
// groups are skipped together in the fragment stage, including the no-light case.
fn lightBit(i: i32) -> u32 {
    if i>=i32(frame[6].y) { return 0u; }
    return select(0u,1u,textureLoad(rows,vec2i(0,i),0).x>=12.0);
}
fn mask4(i: i32) -> u32 {
    if i>=i32(frame[6].y) { return 0u; }
    return lightBit(i)|(lightBit(i+1)<<1u)|(lightBit(i+2)<<2u)|(lightBit(i+3)<<3u);
}
fn mask16(i: i32) -> u32 {
    return mask4(i)|(mask4(i+4)<<4u)|(mask4(i+8)<<8u)|(mask4(i+12)<<12u);
}
fn mask32(i: i32) -> u32 {
    return mask16(i)|(mask16(i+16)<<16u);
}

@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
    if id.x >= u32(frame[1].x) { return; }
    let i = i32(id.x/2u);
    var at = textureLoad(rows, vec2i(1,i), 0).xyz;
    let passing = textureLoad(rows, vec2i(25,i), 0).xyz;
    let period = abs(passing.z);
    if period>=0.01 {
        let seconds = source_progress(passing.x)*passing.y;
        let x = at.x + sign(passing.z)*seconds*frame[28].x/3.6;
        at.x = x-period*floor(x/period+0.5);
    }
    let size = max(textureLoad(rows, vec2i(3,i), 0), vec4f(0.01));
    let sun = unit(frame[15].xyz, vec3f(0,1,0));
    let shadow = -sun.xz/max(0.23,sun.y);
    let col = 9 + i32(id.x%2u)*8;
    var mesh: array<vec4f,8>;
    if textureLoad(rows,vec2i(0,i),0).x==11.0 {
        mesh[0] = textureLoad(rows,vec2i(col+0,i),0);
        mesh[1] = textureLoad(rows,vec2i(col+1,i),0);
        mesh[2] = textureLoad(rows,vec2i(col+2,i),0);
        mesh[3] = textureLoad(rows,vec2i(col+3,i),0);
        mesh[4] = textureLoad(rows,vec2i(col+4,i),0);
        mesh[5] = textureLoad(rows,vec2i(col+5,i),0);
        mesh[6] = textureLoad(rows,vec2i(col+6,i),0);
        mesh[7] = textureLoad(rows,vec2i(col+7,i),0);


    }
    let shape = textureLoad(rows,vec2i(0,i),0).x;
    var bitmap = vec4u(0);
    if id.x==0u { bitmap = vec4u(mask32(0),mask32(32),mask32(64),mask32(96)); }
    var shading = vec4f(shadow, sun.y, min(size.x,size.z)*0.58);
    var angles = textureLoad(rows,vec2i(2,i),0).xyz;
    if shape>=12.0 {
        // A light has no silhouette. Reuse its shadow register for photometry.
        let half_angle = radians(textureLoad(rows,vec2i(28,i),0).x*0.5);
        let feather = textureLoad(rows,vec2i(29,i),0).x;
        let outer = cos(half_angle);
        shading = vec4f(textureLoad(rows,vec2i(26,i),0).x,textureLoad(rows,vec2i(27,i),0).x,
                        outer,max(outer+0.000001,cos(half_angle*(1.0-feather))));
        angles = rotation(angles)*vec3f(0,0,1);
    }
    pool[id.x] = Solid(
        vec4f(at,shape),
        vec4f(angles,textureLoad(rows,vec2i(7,i),0).x),
        vec4f(size.xyz,textureLoad(rows,vec2i(8,i),0).x),
        textureLoad(rows,vec2i(4,i),0),
        vec4f(textureLoad(rows,vec2i(5,i),0).x,textureLoad(rows,vec2i(6,i),0).x,frame[6].y,0),
        shading,mesh,bitmap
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
    var forward = unit(frame[8].xyz-eye,vec3f(0,0,1));
    var bank = radians(frame[10].x);
    let angle = radians(frame[25].x);
    if angle>0.0 {
        // Undo the default smoothstep easing of a Golden Progress
        // curve. A custom curve can slow down or speed up the sway.
        let clock = frame[27].xyz;
        let progress = source_progress(clock.x);
        let t = (clock.y+progress*clock.z)*frame[26].x*6.2831853;
        let side = unit(cross(vec3f(0,1,0),forward),vec3f(1,0,0));
        let up = cross(forward,side);
        let yaw = 0.22*sin(0.73*t)+0.08*sin(2.07*t);
        let pitch = 0.38*sin(t)+0.12*sin(2.53*t);
        forward = normalize(forward+angle*(side*yaw+up*pitch));
        bank += angle*(0.66*sin(0.53*t)+0.14*sin(1.79*t));
    }
    let across = unit(cross(vec3f(0,1,0),forward),vec3f(1,0,0));
    let vertical = cross(forward,across);
    let a = bank;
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

// The same mesh and pose feed the editor, color and depth. Parts are in
// local object space. No clock or random state is sampled during drawing.
struct Part { p: vec3f, n: vec3f, tint: vec3f }
fn model(c: Corner, tint: vec3f) -> Part {
    return Part(c.p,c.n,tint);
}
fn blob(v: u32, uv: vec2f, center: vec3f, radii: vec3f, tint: vec3f) -> Part {
    let a = (f32(v/6u%8u)+uv.x)*0.78539816;
    let b = (f32(v/48u)+uv.y-2.0)*0.78539816;
    let n = vec3f(cos(a)*cos(b),sin(b),sin(a)*cos(b));
    return Part(center+n*radii,n/radii,tint);
}
fn brick(v: u32, uv: vec2f, center: vec3f, size: vec3f, tint: vec3f) -> Part {
    let c = corner(0u,v%36u,uv);
    return Part(center+c.p*size,c.n,tint);
}
fn bone(v: u32, uv: vec2f, a: vec3f, b: vec3f, width: f32, tint: vec3f) -> Part {
    let part = brick(v,uv,vec3f(0),vec3f(width,length(b-a)+0.018,width),tint);
    let y = normalize(b-a);
    let x = normalize(cross(y,vec3f(0,0,1)));
    let basis = mat3x3f(x,y,cross(x,y));
    return Part((a+b)*0.5+basis*part.p,basis*part.n,tint);
}

// Travel along local X. Each foot stays planted over half of the 0.72-height
// stride, then returns on a lifted arc. Solve a two-link knee for each ankle.
fn traveler(v: u32, uv: vec2f, phase: f32, paint: vec3f) -> Part {
    let tau = 6.2831853;
    let bob = 0.011*(1.0-cos(phase*2.0*tau));
    let dark = vec3f(0.038,0.06,0.086);
    let skin = vec3f(0.66,0.34,0.18);
    let chest = vec3f(0.017,0.675+bob,0);
    if v<192u { return blob(v,uv,chest+vec3f(0.025,0.196,0),vec3f(0.059,0.074,0.059),skin); }
    if v<384u { return blob(v-192u,uv,chest+vec3f(0.012,0.244,0),vec3f(0.071,0.052,0.065),paint*0.53); }
    if v<576u { return blob(v-384u,uv,chest,vec3f(0.081,0.165,0.121),paint); }
    if v<768u { return blob(v-576u,uv,chest-vec3f(0.014,0.141,0),vec3f(0.069,0.075,0.095),dark); }
    if v<804u { return brick(v,uv,chest+vec3f(-0.109,0.01,0),vec3f(0.094,0.215,0.152),vec3f(0.12,0.18,0.15)); }
    if v<840u { return brick(v,uv,chest+vec3f(0.088,0.223,0),vec3f(0.091,0.013,0.109),paint*0.4); }
    if v<876u { return brick(v,uv,chest+vec3f(0,0.123,0),vec3f(0.138,0.04,0.164),paint*1.35); }
    if v<912u { return brick(v,uv,chest+vec3f(-0.12,0.111,0),vec3f(0.087,0.058,0.196),vec3f(0.27,0.32,0.25)); }
    let left = v<1128u;
    let side = select(-1.0,1.0,left);
    let step = fract(phase+select(0.5,0.0,left));
    let swing = max(0.0,step*2.0-1.0);
    let reach = select(0.18-step*0.72,-0.18+0.36*smoothstep(0.0,1.0,swing),step>0.5);
    let ankle = vec3f(reach,0.048+0.078*sin(swing*3.14159265),side*0.054);
    let hip = vec3f(0,0.492+bob,ankle.z);
    let d = hip-ankle;
    let knee = (hip+ankle)*0.5 + normalize(vec3f(d.y,-d.x,0))*sqrt(max(0.0,0.060025-dot(d,d)*0.25));
    let shoulder = chest+vec3f(0.013,0.076,side*0.111);
    let arm = 0.084*cos(step*tau);
    let elbow = shoulder+vec3f(-0.03-arm,-0.151,side*0.012);
    let hand = elbow+vec3f(0.071-arm*0.82,-0.124,0);
    let part = ((v-912u)/36u)%6u;
    if part==0u {return bone(v,uv,hip,knee,0.083,dark);}
    if part==1u {return bone(v,uv,knee,ankle,0.064,dark*1.4);}
    if part==2u {return brick(v,uv,ankle+vec3f(0.028,-0.021,0),vec3f(0.148,0.054,0.079),vec3f(0.028));}
    if part==3u {return bone(v,uv,shoulder,elbow,0.069,paint*0.8);}
    if part==4u {return bone(v,uv,elbow,hand,0.054,paint*0.65);}
    return brick(v,uv,hand,vec3f(0.05,0.067,0.042),skin);
}

fn bird(v: u32, uv: vec2f, phase: f32, paint: vec3f) -> Part {
    if v<192u { return blob(v,uv,vec3f(0),vec3f(0.33,0.23,0.078),paint); }
    if v<384u { return blob(v-192u,uv,vec3f(0.26,0.12,0),vec3f(0.145,0.19,0.064),paint*0.69); }
    if v<420u { return brick(v,uv,vec3f(0.415,0.12,0),vec3f(0.17,0.075,0.034),vec3f(0.86,0.44,0.03)); }
    if v<456u { return brick(v,uv,vec3f(-0.35,0,0),vec3f(0.3,0.066,0.176),paint*0.68); }
    let side = select(-1.0,1.0,v<648u);
    let angle = side*(0.14+sin(phase*6.2831853)*0.72);
    let rot = rotation(vec3f(degrees(angle),0,0));
    let wing = blob((v-456u)%192u,uv,vec3f(0,0,side*0.225),vec3f(0.224,0.076,0.238),paint);
    let p = rot*wing.p;
    return Part(vec3f(-0.3*abs(p.z),0.065,side*0.037)+p,rot*wing.n,paint*(1.1-abs(p.z)));
}

fn hill(xz: vec2f, seed: f32) -> vec3f {
    let edge = (1.0-xz.x*xz.x)*(1.0-xz.y*xz.y);
    let ridges = sin(xz.x*6.0+seed)*cos(xz.y*5.0-seed);
    let rock = sin(dot(xz,vec2f(18,9))+seed)*cos(xz.y*14.0);
    return vec3f(xz.x*0.5,edge*(0.8+0.15*ridges+0.05*rock)-0.5,xz.y*0.5);
}
fn landscape(shape: u32, v: u32, uv: vec2f, seed: f32, paint: vec3f) -> Part {
    if shape==4u {
        let a = (f32(v/6u%24u)+uv.x)*6.2831853/24.0;
        let b = (f32(v/144u)+uv.y)*0.62831853;
        let ring = vec3f(cos(a),0,sin(a));
        let n = ring*cos(b)+vec3f(0,sin(b),0);
        return Part(ring*0.37+n*vec3f(0.13,0.5,0.13),n*vec3f(1,0.26,1),paint);
    }
    if shape==5u {
        let base = vec2f(f32(v/6u%15u),f32(v/90u));
        let xz = (base+uv)/7.5-1.0;
        let p = hill(xz,seed);
        let start = (base+vec2f(select(0.0,1.0,v%6u>=3u)))/7.5-1.0;
        let sign = select(1.0,-1.0,v%6u>=3u);
        let origin = hill(start,seed);
        let n = cross(hill(start+vec2f(0,sign/7.5),seed)-origin,hill(start+vec2f(sign/7.5,0),seed)-origin);
        return Part(p,n,paint*(0.68+(p.y+0.5)*0.6));
    }
    if shape==6u {
        if v<288u {
            let trunk = corner(2u,v,uv);
            return Part(trunk.p*vec3f(0.14,0.55,0.14)-vec3f(0,0.225,0),trunk.n,vec3f(0.16,0.066,0.024));
        }
        let tier = f32((v-288u)/216u);
        let c = corner(3u,(v-288u)%216u,uv);
        let scale = vec3f(1.0-tier*0.218,0.42,1.0-tier*0.218);
        return Part(c.p*scale+vec3f(0,-0.11+tier*0.2,0),c.n/scale,paint*(0.74+0.22*tier+0.09*sin(seed)));
    }
    if shape==7u {
        let c = corner(1u,v,uv);
        let noise = sin(dot(c.n,vec3f(6.0,3.0,4.0))+seed)*cos(dot(c.n,vec3f(2,6,-3)));
        return Part(c.p*(0.9+0.099*noise),c.n,paint*(0.9+0.19*noise));
    }
    let i = f32(v/192u);
    let center = vec3f((i-3.0)*0.118,0.084*cos(i*2.1+seed),0.18*sin(i+seed));
    let radii = vec3f(0.145,0.255+0.16*cos((i-3.0)*0.5),0.31);
    return blob(v%192u,uv,center,radii,paint*(1.0+0.1*sin(i+seed)));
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
    let blank = vec3f(0);
    if frame[1].w < -2.5 {
        let corners = array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
        return Output(vec4f(corners[v],0,1),blank,blank,blank,blank,blank);
    }
    let cam = camera();
    let solid = geometry[index];
    let quad = array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(0,1),vec2f(0,1),vec2f(1,0),vec2f(1,1));
    let uv = quad[v%6u];
    if index==0u && v>=1452u && v<1455u {
        let point = array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
        let xy = point[v-1452u];
        let ray = cam.forward+cam.slope*(cam.right*cam.aspect*xy.x+cam.up*xy.y);
        return Output(vec4f(xy,0.999999,1),ray,blank,blank,vec3f(3,0,0),blank);
    }
    // Keep near-plane intersections on short edges so large terrain
    // triangles cannot lose depth precision and cover contact shadows.
    if index==1u && v>=1440u {
        let tile = (v-1440u)/6u;
        let stops = array<f32,5>(-750.0,-32.0,0.0,32.0,750.0);
        let xz = vec2f(stops[tile%4u+u32(uv.x)],stops[tile/4u+u32(uv.y)]) + cam.eye.xz;
        let ground = vec3f(xz.x,0,xz.y);
        return Output(project(cam,ground),ground,blank,blank,vec3f(1,0,0),blank);
    }
    let hidden = Output(vec4f(0,0,-1,1),blank,blank,blank,blank,blank);
    if solid.surface.z<0.5 || solid.center.w>=12.0 { return hidden; }
    let shape = u32(solid.center.w);
    let shadow = index%2u==1u;
    if shadow && (frame[6].x>0.5 || shape==5u || shape==8u || solid.shade.z<=0.0 || frame[18].x>1.5) {return hidden;}
    if !shadow && v>=1446u && v<1452u && frame[6].x<0.5 && shape!=5u && shape!=8u && shape!=9u && solid.center.y<solid.size.y*0.52 {
        let q = uv*2.0-1.0;
        let xz = solid.center.xz+q*solid.shade.w;
        let p = vec3f(xz.x,0.0,xz.y);
        var clip = project(cam,p);
        clip.z -= 0.000004*clip.w;
        return Output(clip,p,blank,blank,vec3f(2,q),blank);
    }
    let count = array<u32,12>(36u,1440u,288u,216u,1440u,1350u,936u,1440u,1344u,840u,1344u,24u);
    if v>=count[min(shape,11u)] { return hidden; }
    var c: Part;
    if shape==11u {
        let base = (index/2u)*2u;
        let face = v/3u;
        let ids = min(vec3u(round(geometry[base+1u].mesh[face].xyz)),vec3u(7u));
        let a = geometry[base].mesh[ids.x].xyz;
        let b = geometry[base].mesh[ids.y].xyz;
        let d = geometry[base].mesh[ids.z].xyz;
        let n = cross(b-a,d-a);
        if length(n)<0.0000001 {return hidden;}
        c = Part(geometry[base].mesh[ids[v%3u]].xyz,normalize(n),solid.paint.xyz);
    } else if shape==10u {
        c = traveler(v,uv,solid.angles.w,solid.paint.xyz);
        // Model the skeleton in units of height, then fit the declared bounds.
        let extent = vec3f(0.75,1,0.33333);
        c.p = (c.p-vec3f(0,0.5,0))/extent;
        c.n = c.n*extent;
    } else if shape==9u {
        c = bird(v,uv,solid.angles.w,solid.paint.xyz);
    } else if shape>=4u {
        c = landscape(shape,v,uv,solid.size.w*0.016,solid.paint.xyz);
    } else {
        c = model(corner(shape,v,uv),solid.paint.xyz);
    }
    let rot = rotation(solid.angles.xyz);
    let pos = solid.center.xyz + rot*(c.p*solid.size.xyz);
    if shadow {
        let xz = pos.xz + solid.shade.xy*max(pos.y,0.0);
        let point = vec3f(xz.x,0,xz.y);
        var clip = project(cam,point);
        clip.z -= 0.000008*clip.w;
        return Output(clip,point,blank,blank,vec3f(2,0,0),blank);
    }
    let n = normalize(rot*(c.n/solid.size.xyz));
    let bary = array<vec3f,3>(vec3f(1,0,0),vec3f(0,1,0),vec3f(0,0,1));
    return Output(project(cam,pos),pos,n,c.tint,vec3f(0,solid.surface.xy),bary[v%3u]);
}

// Light rows never write depth. Power is irradiance at one metre for
// local sources. Smooth range cutoff avoids a hard edge at the radius.
fn direct(i: u32, p: vec3f, n: vec3f) -> vec3f {
    let center = geometry[2u*i].center;
    let axis = geometry[2u*i].angles.xyz;
    let settings = geometry[2u*i].shade;
    var intensity = settings.x;
    var l = -axis;
    if center.w < 14.0 {
        let delta = center.xyz-p;
        let d2 = max(dot(delta,delta),0.00001);
        let t = d2 / max(0.0001,settings.y*settings.y);
        let fade = max(0.0,1.0-t*t);
        intensity *= fade*fade/max(0.04,d2);
        l = delta*inverseSqrt(d2);
        if center.w==13.0 { intensity *= smoothstep(settings.z,settings.w,dot(-l,axis)); }
    }
    return geometry[2u*i].paint.rgb * (intensity*max(dot(l,n),0.0));
}
fn light4(bits: u32, i: u32, p: vec3f, n: vec3f) -> vec3f {
    var sum = vec3f(0);
    if (bits&1u)!=0u { sum += direct(i,p,n); }
    if (bits&2u)!=0u { sum += direct(i+1u,p,n); }
    if (bits&4u)!=0u { sum += direct(i+2u,p,n); }
    if (bits&8u)!=0u { sum += direct(i+3u,p,n); }
    return sum;
}
fn light16(bits: u32, i: u32, p: vec3f, n: vec3f) -> vec3f {
    var sum = vec3f(0);
    if (bits&15u)!=0u { sum += light4(bits,i,p,n); }
    if (bits&240u)!=0u { sum += light4(bits>>4u,i+4u,p,n); }
    if (bits&3840u)!=0u { sum += light4(bits>>8u,i+8u,p,n); }
    if (bits&61440u)!=0u { sum += light4(bits>>12u,i+12u,p,n); }
    return sum;
}
fn light32(bits: u32, i: u32, p: vec3f, n: vec3f) -> vec3f {
    var sum = vec3f(0);
    if (bits&65535u)!=0u { sum += light16(bits,i,p,n); }
    if (bits>>16u)!=0u { sum += light16(bits>>16u,i+16u,p,n); }
    return sum;
}
fn sceneLights(p: vec3f, n: vec3f) -> vec3f {
    let bits = geometry[0].lights;
    var sum = vec3f(0);
    if bits.x!=0u { sum += light32(bits.x,0u,p,n); }
    if bits.y!=0u { sum += light32(bits.y,32u,p,n); }
    if bits.z!=0u { sum += light32(bits.z,64u,p,n); }
    if bits.w!=0u { sum += light32(bits.w,96u,p,n); }
    return sum;
}

fn lens_radius() -> f32 {
    return min(36.0,0.04*frame[0].y)*frame[30].x;
}

fn lens_sample(at: vec2i, limit: vec2i, offset: vec2f) -> vec4f {
    let tap = clamp(at+vec2i(round(offset)),vec2i(0),limit);
    let sample = textureLoad(lens_surface,tap,0);
    return vec4f(sample.rgb/max(0.125,sample.a),(sample.a-0.5)/0.375);
}

fn lens_tap(at: vec2i, limit: vec2i, offset: vec2f, max_radius: f32, center: f32) -> vec4f {
    let tap = lens_sample(at,limit,offset);
    // Keep nearer silhouettes out of the background filter. They are spread separately.
    let weight = smoothstep(-0.2,0.02,tap.a-center) * (1.0-0.8*length(offset)/max(max_radius,1.0));
    return vec4f(tap.rgb*weight,weight);
}

fn foreground_tap(at: vec2i, limit: vec2i, offset: vec2f, max_radius: f32, center: f32) -> vec4f {
    let tap = lens_sample(at,limit,offset);
    let coverage = smoothstep(length(offset)-0.75,length(offset)+0.75,-tap.a*max_radius);
    let weight = coverage*smoothstep(0.03,0.20,center-tap.a);
    return vec4f(tap.rgb*weight,weight);
}

fn resolve_lens(position: vec2f) -> vec4f {
    let at = vec2i(position);
    let limit = vec2i(textureDimensions(lens_surface))-1;
    let sharp = lens_sample(at,limit,vec2f(0));
    let max_radius = lens_radius();
    let radius = abs(sharp.a)*max_radius;
    var color = sharp.rgb;
    if radius > 0.6 {
        let a = radius*0.42;
        let b = radius*0.84;
        let c = b*0.707107;
        let gathered = 2.0*vec4f(sharp.rgb,1)
            + lens_tap(at,limit,vec2f(a,0),radius,sharp.a)
            + lens_tap(at,limit,vec2f(0,a),radius,sharp.a)
            + lens_tap(at,limit,vec2f(-a,0),radius,sharp.a)
            + lens_tap(at,limit,vec2f(0,-a),radius,sharp.a)
            + lens_tap(at,limit,vec2f(c,c),radius,sharp.a)
            + lens_tap(at,limit,vec2f(-c,c),radius,sharp.a)
            + lens_tap(at,limit,vec2f(-c,-c),radius,sharp.a)
            + lens_tap(at,limit,vec2f(c,-c),radius,sharp.a)
            + lens_tap(at,limit,vec2f(b,0),radius,sharp.a)
            + lens_tap(at,limit,vec2f(0,b),radius,sharp.a)
            + lens_tap(at,limit,vec2f(-b,0),radius,sharp.a)
            + lens_tap(at,limit,vec2f(0,-b),radius,sharp.a);
        color = mix(color,gathered.rgb/gathered.a,smoothstep(0.6,2.0,radius));
    }
    if max_radius > 0.8 {
        let a = max(1.0,max_radius*0.14);
        let b = max_radius*0.38;
        let c = max_radius*0.54;
        let front = foreground_tap(at,limit,vec2f(a,0),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(0,a),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(-a,0),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(0,-a),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(b,b),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(-b,b),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(-b,-b),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(b,-b),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(c,0),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(0,c),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(-c,0),max_radius,sharp.a)
            + foreground_tap(at,limit,vec2f(0,-c),max_radius,sharp.a);
        color = mix(color,front.rgb/max(front.a,0.0001),clamp(front.a/6.0,0,1));
    }
    return vec4f(color,1);
}

fn stage_color(in: Output, cam: Camera, z: f32) -> vec4f {
    let sun = unit(frame[15].xyz,vec3f(0,1,0));
    let power = frame[16].rgb*frame[17].x;
    let sky = in.style.x>2.5;
    let ground = in.style.x>0.5;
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
    let normal = select(unit(in.normal,vec3f(0,1,0)),vec3f(0,1,0),ground);
    var extra = vec3f(0);
    if frame[18].x<0.5 { extra = sceneLights(in.world,normal); }
    if ground {
        let d = abs(fract(in.world.xz-0.5)-0.5)/grid_step;
        let grid = (1.0-smoothstep(0.0,1.25,min(d.x,d.y)))*(1.0-smoothstep(0.1,0.8,max(grid_step.x,grid_step.y)));
        let falloff = select(0.0,1.0-smoothstep(0.16,1.0,length(in.style.yz)),in.style.x>1.5);
        let ambient = vec3f(0.28) * mix(vec3f(1),vec3f(0.44,0.54,0.74),falloff);
        let light = ambient + max(0.0,sun.y)*power*(1.0-0.9*falloff) + extra;
        return vec4f(mix((frame[13].rgb+grid*frame[14].x*0.24)*light,mist,fog),1);
    }
    let n = normalize(in.normal);
    let view = unit(cam.eye-in.world,-cam.forward);
    let half_way = unit(sun+view,sun);
    let diffuse = max(dot(n,sun),0.0);
    let spec = pow(max(0.0,dot(n,half_way)),mix(140.0,6.0,in.style.y))*0.22*(1.0-in.style.y);
    let ambient = mix(vec3f(0.16,0.115,0.085),vec3f(0.31,0.4,0.57),0.5+0.5*n.y);
    let rim = pow(1.0-clamp(dot(view,n),0.0,1.0),4.0);
    var paint = in.color*(ambient+diffuse*power+in.style.z+extra)+power*spec+rim*frame[11].rgb*0.46;
    if frame[18].x>0.5 { paint = in.color; }
    let wire_only = frame[18].x>1.5;
    if wire_only { paint = vec3f(0.016,0.024,0.045); }
    let edges = smoothstep(vec3f(0),wire_step*frame[21].x,in.edge);
    let wire = 1.0-min(edges.x,min(edges.y,edges.z));
    // Fade the overlay when adjacent edges cover the whole triangle.
    // Preserve full coverage in wire-only mode.
    let altitude = 1.0/max(wire_step.x,max(wire_step.y,wire_step.z));
    let overlay = frame[20].x*smoothstep(0.5,4.0,altitude);
    let result = mix(paint,frame[19].rgb,wire*select(overlay,1.0,wire_only));
    return vec4f(mix(result,mist,fog),1);
}

@fragment
fn pixel(in: Output) -> @location(0) vec4f {
    if frame[1].w < -2.5 { return resolve_lens(in.clip.xy); }
    let cam = camera();
    let z = select(dot(in.world-cam.eye,cam.forward),2000.0,in.style.x>2.5);
    var color = stage_color(in,cam,z);
    if frame[6].w > 0.5 {
        let target_depth = dot(frame[8].xyz-cam.eye,cam.forward);
        let focus = max(0.02,select(target_depth,frame[29].x,frame[29].x>0.0));
        let coc = clamp(1.0-focus/max(z,0.02),-1.0,1.0);
        // Encode signed blur in alpha while retaining premultiplied color.
        let packed = 0.5+0.375*coc;
        color = vec4f(color.rgb*packed,packed);
    }
    return color;
}
