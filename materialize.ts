import {
	type Distribution,
	colorFields,
	locomotion,
	worldField,
	surface,
	lamps,
	shapes,
	photometry,
	trackEndpointKind
} from './library.ts';
import { crossing, openingJumps, positionCountWarning, screenDirection } from './motion.ts';
import type { Brief, Proposal } from './generation.ts';
import {
	problems,
	floorWarnings,
	namedSubject,
	objectCountWarning,
	floorHeight,
	extentAlong,
	stageWarnings,
	prepare,
	routed,
	routingWarnings
} from './generation.ts';
import { initialPose } from './pose.ts';
import { cueFindings, turn } from './cue-checks.ts';

// Only the approved local directions become model input. Keep the host guard
// and the persistent cue IDs with the caller for admission and retiming.
export const inputs = {
	settings: [
		['directions', 'description'],
		['directions', 'seed']
	],
	cueFields: [['scene'], ['motion'], ['camera'], ['cut']]
};
type Text = { Str: string };
type Snapshot = {
	settings: [Text, { Int: number }];
	timeline: {
		duration: number;
		fps: number;
		cues: { id: string; seconds: number; values: [Text, Text, Text, { Bool: boolean }] }[];
	};
};
export function directions({ settings, timeline }: Snapshot): Brief {
	return {
		description: settings[0].Str,
		seed: settings[1].Int,
		duration: timeline.duration,
		cues: timeline.cues.map(({ seconds, values: [scene, motion, camera, cut] }) => ({
			at: seconds,
			scene: scene.Str,
			motion: motion.Str,
			camera: camera.Str,
			cut: cut.Bool
		}))
	};
}

const params = <T extends Record<string, unknown>>(fields: T) =>
	Object.fromEntries(Object.entries(fields).map(([key, parameter]) => [key, { parameter }])) as {
		[K in keyof T]: { parameter: NonNullable<T[K]> };
	};
type WorldParam = { parameter: { Color: number[] } | { Vec3: number[] } | { Float: number } };
function light(channel: string, value: readonly number[]): WorldParam {
	return {
		parameter: colorFields.includes(channel)
			? { Color: [...value, 1] }
			: channel === 'sun'
				? { Vec3: [...value] }
				: { Float: value[0] }
	};
}
const track = (
	target: string,
	property: string,
	from: readonly number[],
	to: readonly number[]
) => {
	const kind = trackEndpointKind(property);
	return params({
		target: { Str: target },
		property: { Enum: property[0].toUpperCase() + property.slice(1) },
		from: { Vec3: [...from] },
		to: { Vec3: [...to] },
		...(kind === 'scalar' && { scalar_from: { Float: from[0] }, scalar_to: { Float: to[0] } }),
		...(kind === 'color' && {
			color_from: { Color: [...from, 1] },
			color_to: { Color: [...to, 1] }
		})
	});
};
function block(
	label: string,
	startFrame: number,
	endFrame: number,
	tracks: ReturnType<typeof track>[]
) {
	if (endFrame <= startFrame) throw Error('Block ' + label + ' must occupy at least one frame.');
	return { label, startFrame, endFrame, fields: { tracks: { collection: tracks } } };
}
function layer(label: string, group: string, clips: ReturnType<typeof block>[]) {
	return { label, fields: params({ group: { Str: group } }), clips };
}

