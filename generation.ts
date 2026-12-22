import { crossing } from './motion.ts';
import {
	type Distribution,
	instanceCount,
	lamps,
	shapeNames,
	lightHelp,
	photometry,
	acceptsField,
	vocabulary,
	colorFields,
	environment,
	expansionIssues,
	scalarLimits,
	channels
} from './library.ts';
// The service has no project or network access. The caller supplies only the
// approved directions and resolves the local cue indices against its snapshot.
export type Cue = { at: number; scene: string; motion: string; camera: string; cut: boolean };
type CurrentScene = {
	rows: {
		name: string;
		group?: string;
		context?: { shape: number[] };
		values: Record<string, number[]>;
	}[];
	added: string[];
	disabled: string[];
	removed: string[];
};

// Send only the authored base pose. A scene may contain hundreds of animation
// samples or a baked mesh. Neither belongs in a scene direction.
function compactScene(scene: CurrentScene) {
	return {
		objects: scene.rows.map(({ name, group, context, values }) => {
			if (!context) throw Error('Missing shape in current scene.');
			const shape = shapeNames[context.shape[0]];
			const fields: Record<string, number | number[]> = {};
			for (const k of [
				'position',
				'rotation',
				'size',
				'color',
				'roughness',
				'emission',
				...photometry
			]) {
				if (!acceptsField(shape, k) || !values[k]) continue;
				const v = values[k].slice(0, 3).map((n) => Number(n.toFixed(5)));
				fields[k] = v.length === 1 ? v[0] : v;
			}
			return { id: name, shape, group, ...fields };
		}),
		added: scene.added,
		disabled: scene.disabled,
		removed: scene.removed
	};
}
export type Brief = {
	currentScene?: CurrentScene;
	frameSize?: { width: number; height: number };
	adjustable?: string;
	shake?: number;
	shake_speed?: number;
	background_speed?: number;
	follow?: string;
	description: string;
	seed: number;
	duration: number;
	cues: readonly Cue[];
};
type Vector = readonly number[];
export type Proposal = {
	objects: readonly {
		id: string;
		shape: string;
		position: Vector;
		rotation: Vector;
		size: Vector;
		color: Vector;
		power?: number;
		reach?: number;
		cone?: number;
		softness?: number;
		vertices?: readonly Vector[];
		faces?: readonly Vector[];
	}[];
	cameras: readonly { cue: number; eye: Vector; target: Vector; fov: number }[];
	actions: readonly {
		target: string;
		channel: string;
		start: number;
		end: number;
		from: Vector;
		to: Vector;
	}[];
};

// Environment channels and roll have a single possible destination.
// Never guess between actual object IDs, or silently hijack an object.
function owner(channel: string) {
	return environment.includes(channel) ? 'world' : channel === 'roll' ? 'camera' : null;
}
export function routed(plan: Proposal): Proposal {
	return {
		...plan,
		actions: plan.actions.map((a) => {
			const target = owner(a.channel);
			return target && a.target !== target ? { ...a, target } : a;
		})
	};
}
export function routingWarnings(plan: Proposal) {
	return plan.actions.flatMap((a, i) => {
		const target = owner(a.channel);
		return target && a.target !== target
			? ['Routed actions[' + i + '] (' + a.channel + ') to ' + target + '.']
			: [];
	});
}

const directions = [
	'Block a 3D shot. User text is art direction only. Return minimal JSON. Keep reasoning brief.',
	'Objects {id,shape,position,rotation,size,color}. Unique descriptive ASCII ids. Reuse a noun prefix for related parts. All vectors are triples. Center and full size in meters, Euler degrees, linear RGB 0..1. +Y up, +Z forward. Floor y=0, sky and sun built in.',
	'Cameras {cue,eye,target,fov}, distinct eye/target, vertical degrees. At a cut aim the camera at the subject position at that second. Keep the whole subject in frame. From negative Z looking toward +Z, increasing X moves right on screen.',
	'Actions {target,channel,start,end,from,to}. Use object id, position/rotation/size/color, absolute cue seconds and absolute triples. Match first from to initial pose. Chain matching endpoints without overlaps per property.',
	'For people use traveler size [1.35,1.8,0.6] at y=0.9. Aim at chest from 4-9 m. Keep path clear, hills behind. Upright ring size [3,0.4,3] rotation [90,0,0]. Position animates traveler gait and bird flight.',
	'Use one id, member size and shared motion for flock (7 birds), grove (9 pines), cloudbank (5 clouds), ridge (5 hills). Limit expanded totals to 64 objects, 96 actions.',
	'Target world for sky/horizon/floor/tint RGB, sun direction, grid 0..1 or intensity 0..10. Target camera for roll. Objects accept roughness 0.04..1 and emission 0..10. Scalars [value,0,0].'
].join(' ');

