// The only source used in the installed test comes from the simulated model.
export const script = `const [start,end]=input.cues;
const middle=(start+end)/2;
const points=[[-2,1.3,0],[0,2.4,0],[2,1.3,0]];
const colors=[[0.98,0.04,0.01],[1,0.12,0.02]];
const vertices=[[0,.5,0],[-.5,.1,0],[0,-.5,0],[.5,.1,0],[0,.1,-.28],[0,.1,.18]];
const faces=[];
for(let i=0;i<4;i++) faces.push([4,(i+1)%4,i],[5,i,(i+1)%4]);
const objects=[{id:'kite',shape:'mesh',vertices,faces,position:points[0],rotation:[0,0,0],size:[1.7,2,1.2],color:colors[input.seed%2]}];
const actions=[start,middle].map((time,i)=>({target:'kite',channel:'position',start:time,end:i?end:middle,from:points[i],to:points[i+1]}));
return {objects,actions};`;
export const scene = {
	objects: [],
	actions: [],
	script,
	cameras: [
		{ cue: 0, eye: [0, 1.8, -7], target: [0, 1.6, 0], fov: 43 },
		{ cue: 1, eye: [1.2, 1.8, -4.5], target: [2, 1.35, 0], fov: 41 }
	]
};
export const input = {
	allow_script: true,
	seed: 1,
	description: 'A red kite flying in an arc.',
	duration: 24,
	fps: 60,
	cues: [6, 18].map((at, i) => ({ at, scene: '', motion: 'Fly', camera: '', cut: !!i }))
};
// Offline tests supply checked data directly. The desktop test runs the real script.
export const baked = {
	objects: [
		{
			id: 'kite',
			shape: 'mesh',
			position: [-2, 1.3, 0],
			rotation: [0, 0, 0],
			size: [1.7, 2, 1.2],
			color: [1, 0.12, 0.02],
			vertices: [
				[0, 0.5, 0],
				[-0.5, 0.1, 0],
				[0, -0.5, 0],
				[0.5, 0.1, 0],
				[0, 0.1, -0.28],
				[0, 0.1, 0.18]
			],
			faces: [
				[4, 1, 0],
				[5, 0, 1],
				[4, 2, 1],
				[5, 1, 2],
				[4, 3, 2],
				[5, 2, 3],
				[4, 0, 3],
				[5, 3, 0]
			]
		}
	],
	actions: [
		{ target: 'kite', channel: 'position', start: 6, end: 12, from: [-2, 1.3, 0], to: [0, 2.4, 0] },
		{ target: 'kite', channel: 'position', start: 12, end: 18, from: [0, 2.4, 0], to: [2, 1.3, 0] }
	]
};