// Build the fine-grained editing representation without touching the live scene.
// Every clip endpoint is snapped once in sequence coordinates.
export function materialize(proposal: Proposal, brief: Brief, fps: number) {
	if (!Number.isInteger(fps) || fps <= 0 || fps > 1000) throw Error('Invalid timeline frame rate.');
	const frame = (seconds: number) => Math.round(seconds * fps);
	const end = frame(brief.duration);
	if (!Number.isSafeInteger(end) || end <= 0) throw Error('The sequence needs at least one frame.');
	const instances: Distribution = [];
	const pose = initialPose(proposal, brief, instances);
	const objects = pose.objects.map((obj) => {
		const fields = params(obj);
		if (obj.shape.Int === 11) {
			const part = proposal.objects.find((o) => o.id === obj.key.Str);
			if (!part?.vertices || !part.faces) throw Error('Missing custom mesh.');
			const mesh: Record<string, { Vec3: number[] }> = {};
			for (let i = 0; i < 8; i++)
				mesh['vertex_' + i] = { Vec3: [...(part.vertices[i] ?? [0, 0, 0])] };
			for (let i = 0; i < 8; i++) mesh['face_' + i] = { Vec3: [...(part.faces[i] ?? [0, 0, 0])] };
			Object.assign(fields, { mesh: { folder: params(mesh) } });
		}
		return fields;
	});
	const world: Record<string, WorldParam> = {};
	const normalized = routed(proposal);
	const actions = (id: string) =>
		normalized.actions.filter((a) => a.target === id).sort((a, b) => a.start - b.start);
	const lighting = actions('world');
	for (const a of lighting) world[worldField(a.channel)] ??= light(a.channel, a.from);
	const roll = actions('camera');
	const camera = {
		...pose.camera,
		shake_clock: { Vec3: [0, 0, 0] },
		...(roll.length ? { roll: { Float: roll[0].from[0] } } : {})
	};
	const settings = {
		camera: { folder: params(camera) },
		objects: { collection: objects },
		...(lighting.length ? { world: { folder: world } } : {})
	};
	const cameras = [...proposal.cameras].sort((a, b) => a.cue - b.cue);
	const cameraBlocks: ReturnType<typeof block>[] = [];
	const subject = proposal.objects.find((o) => o.id === brief.follow?.trim());
	const moves = subject
		? actions(subject.id).filter((a) => a.channel === 'position' || a.channel === 'size')
		: [];
	const boundaries = [...new Set(moves.flatMap((a) => [frame(a.start), frame(a.end)]))].sort(
		(a, b) => a - b
	);
	const mix = (from: readonly number[], to: readonly number[], t: number) =>
		from.map((x, k) => x + (to[k] - x) * t);
	// Sample the subject at each camera endpoint. Endpoints on the left of a
	// discontinuity still belong to the outgoing action.
	const follow = (
		a: Proposal['cameras'][number],
		b: Proposal['cameras'][number],
		at: number,
		u: number,
		left: boolean
	) => {
		if (!subject) return left ? b : a;
		let target = subject.position,
			size = subject.size;
		for (const move of moves) {
			const begin = frame(move.start),
				finish = frame(move.end);
			if (at < begin || (at === begin && left)) continue;
			const progress = Math.min(1, (at - begin) / Math.max(1, finish - begin));
			const value = mix(move.from, move.to, progress * progress * (3 - 2 * progress));
			if (move.channel === 'position') target = value;
			else size = value;
		}
		const t = u * u * (3 - 2 * u);
		const fov = a.fov + (b.fov - a.fov) * t;
		const offset = (c: typeof a) => c.eye.map((v, k) => v - c.target[k]);
		const direction = mix(offset(a), offset(b), t);
		const length = Math.hypot(...direction);
		if (length < 0.01)
			throw Error('Use a camera cut between opposing views when following ' + subject.id + '.');
		// Preserve shot angles and moderate the distance for a readable subject.
		const extent = Math.max(...size) / (2 * Math.tan((fov * Math.PI) / 360));
		const distance = Math.min(extent / 0.32, Math.max(extent / 0.68, length));
		const eye = target.map((v, k) => v + (direction[k] * distance) / length);
		return { target, eye, fov };
	};
	const shot = (start: number, stop: number, index: number, next: number) => {
		let begin = start;
		for (const finish of [...boundaries.filter((n) => n > start && n < stop), stop]) {
			const at = (n: number, left: boolean) =>
				follow(cameras[index], cameras[next], n, (n - start) / Math.max(1, stop - start), left);
			const a = at(begin, false),
				b = at(finish, true);
			if (!begin && subject) {
				camera.eye.Vec3 = [...a.eye];
				camera.target.Vec3 = [...a.target];
			}
			cameraBlocks.push(
				block('Camera ' + (index + 1), begin, finish, [
					track('camera', 'eye', a.eye, b.eye),
					track('camera', 'target', a.target, b.target),
					track('camera', 'fov', [a.fov, 0, 0], [b.fov, 0, 0]),
					// An editable source-time curve keeps the same camera shake on
					// repeated seeks, after cue retiming, in both outputs and in review.
					track(
						'camera',
						'clock',
						[0, begin / fps, (finish - begin) / fps],
						[1, begin / fps, (finish - begin) / fps]
					)
				])
			);
			begin = finish;
		}
	};
	const first = frame(brief.cues[0]?.at ?? 0);
	if (first > 0) shot(0, first, 0, 0);
	for (const [i] of cameras.entries()) {
		const start = frame(brief.cues[i]?.at ?? 0);
		const next = brief.cues[i + 1];
		if (start === end && !next) break;
		// Hold through the last frame before a cut. The next shot owns the cut frame.
		shot(start, next ? frame(next.at) : end, i, next && !next.cut ? i + 1 : i);
	}
	const single = (a: Proposal['actions'][number]) =>
		block(a.target + ' ' + a.channel, frame(a.start), frame(a.end), [
			track(a.target, a.channel, a.from, a.to)
		]);
	cameraBlocks.push(...roll.map(single));
	const layers = [layer('Camera', 'camera', cameraBlocks)];
	if (lighting.length) layers.push(layer('Environment', 'world', lighting.map(single)));
	let index = 0;
	for (const [i, obj] of proposal.objects.entries()) {
		const moves = actions(obj.id);
		for (const instance of instances[i]) {
			const { id, shape, size, group } = instance;
			const objFields = objects[index++];
			const rig = shape === 'traveler' || shape === 'bird';
			let phase = instance.phase;
			const turn = rig && !moves.some((a) => a.channel === 'rotation');
			const clips = moves.map((spec) => {
				const a = instance.move(spec);
				if (a.channel === 'passing') {
					const start = frame(a.start),
						stop = frame(a.end);
					const duration = (stop - start) / fps;
					return block(id + ' passing', start, stop, [
						track(id, 'passing', [0, duration, a.to[0]], [1, duration, a.to[0]])
					]);
				}
				const tracks = [track(id, a.channel, a.from, a.to)];
				if (surface.includes(a.channel) && !(a.channel in objFields))
					Object.assign(objFields, params({ [a.channel]: { Float: a.from[0] } }));
				if (rig && a.channel === 'position') {
					const { heading, cycles } = locomotion(shape, size, a.from, a.to);
					if (phase + cycles > 1000)
						throw Error(
							'Travel exceeds 1000 cycles. Reduce the distance or increase the subject size.'
						);
					tracks.push(track(id, 'cycle', [phase, 0, 0], [phase + cycles, 0, 0]));
					phase += cycles;
					if (turn && cycles > 1e-6) {
						const yaw = [0, heading, 0];
						tracks.push(track(id, 'rotation', yaw, yaw));
					}
				}
				return block(id + ' ' + a.channel, frame(a.start), frame(a.end), tracks);
			});
			if (clips.length) layers.push(layer(id, group ?? id, clips));
		}
	}
	if (layers.reduce((n, l) => n + l.clips.length, 0) > 161)
		throw Error('Too many animation blocks. Simplify the motion or align it to camera cues.');
	return { settings, layers };
}

// Keep the service reply shallow even for deeply nested native track rows.
// The trusted caller joins clips by their layer index after wire validation.
export function composeGeneration<P extends Proposal>({
	request,
	result
}: {
	request: Brief & { fps?: number; review_rounds?: number; roll?: number };
	result: { proposal: P };
}) {
	const { proposal } = result;
	const issues: string[] = [];
	const response = { proposal, issues, repairLimit: request.review_rounds ?? 2 };

	try {
		const draft = compiled(proposal, request, request.fps ?? 60);
		const frames = reviewFrames(request, draft.layers, request.fps ?? 60);
		const { warnings } = checkDraft(request, proposal, frames, draft);
		const clips = draft.layers.flatMap(({ clips }, layer) =>
			clips.map((clip) => ({ ...clip, layer }))
		);
		const count = (n: number, name: string) => n + ' ' + name + (n === 1 ? '' : 's');
		return {
			...response,
			warnings,
			settings: draft.settings,
			reviewFrames: frames,
			layers: draft.layers.map(({ label, fields }) => ({ label, fields })),
			clips,
			summary:
				count(draft.settings.objects.collection.length, 'object') +
				', ' +
				count(draft.layers.length, 'layer') +
				' and ' +
				count(clips.length, 'block') +
				'.'
		};
	} catch (error) {
		return {
			...response,
			issues: (error instanceof Error ? error.message : 'Invalid scene.')
				.split('\n')
				.slice(0, 12)
				.map((x) => x.slice(0, 200)),
			warnings: [],
			summary: 'The scene needs corrections.'
		};
	}
}