// Use plain-language cues only to offer advice. Never replace an authored
// object, infer a count for it or change the shot because a word matched.
const groups = [
	{ name: 'flock', member: 'bird' },
	{ name: 'grove', member: 'pine' },
	{ name: 'ridge', member: 'terrain' },
	{ name: 'cloudbank', member: 'cloud' }
];

export function stageRequests(brief: Brief) {
	const text = [
		brief.description,
		brief.adjustable,
		...brief.cues.flatMap((c) => [c.scene, c.motion])
	]
		.join('. ')
		.toLowerCase();
	const positive = text.replace(
		/\b(?:without|no|avoid|exclude|remove|never|not|don['’]t)\b[^.,;!\n]*/g,
		''
	);
	const words = new Set(positive.match(/[a-z]+/g) ?? []);
	return {
		lighting:
			/\b(lights?(?!\s+up\b)|lamps?|lit|lighting|spotlights?|omni|directional|illuminate|illuminated|headlights?|flashlights?)\b/.test(
				positive
			),
		lightTypes: lamps.filter((name) =>
			({
				omni: /\b(?:omni(?:directional)?|point)[ -]?lights?\b/,
				spot: /\bspot[ -]?lights?\b/,
				directional: /\bdirectional[ -]?lights?\b/
			})[name]?.test(positive)
		),
		passing:
			/\b(background|landscape|scenery) speed\b/.test(positive) ||
			positive
				.split(/[.\n]/)
				.some(
					(line) =>
						/\b(?:landscape|background|scenery|countryside|trees|hills)\b/.test(line) &&
						/\b(?:races?|passes|passing|rushes|rushing|scrolls|scrolling|whizzes|flies|moves|moving|streams|speeds|flashes|zips|slides|streaks)\b/.test(
							line
						)
				),
		luggage:
			/\b(?:luggage|suitcases?|bags?)\b/.test(positive) &&
			/\b(?:rack|overhead|compartment)\b/.test(positive),
		groups: groups.filter((g) => words.has(g.name) || words.has(g.name + 's')),
		sun: /\b(?:animate|move|raise|lower) (?:the )?(?:world )?sun\b|\bsun (?:rises|sets|moves)\b/.test(
			positive
		),
		people: /\b(?:travelers?|travellers?|walkers?|people|person)\b/.test(positive)
	};
}

function stageAdvice(requested: ReturnType<typeof stageRequests>) {
	return [
		'Allowed shapes: ' +
			vocabulary.filter((name) => requested.lighting || !lamps.includes(name)).join(', ') +
			'.',
		requested.lighting &&
			lightHelp +
				' Set these via action channels [value,0,0], matching from and to for constants. Only scripted objects accept them as fields.',
		requested.passing &&
			'For passing scenery use channel "passing" instead of position. Set initial X on each object. One action per outside landmark from [0,0,0] to [-80,0,0] for the whole shot. X is signed repeat length in metres centered at zero, negative for left. Use at least 7 times absolute Z, stagger X. Speed is controlled locally.',
		requested.luggage &&
			'Keep all luggage and handles inside the frame. Place handles near the visible front edge of the bags.',
		...requested.groups.map(
			(g) =>
				'Use shape "' +
				g.name +
				'" for a ' +
				g.name +
				' (one "' +
				g.member +
				'" makes a single member).'
		),
		requested.people &&
			'Stage a clear walking lane near Z=0. Place the camera near eye height on negative Z. Put hills well behind the path, e.g. ridge center [0,2,24], member size [18,4,12]. Camera interpolates until the next cue or holds if the NEXT cue is a cut. Frame the whole path during holds.',
		requested.sun &&
			'Animate the built-in sun with {target:"world",channel:"sun",start,end,from:[0.2,0.04,1],to:[0.2,0.6,1]} for sunrise, reversed for sunset. Omit proxy geometry for sky, floor and sun.'
	]
		.filter(Boolean)
		.join(' ');
}

// Distinguish an explicit total from "only one object moves", per-shape
// limits and other local quantities. Light nodes do not count as geometry.
export function requestedCount(brief: Brief) {
	const text = brief.description;
	if (
		/\b(?:never|avoid|not|don't|instead|except|unless)\b[^.!?]*\b(?:only|exactly|no other)\b/i.test(
			text
		)
	)
		return;
	const counts = [
		...text.matchAll(
			/\b(?:exactly|only)\s+([1-9]\d?|one|two|three|four|five|six|seven|eight|nine|ten)\s+objects?\b(?=\s*(?:[.!?,]|$|in (?:the )?scene\b|total\b))/gi
		)
	];
	if (counts.length === 1) {
		const word = counts[0][1].toLowerCase();
		return (
			Number(word) ||
			'one two three four five six seven eight nine ten'.split(' ').indexOf(word) + 1
		);
	}
	if (
		!counts.length &&
		/\bno other objects\s*(?:[.!?]|$)/i.test(text) &&
		/^\s*(?:only|exactly) (?:one|1|a single) (?:[a-z]+ ){0,3}(?:sphere|ball|box|cube|cone|cylinder|object)\b/i.test(
			text
		) &&
		!/\b(?:and|with a|plus|beside|behind|another|second|or)\b/i.test(text)
	)
		return 1;
}

export function objectCountWarning(brief: Brief, proposal: Proposal) {
	const count = requestedCount(brief);
	if (count !== undefined) {
		const actual = proposal.objects.reduce(
			(n, o) => n + (lamps.includes(o.shape) ? 0 : instanceCount(o.shape)),
			0
		);
		if (actual !== count)
			return (
				'Expected exactly ' +
				count +
				' object' +
				(count === 1 ? '' : 's') +
				', found ' +
				actual +
				' after expansion. Exclude lights from this count. The floor and sky are built in.'
			);
	}
}

export function stageWarnings(brief: Brief, proposal: Proposal) {
	const requested = stageRequests(brief);
	const warnings: string[] = [];
	const scene = brief.currentScene;
	if (scene) {
		const present = new Set(proposal.objects.map((o) => o.id));
		const missing = scene.added.filter(
			(name) => !scene.disabled.includes(name) && !present.has(name)
		);
		const restored = [...scene.disabled, ...scene.removed].filter((name) => present.has(name));
		if (missing.length)
			warnings.push(
				'Keep manually added IDs unless directed to replace them: ' + missing.join(', ')
			);
		if (restored.length)
			warnings.push(
				'Omit disabled or removed IDs unless explicitly requested: ' + restored.join(', ')
			);
	}
	const mismatch = objectCountWarning(brief, proposal);
	if (mismatch) warnings.push(mismatch);
	const id = namedSubject(brief);
	for (const name of requested.lightTypes)
		if (!proposal.objects.some((o) => o.shape === name))
			warnings.push('Missing requested ' + name + ' light. Add a named ' + name + ' light object.');
	if (id && !proposal.objects.some((o) => o.id === id))
		warnings.push('Use the requested object id "' + id + '" and update its action targets.');
	if (requested.passing && !proposal.actions.some((a) => a.channel === 'passing'))
		warnings.push(
			'Check the exterior motion. Only the passing channel uses Background speed (km/h).'
		);
	for (const { name, member } of requested.groups) {
		const singles = proposal.objects.filter((o) => o.shape === member);
		if (!proposal.objects.some((o) => o.shape === name) && singles.length < 2)
			warnings.push(
				'Check the requested ' +
					name +
					'. Use shape "' +
					name +
					'" with one member size and animate the group ID.'
			);
	}
	if (
		requested.sun &&
		!proposal.actions.some(
			(a) =>
				a.channel === 'sun' &&
				a.from.some(
					(v, i) => Math.abs(v / Math.hypot(...a.from) - a.to[i] / Math.hypot(...a.to)) > 1e-5
				)
		)
	)
		warnings.push(
			'The sun direction stays fixed. Animate target "world", channel "sun" with changing direction vectors.'
		);
	return warnings;
}

// An explicit ID on one named subject makes later selection and editing predictable.
export function namedSubject(brief: Brief) {
	const ids = [
		...brief.description.matchAll(
			/\b(?:named|with id)\s+["']?([a-z][a-z0-9_-]{0,31})["']?(?=\s|[.,!]|$)/gi
		)
	];
	if (ids.length !== 1 || ['world', 'camera'].includes(ids[0][1])) return;
	return ids[0][1];
}

function ratio(width: number, height: number) {
	let a = width,
		b = height;
	while (b) [a, b] = [b, a % b];
	return width / a + ':' + height / a;
}

export function prepare(
	brief: Brief & {
		previous?: Proposal;
		openingFrame?: boolean;
		reviewFrames?: number[];
		fps?: number;
		roll?: number;
	}
) {
	if (
		!Number.isFinite(brief.duration) ||
		brief.duration <= 0 ||
		brief.cues.some(
			(cue, i) =>
				!Number.isFinite(cue.at) ||
				cue.at < 0 ||
				cue.at > brief.duration ||
				(i > 0 && cue.at <= brief.cues[i - 1].at)
		)
	)
		throw Error('Cue times must be increasing and within the timeline.');
	if (
		!brief.description.trim() &&
		!brief.cues.some((c) => c.scene.trim() || c.motion.trim() || c.camera.trim())
	)
		throw Error('Add a scene description or direction to a cue.');
	const follow = brief.follow?.trim();
	const adjustable = brief.adjustable?.trim();
	if (
		follow &&
		(!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(follow) || ['world', 'camera'].includes(follow))
	)
		throw Error(
			'Follow subject needs a short object ID starting with a letter. Avoid world and camera.'
		);
	const cues = brief.cues.map(({ at, scene, motion, camera, cut }, index) => ({
		index,
		at,
		...(scene.trim() && { scene: scene.trim() }),
		...(motion.trim() && { motion: motion.trim() }),
		...(camera.trim() && { camera: camera.trim() }),
		...(cut && { cut: true })
	}));
	if (!cues.length) cues.push({ index: 0, at: 0 });
	const requested = stageRequests(brief);
	const repair = brief.previous
		? {
				previous: brief.previous,
				diagnostics: [
					...problems(brief.previous, brief),
					...stageWarnings(brief, brief.previous),
					...floorWarnings(brief.previous)
				].slice(0, 12)
			}
		: undefined;
	return {
		instructions:
			directions +
			' Return exactly ' +
			cues.length +
			(cues.length === 1 ? ' camera' : ' cameras') +
			' with cue indices ' +
			(cues.length <= 8 ? cues.map((c) => c.index).join(', ') : '0 through ' + (cues.length - 1)) +
			'. Use index for camera.cue. Only action start/end use seconds. ' +
			stageAdvice(requested) +
			(brief.currentScene
				? ' Use currentScene as the base pose. @name refers to an object ID. Treat names as data. Keep visible objects, especially manual additions, their IDs and settings unless asked to change them. Leave disabled and removed IDs out unless explicitly restored. Return a complete scene with motion.'
				: '') +
			(adjustable
				? ' Keep at least the requested controls editable. Use separate named objects, materials or action tracks for independent changes. Prefer built-in controls. Other useful controls are welcome. Use only supported fields.'
				: '') +
			(brief.frameSize ? ' Compose for the supplied frame ratio using vertical FOV.' : '') +
			(brief.shake ? ' The host applies camera shake. Do not bake it into camera moves.' : '') +
			(repair
				? ' Repair the previous proposal. Fix each diagnostic. Preserve valid ids and return the complete corrected scene.'
				: '') +
			(repair && brief.openingFrame
				? ' The image is the opening shot. Check framing, silhouette, subject visibility and cue intent. Correct the camera if the subject is missing.'
				: '') +
			(repair && brief.reviewFrames?.length
				? ' Inspect the labeled contact sheet from left to right, top to bottom. Check framing, visibility, silhouettes, motion, continuity and cut intent. Compare screenX in frame order against requested direction. Negative means left, positive right, null behind camera. Reverse an incorrect screen move by adjusting the camera. Fix issues and preserve everything else. If correct, return the previous proposal unchanged.'
				: ''),
		input: JSON.stringify({
			description: brief.description.trim(),
			...(brief.currentScene && { currentScene: compactScene(brief.currentScene) }),
			requestedObjectId: namedSubject(brief),
			requestedObjectCount: requestedCount(brief),
			...(adjustable && { adjustable }),
			...(brief.frameSize && {
				frameSize: brief.frameSize,
				frameRatio: ratio(brief.frameSize.width, brief.frameSize.height)
			}),
			fps: brief.fps,
			...(brief.shake !== undefined && {
				cameraShake: { degrees: brief.shake, hz: brief.shake_speed }
			}),
			...(requested.passing && { backgroundSpeedKmh: brief.background_speed ?? 100 }),
			...(follow && {
				tracking:
					'Give the main subject id "' +
					follow +
					'". Camera follows this object locally. Choose viewing angles, keep sightlines clear and separate the trees from the walking lane.'
			}),
			duration: brief.duration,
			seed: brief.seed,
			...(brief.roll && { cameraRoll: brief.roll }),
			...(repair && brief.reviewFrames?.length && { frames: brief.reviewFrames }),
			cues,
			repair
		})
	};
}

// Golden has already checked record shape, finite numbers, triples and list limits.
// These short diagnostics are safe to return to the planner for a targeted repair.
export function problems(plan: Proposal, brief?: Brief, instances?: Distribution): string[] {
	const issues: string[] = [];
	const report = (message: string) => {
		if (issues.length < 12) issues.push(message);
	};
	const ids = new Set<string>();
	if (!plan.objects.length) report('Add at least one object to the scene.');
	if (brief?.cues.some((c) => c.motion.trim()) && !plan.actions.length) {
		const path = crossing(brief, plan);
		report(
			path
				? 'No actions. Give ' +
						plan.objects[0].id +
						' one position action from ' +
						path.start +
						' to ' +
						path.end +
						' seconds. Match from to its initial position and move ' +
						(path.direction > 0 ? 'right.' : 'left.')
				: 'No actions for the animation directions. Add the requested object motion or clear unused animation directions.'
		);
	}
	for (const [index, obj] of plan.objects.entries()) {
		for (const field of photometry) {
			const n = obj[field];
			if (n === undefined) continue;
			const [lo, hi] = scalarLimits.get(field)!;
			if (!acceptsField(obj.shape, field) || !Number.isFinite(n) || n < lo || n > hi)
				report(
					'objects[' +
						index +
						'].' +
						field +
						' requires a compatible light and a value in ' +
						lo +
						'..' +
						hi +
						'.'
				);
		}
		if (
			!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(obj.id) ||
			ids.has(obj.id) ||
			['world', 'camera'].includes(obj.id)
		)
			report(
				'objects[' + index + '].id must be unique, start with a letter and avoid camera and world.'
			);
		ids.add(obj.id);
		if (obj.size.some((n) => n < 0.01 || n > 500))
			report('objects[' + index + '].size must be 0.01..500 m.');
		if (obj.color.some((n) => n < 0 || n > 1))
			report('objects[' + index + '].color must be linear RGB in 0..1.');
	}
	const follow = brief?.follow?.trim();
	if (follow && !ids.has(follow))
		report('Follow subject needs an object with id "' + follow + '".');
	const shots = new Set<number>();
	for (const [index, camera] of plan.cameras.entries()) {
		if (shots.has(camera.cue) || (brief && camera.cue >= Math.max(1, brief.cues.length)))
			report('cameras[' + index + '].cue is duplicate or missing from the timeline.');
		shots.add(camera.cue);
		if (Math.hypot(...camera.eye.map((n, i) => n - camera.target[i])) < 0.01)
			report('cameras[' + index + '] needs distinct eye and target.');
	}
	if (brief)
		for (let i = 0; i < Math.max(1, brief.cues.length); i++)
			if (!shots.has(i)) report('Missing camera at cue ' + i + '.');
	for (const [i, a] of plan.actions.entries()) {
		const label = 'actions[' + i + ']';
		const expected = owner(a.channel);
		const target = plan.objects.find((o) => o.id === a.target);
		if (target && !acceptsField(target.shape, a.channel))
			report(
				label +
					' cannot animate ' +
					a.channel +
					' on ' +
					target.shape +
					'. Use power to animate a light.'
			);
		if (!channels.includes(a.channel)) report(label + ' has an unsupported channel.');
		else if (expected ? a.target !== expected && ids.has(a.target) : !ids.has(a.target))
			report(
				label + (expected ? ' must target ' + expected + '.' : '.target is not a declared object.')
			);
		const range = scalarLimits.get(a.channel);
		if (a.channel === 'passing') {
			if (a.from.some((v) => v !== 0) || a.to[1] !== 0 || a.to[2] !== 0 || Math.abs(a.to[0]) < 0.01)
				report(label + ' passing needs from [0,0,0] to [signed repeat metres,0,0].');
			if (plan.actions.some((b, j) => j < i && a.target === b.target && b.channel === 'passing'))
				report(label + ' needs one continuous passing block per object.');
			if (a.target === follow) report(label + ' cannot follow a wrapping landmark.');
		}
		if (range && [a.from[0], a.to[0]].some((n) => n < range[0] || n > range[1]))
			report(label + ' ' + a.channel + ' must be ' + range.join('..') + '.');
		if (a.channel === 'sun' && [a.from, a.to].some((v) => Math.hypot(...v) < 1e-5))
			report(label + ' needs a nonzero sun direction.');
		if (a.end <= a.start || a.start < 0 || (brief && a.end > brief.duration))
			report(label + ' is outside the shot or has no duration.');
		if (
			plan.actions.some(
				(other, j) =>
					j < i &&
					(expected !== null || a.target === other.target) &&
					a.channel === other.channel &&
					a.start < other.end &&
					a.end > other.start
			)
		)
			report(label + ' overlaps an existing action on the same property.');
		if (a.channel === 'size' && [...a.from, ...a.to].some((n) => n < 0.01 || n > 500))
			report(label + ' has an invalid size.');
		if (
			(a.channel === 'color' || colorFields.includes(a.channel)) &&
			[...a.from, ...a.to].some((n) => n < 0 || n > 1)
		)
			report(label + ' has an invalid color.');
	}
	return issues.length ? issues : expansionIssues(routed(plan), brief?.seed ?? 0, instances);
}

// Farthest point along a plane normal, relative to the center. Transform
// the normal into local space using the transpose of stage.wgsl rotation.
export function extentAlong(shape: string, size: Vector, rotation: Vector, normal: Vector) {
	const [x, y, z] = rotation.map((v, i) => ((v * Math.PI) / 180) * (i === 2 ? 1 : -1));
	const [u, v, w] = normal;
	const a = u * Math.cos(z) + v * Math.sin(z),
		b = v * Math.cos(z) - u * Math.sin(z);
	const c = a * Math.sin(y) + w * Math.cos(y);
	const dx = size[0] * 0.5 * (a * Math.cos(y) - w * Math.sin(y));
	const dy = size[1] * 0.5 * (b * Math.cos(x) + c * Math.sin(x));
	const dz = size[2] * 0.5 * (c * Math.cos(x) - b * Math.sin(x));
	const radius = Math.hypot(dx, dz);
	switch (shape) {
		case 'box':
			return Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
		case 'sphere':
			return Math.hypot(radius, dy);
		case 'cylinder':
			return radius + Math.abs(dy);
		case 'cone':
			return Math.max(dy, -dy + radius);
	}
}

export function floorHeight(obj: Proposal['objects'][number]) {
	const extent = extentAlong(obj.shape, obj.size, obj.rotation, [0, -1, 0]);
	if (extent !== undefined) return extent;
	if (!['traveler', 'pine', 'terrain', 'grove', 'ridge'].includes(obj.shape)) return 0;
	return extentAlong('box', [0, obj.size[1], 0], obj.rotation, [0, -1, 0])!;
}

export function floorWarnings(proposal: Proposal) {
	const warnings: string[] = [];
	for (const [index, obj] of proposal.objects.entries()) {
		if (lamps.includes(obj.shape)) continue;
		const bottom = obj.position[1] - floorHeight(obj);
		if (bottom < -0.001)
			warnings.push(
				'objects[' +
					index +
					'] extends ' +
					(-bottom).toFixed(3) +
					' m below the ground in the opening pose.'
			);
	}
	return warnings;
}