// Front-load the shot boundaries. A cut consumes two slots or none.
// Then cover action boundaries, midpoints and shorter intervals within budget.
function reviewFrames(
	request: Brief,
	layers: ReturnType<typeof materialize>['layers'],
	fps: number
) {
	const last = Math.round(request.duration * fps) - 1;
	const frames = new Set([0, last]);
	const add = (...values: number[]) => {
		const fresh = values.filter((frame) => frame >= 0 && frame <= last && !frames.has(frame));
		if (frames.size + fresh.length <= 8) for (const frame of fresh) frames.add(frame);
	};
	for (const cue of request.cues)
		if (cue.cut) {
			const at = Math.round(cue.at * fps);
			add(at - 1, at);
		}
	for (const [i, cue] of request.cues.entries()) {
		const next = request.cues[i + 1];
		if (!next || !turn(cue.camera)) continue;
		const a = Math.round(cue.at * fps),
			b = Math.round(next.at * fps);
		add(a, Math.floor((a + b) / 2), Math.min(last, b));
	}
	const actions = layers.slice(1).flatMap((l) => l.clips);
	for (const { startFrame, endFrame } of actions) add(startFrame, Math.min(last, endFrame));
	for (const { startFrame, endFrame } of actions) add(Math.floor((startFrame + endFrame) / 2));
	for (const cue of request.cues) add(Math.round(cue.at * fps));
	for (const { startFrame, endFrame } of layers[0].clips)
		add(Math.floor((startFrame + endFrame) / 2));
	return [...frames].sort((a, b) => a - b);
}

// Match the native XYZ stage convention and shortest quaternion arc in review frames.
function rotationAt(from: number[], to: number[], t: number) {
	if (t <= 0) return from;
	if (t >= 1) return to;
	const quaternion = (angles: number[]) => {
		const [x, y, z] = angles.map((a, i) => (a * Math.PI) / (i === 2 ? 360 : -360));
		const [sx, sy, sz] = [x, y, z].map(Math.sin);
		const [cx, cy, cz] = [x, y, z].map(Math.cos);
		return [
			sx * cy * cz - cx * sy * sz,
			cx * sy * cz + sx * cy * sz,
			cx * cy * sz - sx * sy * cz,
			cx * cy * cz + sx * sy * sz
		];
	};
	const a = quaternion(from),
		b = quaternion(to);
	const dot = a.reduce((sum, n, i) => sum + n * b[i], 0);
	const angle = Math.acos(Math.min(1, Math.abs(dot)));
	const weight = (u: number) => (angle < 1e-6 ? u : Math.sin(u * angle) / Math.sin(angle));
	const q = a.map((v, i) => v * weight(1 - t) + (dot < 0 ? -1 : 1) * b[i] * weight(t));
	const norm = Math.hypot(...q);
	const [x, y, z, w] = q.map((n) => n / norm);
	const pitch = 2 * (w * y - z * x);
	const degrees = 180 / Math.PI;
	if (Math.abs(pitch) > 1 - 1e-12)
		return [
			0,
			-Math.sign(pitch) * 90,
			Math.atan2(2 * (w * z - x * y), 1 - 2 * (x * x + z * z)) * degrees
		];
	return [
		-Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) * degrees,
		-Math.asin(pitch) * degrees,
		Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * degrees
	];
}

// Evaluate the same frame-aligned, non-overlapping tracks used by the draft.
// Completed motion holds its last value until a later block takes ownership.
// A contact sheet samples one draft repeatedly under the host's short
// service time slices. Retain at most one expansion. Only pose values
// change while sampling. The key excludes prompts and review images.
let cache: { key: string; draft: ReturnType<typeof materialize> } | undefined;
function compiled(proposal: Proposal, brief: Brief, fps: number) {
	const key = JSON.stringify([
		proposal,
		brief.seed,
		brief.follow,
		brief.duration,
		fps,
		brief.cues.map((c) => [c.at, c.cut, !!c.motion.trim()])
	]);
	if (cache?.key !== key) cache = { key, draft: materialize(proposal, brief, fps) };
	return cache.draft;
}

export function sampleGeneration({
	request,
	proposal,
	frame
}: {
	request: Brief & { fps?: number };
	proposal: Proposal;
	frame: number;
}) {
	const fps = request.fps ?? 60;
	if (!Number.isInteger(frame) || frame < 0 || frame >= Math.round(request.duration * fps))
		throw Error('Review frame outside the shot.');
	const draft = compiled(proposal, request, fps);
	return { settings: evaluatePose(draft, frame, copySettings(draft)) };
}

type Draft = ReturnType<typeof materialize>;
function copySettings(draft: Draft): Draft['settings'] {
	return JSON.parse(JSON.stringify(draft.settings));
}
function evaluatePose(draft: Draft, frame: number, settings: Draft['settings']) {
	const layers = draft.layers;
	const camera = settings.camera.folder;
	const objects = new Map(settings.objects.collection.map((obj) => [obj.key.parameter.Str, obj]));
	for (const layer of layers)
		for (const clip of layer.clips) {
			if (frame < clip.startFrame) continue;
			// Golden's new Progress curve has horizontal cubic handles at thirds.
			const u = Math.min(1, (frame - clip.startFrame) / (clip.endFrame - clip.startFrame));
			const t = u * u * (3 - 2 * u);
			for (const field of clip.fields.tracks.collection) {
				const from = field.from.parameter.Vec3,
					to = field.to.parameter.Vec3;
				const property = field.property.parameter.Enum;
				const value =
					property === 'Rotation'
						? rotationAt(from, to, t)
						: from.map((v, i) => v + (to[i] - v) * t);
				if (field.target.parameter.Str === 'camera') {
					if (property === 'Eye') camera.eye.parameter.Vec3 = value;
					else if (property === 'Target') camera.target.parameter.Vec3 = value;
					else if (property === 'Fov') camera.fov.parameter.Float = value[0];
					else if (property === 'Clock') camera.shake_clock.parameter.Vec3 = value;
					else if (property === 'Roll') camera.roll = { parameter: { Float: value[0] } };
					else throw Error('Unsupported camera track.');
				} else if (field.target.parameter.Str === 'world' && settings.world) {
					const channel = property.toLowerCase();
					settings.world.folder[worldField(channel)] = light(channel, value);
				} else {
					const obj = objects.get(field.target.parameter.Str);
					if (!obj) throw Error('Missing motion target.');
					if (property === 'Position') obj.position.parameter.Vec3 = value;
					else if (property === 'Passing') obj.passing = { parameter: { Vec3: value } };
					else if (property === 'Rotation') obj.rotation.parameter.Vec3 = value;
					else if (property === 'Size') obj.size.parameter.Vec3 = value;
					else if (property === 'Color') obj.color.parameter.Color = [...value, 1];
					else if (
						['Emission', 'Roughness', 'Cycle'].includes(property) ||
						photometry.some((n) => n === property.toLowerCase())
					)
						Object.assign(obj, params({ [property.toLowerCase()]: { Float: value[0] } }));
					else throw Error('Unsupported object track.');
				}
			}
		}
	return settings;
}

type StagePose = ReturnType<typeof sampleGeneration>['settings'];
type StageObject = StagePose['objects']['collection'][number];

// Match the compute pass without modifying anchors in the editable scene.
export function stagePosition(obj: StageObject, speed: number) {
	const at = obj.position.parameter.Vec3;
	if (!obj.passing) return at;
	const [progress, seconds, repeat] = obj.passing.parameter.Vec3;
	const period = Math.abs(repeat);
	if (period < 0.01) return at;
	const time =
		seconds * (0.5 - Math.sin(Math.asin(Math.max(-1, Math.min(1, 1 - 2 * progress))) / 3));
	const x = at[0] + (Math.sign(repeat) * time * speed) / 3.6;
	return [x - period * Math.floor(x / period + 0.5), at[1], at[2]];
}

// Test the sightline against the lower envelope of the stage's tessellated
// hills. Only flag unrotated terrain. Gaps between samples can miss a hill,
// so the contact sheet remains authoritative for visibility.
function obstruction(
	objects: StageObject[],
	origin: number[],
	point: number[],
	speed: number,
	subject: StageObject
) {
	for (const obj of objects) {
		if (obj === subject || obj.rotation.parameter.Vec3.some((n) => n !== 0)) continue;
		// Intersect the center sightline with opaque axis-aligned boxes.
		// Exclude the camera and subject volumes at the ends of the ray.
		if (obj.shape.parameter.Int === 0) {
			const center = stagePosition(obj, speed);
			const half = obj.size.parameter.Vec3.map((v) => v / 2);
			let near = -Infinity,
				far = Infinity;
			for (let axis = 0; axis < 3; axis++) {
				const v = point[axis],
					c = center[axis] - origin[axis],
					h = half[axis];
				if (Math.abs(v) < 1e-8) {
					if (Math.abs(c) >= h) {
						far = -Infinity;
						break;
					}
					continue;
				}
				const a = (c - h) / v,
					b = (c + h) / v;
				near = Math.max(near, Math.min(a, b));
				far = Math.min(far, Math.max(a, b));
			}
			if (
				near > 0 &&
				near < far &&
				far < 1 - Math.max(...subject.size.parameter.Vec3) / (2 * Math.hypot(...point))
			)
				return obj.key.parameter.Str;
			continue;
		}
		if (obj.shape.parameter.Int !== 5) continue;
		const [x, y, z] = stagePosition(obj, speed);
		const [w, h, d] = obj.size.parameter.Vec3;
		for (let i = 1; i <= 12; i++) {
			const t = i / 12;
			const u = (2 * Math.abs(origin[0] + point[0] * t - x)) / w;
			const v = (2 * Math.abs(origin[2] + point[2] * t - z)) / d;
			// Allow one full mesh cell for interpolation on each axis.
			const a = u + 2 / 15,
				b = v + 2 / 15;
			if (a >= 1 || b >= 1) continue;
			const low = y + h * (0.6 * (1 - a * a) * (1 - b * b) - 0.5);
			if (origin[1] + point[1] * t < low) return obj.group?.parameter.Str ?? obj.key.parameter.Str;
		}
	}
}

// Match the camera basis in stage.wgsl. The horizontal displacement is in
// half-heights, so its sign is independent of the media aspect ratio.
function projection(pose: StagePose, roll: number) {
	const { eye, target, fov } = pose.camera.folder;
	const origin = eye.parameter.Vec3;
	const relative = (v: number[]) => v.map((x, i) => x - origin[i]);
	const unit = (v: number[], fallback: number[]) => {
		const n = Math.hypot(...v);
		return n < 1e-6 ? fallback : v.map((x) => x / n);
	};
	const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);
	const forward = unit(relative(target.parameter.Vec3), [0, 0, 1]);
	const [x, y, z] = forward;
	const side = unit([z, 0, -x], [1, 0, 0]);
	const up = [y * side[2], z * side[0] - x * side[2], -y * side[0]];
	const angle = ((pose.camera.folder.roll?.parameter.Float ?? roll) * Math.PI) / 180;
	const right = side.map((s, i) => s * Math.cos(angle) + up[i] * Math.sin(angle));
	const vertical = up.map((u, i) => u * Math.cos(angle) - side[i] * Math.sin(angle));
	const slope = Math.tan((fov.parameter.Float * Math.PI) / 360);
	return { origin, relative, dot, forward, right, vertical, slope };
}

// A center inside the frame does not guarantee a visible silhouette.
// Test the support of the oriented solid against each frustum plane.
function cropAxis(
	view: ReturnType<typeof projection>,
	point: number[],
	obj: StageObject,
	aspect?: number
) {
	const { forward, right, vertical, dot, slope } = view;
	const shape = shapes[obj.shape.parameter.Int];
	if (!['sphere', 'box', 'cone', 'cylinder'].includes(shape)) return;
	const clips = (axis: number[], limit: number) =>
		[-1, 1].some((sign) => {
			const normal = axis.map((v, i) => sign * v - limit * forward[i]);
			const extent = extentAlong(
				shape,
				obj.size.parameter.Vec3,
				obj.rotation.parameter.Vec3,
				normal
			)!;
			return dot(point, normal) + extent > 1e-6;
		});
	if (clips(vertical, slope)) return 'vertically';
	if (aspect !== undefined && clips(right, slope * aspect)) return 'horizontally';
}

function projectedX(
	pose: ReturnType<typeof sampleGeneration>['settings'],
	roll: number,
	ids: string[],
	report?: (
		id: string,
		message: string,
		center: number[] | undefined,
		severity: 'small' | 'cropped' | 'hidden'
	) => void,
	speed = 100,
	aspect?: number,
	subject?: string
) {
	const view = projection(pose, roll);
	const { origin, relative, dot, forward, right, vertical, slope } = view;
	return ids.map((id) => {
		const obj = pose.objects.collection.find((o) => o.key.parameter.Str === id)!;
		const point = relative(stagePosition(obj, speed));
		const depth = dot(point, forward);
		if (report && (obj.shape.parameter.Int === 10 || id === subject)) {
			const y = dot(point, vertical);
			const height = obj.size.parameter.Vec3[1];
			const crop = id === subject ? cropAxis(view, point, obj, aspect) : undefined;
			if (
				depth <= 0 ||
				Math.abs(y) > slope * depth + height / 2 ||
				Math.abs(dot(point, right)) > slope * depth * (aspect ?? 16 / 9) + height / 2
			)
				report(id, 'may be outside the shot.', obj.position.parameter.Vec3, 'hidden');
			else if (crop)
				report(id, 'may be cropped ' + crop + '.', obj.position.parameter.Vec3, 'cropped');
			else if (
				obj.shape.parameter.Int === 10 &&
				Math.abs(y) + height * 0.5 > slope * depth &&
				Math.abs(y) > height * 0.2
			)
				report(id, 'may be cropped vertically.', obj.position.parameter.Vec3, 'cropped');
			else if (height / (2 * slope * depth) < (obj.shape.parameter.Int === 10 ? 0.12 : 0.03))
				report(
					id,
					obj.shape.parameter.Int === 10
						? 'is under 12% of frame height. Move the camera closer.'
						: 'is under 3% of frame height. Check subject scale.',
					undefined,
					'small'
				);
			const blocker = depth > 0 && obstruction(pose.objects.collection, origin, point, speed, obj);
			if (blocker)
				report(
					id,
					'is blocked by ' + blocker + '. Clear the camera sightline.',
					undefined,
					'hidden'
				);
		}
		return depth <= 0 ? null : Number((dot(point, right) / (slope * depth)).toFixed(3));
	});
}

// Test the projected motion of one subject, even when its requested crossing
// was split into multiple segments by the provider.
function movesSubject(proposal: Proposal, target: string) {
	return !proposal.objects.some((o) => o.id === target && lamps.includes(o.shape));
}
function directionWarnings(request: Parameters<typeof prepare>[0], proposal: Proposal) {
	const moves = proposal.actions.filter(
		(a) => a.channel === 'position' && movesSubject(proposal, a.target)
	);
	if (!moves.length || request.follow?.trim() === moves[0].target) return [];
	const interval = moves.length === 1 ? moves[0] : crossing(request, proposal);
	if (!interval || moves.some((m) => m.target !== moves[0].target)) return [];
	const direction = screenDirection(request);
	if (!direction) return [];
	const right = direction > 0;
	const move = moves[0],
		fps = request.fps ?? 60;
	if (request.cues.some((c) => c.cut && c.at > interval.start && c.at < interval.end)) return [];
	const start = Math.round(interval.start * fps),
		end = Math.round(interval.end * fps) - 1;
	if (end <= start) return [];
	const [a, b] = [start, end].map(
		(frame) =>
			projectedX(sampleGeneration({ request, proposal, frame }).settings, request.roll ?? 0, [
				move.target
			])[0]
	);
	if (a === null || b === null)
		return [
			move.target +
				' is behind the camera during the move. Check frames ' +
				start +
				' and ' +
				end +
				'.'
		];
	if ((b - a) * direction > 0.001) {
		const opening = request.cues.find((c) => Math.round(c.at * fps) === start);
		const side = opening?.scene
			.match(/\bstarts? (?:on (?:the )?)?(left|right)\b/i)?.[1]
			.toLowerCase();
		if (side === (right ? 'left' : 'right') && a * direction >= -0.02)
			return [
				move.target +
					' must start on the ' +
					side +
					' of frame ' +
					start +
					'. Fit the whole path in the opening view.'
			];
		const arrival = request.cues.find((c) => Math.round(c.at * fps) === end + 1);
		const destination = arrival?.scene
			.match(/^\s*(?:end|finish)s? on (?:the )?(left|right)\b/i)?.[1]
			.toLowerCase();
		if (destination === (right ? 'right' : 'left') && b * direction <= 0.02)
			return [
				move.target +
					' must end on the ' +
					destination +
					' of frame ' +
					end +
					'. Fit both endpoints of the move.'
			];
		return [];
	}
	return [
		move.target +
			' at frames ' +
			start +
			' to ' +
			end +
			' moves from screen X ' +
			a +
			' to ' +
			b +
			'. Expected ' +
			(right ? 'left to right (increasing X)' : 'right to left (decreasing X)') +
			'. Adjust camera or path.'
	];
}

// On a revision only, solve a simple wide shot locally when the model
// clips either endpoint or projects the motion backwards. Keep the path and cut.
export function reframeMove<P extends Proposal>(
	request: Parameters<typeof prepare>[0],
	proposal: P
) {
	const direction = screenDirection(request);
	const [cue, next] = request.cues;
	const [move] = proposal.actions;
	if (
		!request.previous ||
		!direction ||
		request.follow?.trim() ||
		request.roll ||
		proposal.objects.length !== 1 ||
		proposal.actions.length !== 1 ||
		move.channel !== 'position' ||
		!cue ||
		!/^\s*(?:wide(?: shot)?[.]?)?\s*$/i.test(cue.camera) ||
		/\b(camera|eye|target|pan|track|orbit|dolly|overhead|angle|locked|fixed|lens|fov)\b/i.test(
			request.description + ' ' + cue.scene
		) ||
		(next && (!next.cut || move.end > next.at))
	)
		return;
	const draft = compiled(proposal, request, request.fps ?? 60);
	const edges = motionEdges(move, request.fps ?? 60);
	if (
		!directionWarnings(request, proposal).length &&
		!visibility(request, draft, edges, move.target).size
	)
		return;
	const { from, to } = move;
	const dx = to[0] - from[0],
		dz = to[2] - from[2];
	const span = Math.hypot(dx, dz);
	if (span < 0.01) return;
	const target = from.map((v, i) => (v + to[i]) / 2);
	const shot = proposal.cameras.find((c) => c.cue === 0)!;
	const aspect = request.frameSize ? request.frameSize.width / request.frameSize.height : 16 / 9;
	const radius = Math.hypot(...proposal.objects[0].size) / 2;
	const halfHeight = Math.max((span / 2 + radius) / aspect, Math.abs(to[1] - from[1]) / 2 + radius);
	// Long crossings can push the whole path into the stage mist. With an
	// unconstrained lens, widen up to 82 degrees to keep the near edge
	// within 14 m (about 80% contrast in the default atmosphere).
	const extent = 1.12 * halfHeight;
	const fov = Math.max(shot.fov, Math.min(82, (360 * Math.atan(extent / 14)) / Math.PI));
	const distance = radius + extent / Math.tan((fov * Math.PI) / 360);
	// +Y is up. Project the path onto camera right, reversing for leftward motion.
	const eye = [
		target[0] + (direction * dz * distance) / span,
		target[1],
		target[2] - (direction * dx * distance) / span
	];
	if (eye.some((n) => !Number.isFinite(n) || Math.abs(n) > 1000)) return;
	return {
		...proposal,
		cameras: proposal.cameras.map((c) => (c.cue === 0 ? { ...c, eye, target, fov } : c))
	};
}

// Compare the projected scale of the *same* subject on the two sides of
// each close cut, independent of which frames fit on the review sheet.
function missedCloseCuts(request: Parameters<typeof prepare>[0], proposal: Proposal, draft: Draft) {
	const fps = request.fps ?? 60;
	const problems: { cue: number; message: string; center: number[]; radius: number }[] = [];
	const subjects = proposal.objects.filter((o) => shapes.includes(o.shape) || o.shape === 'mesh');
	let pose: Draft['settings'] | undefined;
	for (const [i, cue] of request.cues.entries()) {
		const at = Math.round(cue.at * fps);
		if (
			!cue.cut ||
			at < 1 ||
			at >= Math.round(request.duration * fps) ||
			!/\b(?:close[ -]?up|closer? shot|tighter shot|near shot)\b/i.test(cue.camera) ||
			/\b(?:no|never|avoid|without|not|don't|instead|wide)\b/i.test(cue.camera)
		)
			continue;
		const words = new Set(cue.camera.toLowerCase().match(/[a-z][a-z0-9_-]*/g));
		const named = subjects.filter((o) => words.has(o.id.toLowerCase()));
		const id =
			named.length === 1
				? named[0].id
				: named.length
					? undefined
					: request.follow?.trim() || (subjects.length === 1 ? subjects[0].id : undefined);
		if (!id) continue;
		pose ??= copySettings(draft);
		const measure = (frame: number, settings: Draft['settings']) => {
			const sample = evaluatePose(draft, frame, settings);
			const subject = sample.objects.collection.find((o) => o.key.parameter.Str === id);
			if (!subject) return;
			const center = stagePosition(subject, request.background_speed ?? 100);
			const view = projection(sample, request.roll ?? 0);
			const { dot, relative, forward, slope } = view;
			const depth = dot(relative(center), forward);
			const size = subject.size.parameter.Vec3;
			// A sphere fits inside its longest diameter. Using the box diagonal
			// for it can put the corrected camera back in the wide shot.
			const radius =
				(subject.shape.parameter.Int === 1 ? Math.max(...size) : Math.hypot(...size)) / 2;
			const aspect = request.frameSize
				? request.frameSize.width / request.frameSize.height
				: undefined;
			const crop = cropAxis(view, relative(center), subject, aspect);
			const scale = depth > 0 ? radius / (slope * depth) : 0;
			return { center, radius, scale, crop, coverage: scale / Math.min(1, aspect ?? 1) };
		};
		const before = measure(at - 1, pose),
			after = measure(at, pose);
		if (!before || !after) continue;
		if (!after.scale) {
			problems.push({
				cue: i,
				center: after.center,
				radius: after.radius,
				message:
					id + ' is behind the camera at frame ' + at + '. Aim the incoming shot at the subject.'
			});
			continue;
		}
		if (!before.scale) continue;
		// 1.5 times the projected area is a modest, visible step in scale.
		const ratio = after.scale / before.scale;
		// A tiny subject may grow substantially yet still read as a wide shot.
		// Relative cues ("closer shot") need only the change in scale.
		const loose = /\bclose[ -]?up\b/i.test(cue.camera) && after.coverage < 0.2;
		if (after.crop || loose || ratio < Math.sqrt(1.5))
			problems.push({
				cue: i,
				center: after.center,
				radius: after.radius,
				message:
					id +
					(after.crop
						? ' is cropped ' + after.crop + ' at the cut across frames '
						: ' needs a closer shot across frames ') +
					(at - 1) +
					' and ' +
					at +
					'. Projected scale is ' +
					Math.round(100 * ratio) +
					'% of the previous shot. ' +
					(after.crop
						? 'Keep the full subject inside the shot.'
						: loose
							? 'Subject is under 20% of the short frame dimension. Move closer.'
							: 'Move the incoming camera closer or narrow its FOV.')
			});
	}
	return problems;
}

// Only move a free, final cut onto a single stationary subject. Preserve
// the incoming viewing direction, lens, outgoing shot and every action.
export function reframeClose<P extends Proposal>(
	request: Parameters<typeof prepare>[0],
	proposal: P
) {
	const index = request.cues.length - 1,
		cue = request.cues[index];
	if (
		!request.previous ||
		!cue?.cut ||
		!/^\s*(?:close[ -]?up|closer? shot|near shot|tighter shot)\.?\s*$/i.test(cue.camera) ||
		request.currentScene ||
		request.follow?.trim() ||
		request.roll ||
		proposal.objects.length !== 1 ||
		/\b(?:camera|eye|target|track|pan|orbit|dolly|overhead|angle|locked|fixed|fov|lens|distance|framing|zoom|mm|met(?:er|re)s?)\b|\d/i.test(
			[request.description, ...request.cues.flatMap((c) => [c.scene, c.motion])].join(' ')
		) ||
		proposal.actions.some(
			(a) => a.end > cue.at && ['position', 'size', 'passing', 'roll'].includes(a.channel)
		)
	)
		return;
	const draft = compiled(proposal, request, request.fps ?? 60);
	const miss = missedCloseCuts(request, proposal, draft).find((m) => m.cue === index);
	const shot = proposal.cameras.find((c) => c.cue === index);
	if (!miss || !shot) return;
	const { center: target, radius } = miss;
	const offset = shot.eye.map((n, k) => n - shot.target[k]);
	const aspect = request.frameSize ? request.frameSize.width / request.frameSize.height : 16 / 9;
	// Fit the bounding sphere inside 70% of the shorter frame dimension.
	const slope = 0.7 * Math.min(1, aspect) * Math.tan((shot.fov * Math.PI) / 360);
	const distance = radius * Math.hypot(1, 1 / slope);
	const scale = distance / Math.hypot(...offset);
	const eye = target.map((n, k) => n + offset[k] * scale);
	if ([...eye, ...target].some((n) => !Number.isFinite(n) || Math.abs(n) > 1000)) return;
	return {
		...proposal,
		cameras: proposal.cameras.map((c) => (c === shot ? { ...c, eye, target } : c))
	};
}

function assessCues(request: Parameters<typeof prepare>[0], proposal: Proposal, draft: Draft) {
	const cache = new Map<number, { eye: number[]; target: number[]; fov: number }>();
	return cueFindings(request, proposal, request.fps ?? 60, (frame) => {
		const prior = cache.get(frame);
		if (prior) return prior;
		// The first layer owns the camera. Skip object motion when checking only the lens and orientation.
		const settings = {
			camera: {
				folder: params({
					eye: { Vec3: [0, 0, 0] },
					target: { Vec3: [0, 0, 0] },
					fov: { Float: 0 },
					shake_clock: { Vec3: [0, 0, 0] }
				})
			},
			objects: { collection: [] }
		};
		const { eye, target, fov } = evaluatePose(
			{ ...draft, layers: [draft.layers[0]] },
			frame,
			settings
		).camera.folder;
		const view = {
			eye: eye.parameter.Vec3,
			target: target.parameter.Vec3,
			fov: fov.parameter.Float
		};
		cache.set(frame, view);
		return view;
	});
}

function motionEdges(move: Proposal['actions'][number], fps: number) {
	return [Math.round(move.start * fps), Math.round(move.end * fps) - 1];
}

type RevisionRequest = Parameters<typeof prepare>[0];

// Visibility is ordered by how much of the shot survives. Compare at the
// same frame, including frames that fell off one of the two contact sheets.
function visibility(request: RevisionRequest, draft: Draft, frames: number[], id: string) {
	const pose = copySettings(draft);
	const aspect = request.frameSize ? request.frameSize.width / request.frameSize.height : undefined;
	const issues = new Map<number, { rank: number; message: string }>();
	for (const frame of frames) {
		projectedX(
			evaluatePose(draft, frame, pose),
			request.roll ?? 0,
			[id],
			(_, msg, _center, severity) => {
				const rank = { small: 1, cropped: 2, hidden: 3 }[severity];
				if (rank > (issues.get(frame)?.rank ?? 0))
					issues.set(frame, { rank, message: 'Frame ' + frame + ': ' + id + ' ' + msg });
			},
			request.background_speed,
			aspect,
			id
		);
	}
	return issues;
}

function primarySubject(request: RevisionRequest, proposal: Proposal) {
	const explicit = request.follow?.trim() || namedSubject(request);
	if (explicit && proposal.objects.some((o) => o.id === explicit)) return explicit;
	const movers = new Set(
		proposal.actions
			.filter((a) => a.channel === 'position' && movesSubject(proposal, a.target))
			.map((a) => a.target)
	);
	if (movers.size === 1) return [...movers][0];
	const people = proposal.objects.filter((o) => o.shape === 'traveler');
	if (people.length === 1) return people[0].id;
	const geometry = proposal.objects.filter((o) => !lamps.includes(o.shape));
	if (geometry.length === 1) return geometry[0].id;
}

// Compare fully composed revisions, including local camera corrections and
// baked actions. An invalid previous reply was never a usable alternative.
export function revisionRegression(
	request: RevisionRequest,
	previous: Proposal,
	proposal: Proposal
) {
	const fps = request.fps ?? 60;
	let before: Draft;
	try {
		before = materialize(previous, request, fps);
	} catch {
		return;
	}
	const after = compiled(proposal, request, fps);
	const prior = assessCues(request, previous, before);
	for (const finding of assessCues(request, proposal, after))
		if (!prior.some((old) => old.cue === finding.cue && old.rule === finding.rule))
			return finding.message;

	const positions = positionCountWarning(request, proposal);
	if (positions && !positionCountWarning(request, previous)) return positions;
	const count = objectCountWarning(request, proposal);
	if (count && !objectCountWarning(request, previous)) return count;
	const oldSubject = primarySubject(request, previous);
	const subject =
		oldSubject && proposal.objects.some((o) => o.id === oldSubject)
			? oldSubject
			: primarySubject(request, proposal);
	const named = request.follow?.trim() || namedSubject(request);
	if (named && oldSubject === named && subject !== named)
		return 'The revision lost the requested subject ' + named + '.';
	if (oldSubject && subject) {
		const old = previous.objects.find((o) => o.id === oldSubject)!;
		const updated = proposal.objects.find((o) => o.id === subject)!;
		if (
			old.position[1] >= floorHeight(old) - 0.001 &&
			updated.position[1] < floorHeight(updated) - 0.001
		)
			return subject + ' now extends below the ground in the opening pose.';
		const frames = new Set([
			...reviewFrames(request, before.layers, fps),
			...reviewFrames(request, after.layers, fps)
		]);
		for (const [scene, id] of [
			[previous, oldSubject],
			[proposal, subject]
		] as const) {
			const moves = scene.actions.filter((a) => a.target === id && a.channel === 'position');
			if (moves.length === 1) for (const edge of motionEdges(moves[0], fps)) frames.add(edge);
		}
		const samples = [...frames].sort((a, b) => a - b);
		const current = visibility(request, after, samples, subject);
		if (current.size) {
			const earlier = visibility(request, before, samples, oldSubject);
			for (const [frame, issue] of current)
				if (issue.rank > (earlier.get(frame)?.rank ?? 0)) return issue.message;
		}
	}
	const direction = directionWarnings(request, proposal);
	if (direction.length && !directionWarnings(request, previous).length) return direction[0];
	const misses = missedCloseCuts(request, proposal, after);
	if (misses.length) {
		const original = missedCloseCuts(request, previous, before);
		return misses.find((m) => !original.some((old) => old.cue === m.cue))?.message;
	}
}

function analyzeShots(
	request: Parameters<typeof prepare>[0],
	proposal: Proposal,
	frames: number[],
	draft: Draft
) {
	const movers = new Set(
		proposal.actions
			.filter((a) => a.channel === 'position' && movesSubject(proposal, a.target))
			.map((a) => a.target)
	);
	const subject = request.follow?.trim() || (movers.size === 1 ? [...movers][0] : undefined);
	const ids = [
		...new Set([
			...(subject ? [subject] : []),
			...proposal.objects.filter((o) => o.shape === 'traveler').map((o) => o.id),
			...proposal.actions
				.filter(
					(a) =>
						(a.channel === 'position' || a.channel === 'passing') &&
						movesSubject(proposal, a.target)
				)
				.map((a) => a.target)
		])
	].slice(0, 8);
	if (!ids.length) return { issues: [], screenX: undefined };
	const seen = new Set<string>();
	const issues: string[] = [];
	// Each track writes an absolute value. A forward pass can reuse a private
	// pose since completed tracks hold, and only the projections escape.
	// Restart from the initial pose if a caller requests an earlier frame.
	let pose: Draft['settings'] | undefined;
	const end = Math.round(request.duration * (request.fps ?? 60));
	const positions = frames.map((frame, index) => {
		if (!Number.isInteger(frame) || frame < 0 || frame >= end)
			throw Error('Review frame outside the shot.');
		if (!pose || frame < frames[index - 1]) pose = copySettings(draft);
		return projectedX(
			evaluatePose(draft, frame, pose),
			request.roll ?? 0,
			ids,
			(id, message, center) => {
				const aim = center
					? ' Aim near [' +
						center.map((n) => Number(n.toFixed(2))).join(',') +
						'] or widen the shot.'
					: '';
				if (!seen.has(id + message))
					issues.push('Frame ' + frame + ': ' + id + ' ' + message + aim);
				seen.add(id + message);
			},
			request.background_speed,
			request.frameSize ? request.frameSize.width / request.frameSize.height : undefined,
			subject
		);
	});
	const screenX = Object.fromEntries(ids.map((id, i) => [id, positions.map((row) => row[i])]));
	return { issues, screenX };
}

function checkDraft(
	request: Parameters<typeof prepare>[0],
	proposal: Proposal,
	frames: number[],
	draft: Draft,
	project = false
) {
	const inspect =
		project ||
		request.follow?.trim() ||
		proposal.objects.some((o) => o.shape === 'traveler') ||
		proposal.actions.some((a) => a.channel === 'position');
	const { issues, screenX } = inspect
		? analyzeShots(request, proposal, frames, draft)
		: { issues: [], screenX: undefined };
	const count = positionCountWarning(request, proposal);
	const warnings = [
		...(count ? [count] : []),
		...openingJumps(request, proposal).map((j) => j.message),
		...routingWarnings(proposal),
		...issues,
		...directionWarnings(request, proposal),
		...assessCues(request, proposal, draft)
			.slice(0, 8)
			.map((f) => f.message),
		...missedCloseCuts(request, proposal, draft).map((m) => m.message),
		...stageWarnings(request, proposal),
		...floorWarnings(proposal)
	]
		.slice(0, 12)
		.map((message) => message.slice(0, 200));
	return { warnings, screenX };
}

export function planRequest(request: Parameters<typeof prepare>[0]) {
	const prompt = prepare(request);
	const { previous, reviewFrames: frames } = request;
	if (!previous || problems(previous, request).length) return prompt;
	const input = JSON.parse(prompt.input);
	try {
		const draft = compiled(previous, request, request.fps ?? 60);
		const review = frames ?? reviewFrames(request, draft.layers, request.fps ?? 60);
		const { warnings, screenX } = checkDraft(request, previous, review, draft, !!frames);
		if (frames && screenX) input.screenX = screenX;
		input.repair.diagnostics = warnings;
	} catch (error) {
		input.repair.diagnostics.unshift(
			error instanceof Error ? error.message.slice(0, 200) : 'Invalid scene.'
		);
	}
	return { ...prompt, input: JSON.stringify(input) };
}
