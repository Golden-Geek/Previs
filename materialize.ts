import type { Brief, Proposal } from './generation.ts';
import { problems, floorWarnings, prepare } from './generation.ts';
import { initialPose } from './pose.ts';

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
		[K in keyof T]: { parameter: T[K] };
	};
const track = (target: string, property: string, from: readonly number[], to: readonly number[]) =>
	params({
		target: { Str: target },
		property: { Enum: property[0].toUpperCase() + property.slice(1) },
		from: { Vec3: [...from] },
		to: { Vec3: [...to] }
	});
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
	const pose = initialPose(proposal, brief);
	const objects = pose.objects.map((obj) => params(obj));
	const settings = { camera: { folder: params(pose.camera) }, objects: { collection: objects } };
	const cameras = [...proposal.cameras].sort((a, b) => a.cue - b.cue);
	const cameraBlocks: ReturnType<typeof block>[] = [];
	const shot = (start: number, stop: number, index: number, next: number) => {
		const a = cameras[index],
			b = cameras[next];
		cameraBlocks.push(
			block('Camera ' + (index + 1), start, stop, [
				track('camera', 'eye', a.eye, b.eye),
				track('camera', 'target', a.target, b.target),
				track('camera', 'fov', [a.fov, 0, 0], [b.fov, 0, 0])
			])
		);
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
	const layers = [layer('Camera', 'camera', cameraBlocks)];
	for (const obj of proposal.objects) {
		const clips = proposal.actions
			.filter((a) => a.target === obj.id)
			.sort((a, b) => a.start - b.start)
			.map((a) =>
				block(obj.id + ' ' + a.channel, frame(a.start), frame(a.end), [
					track(a.target, a.channel, a.from, a.to)
				])
			);
		if (clips.length) layers.push(layer(obj.id, obj.id, clips));
	}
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
	const issues = problems(proposal, request);
	const response = { proposal, issues, repairLimit: request.review_rounds ?? 2 };
	if (issues.length) return { ...response, warnings: [], summary: 'The scene needs corrections.' };
	try {
		const draft = materialize(proposal, request, request.fps ?? 60);
		const warnings = [...directionWarnings(request, proposal), ...floorWarnings(proposal)].slice(
			0,
			12
		);
		const clips = draft.layers.flatMap(({ clips }, layer) =>
			clips.map((clip) => ({ ...clip, layer }))
		);
		const count = (n: number, name: string) => n + ' ' + name + (n === 1 ? '' : 's');
		return {
			...response,
			warnings,
			settings: draft.settings,
			reviewFrames: reviewFrames(request, draft.layers, request.fps ?? 60),
			layers: draft.layers.map(({ label, fields }) => ({ label, fields })),
			clips,
			summary:
				count(proposal.objects.length, 'object') +
				', ' +
				count(draft.layers.length, 'layer') +
				' and ' +
				count(clips.length, 'block') +
				'.'
		};
	} catch (error) {
		return {
			...response,
			issues: [error instanceof Error ? error.message.slice(0, 200) : 'Invalid scene.'],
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
	const { settings, layers } = materialize(proposal, request, fps);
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
					else throw Error('Unsupported camera track.');
				} else {
					const obj = objects.get(field.target.parameter.Str);
					if (!obj) throw Error('Missing motion target.');
					if (property === 'Position') obj.position.parameter.Vec3 = value;
					else if (property === 'Rotation') obj.rotation.parameter.Vec3 = value;
					else if (property === 'Size') obj.size.parameter.Vec3 = value;
					else if (property === 'Color') obj.color.parameter.Color = [...value, 1];
					else throw Error('Unsupported object track.');
				}
			}
		}
	return { settings };
}

// Match the camera basis in stage.wgsl. The horizontal displacement is in
// half-heights, so its sign is independent of the media aspect ratio.
function projectedX(
	pose: ReturnType<typeof sampleGeneration>['settings'],
	roll: number,
	ids: string[]
) {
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
	const angle = (roll * Math.PI) / 180;
	const right = side.map((s, i) => s * Math.cos(angle) + up[i] * Math.sin(angle));
	const slope = Math.tan((fov.parameter.Float * Math.PI) / 360);
	return ids.map((id) => {
		const obj = pose.objects.collection.find((o) => o.key.parameter.Str === id)!;
		const point = relative(obj.position.parameter.Vec3);
		const depth = dot(point, forward);
		return depth <= 0 ? null : Number((dot(point, right) / (slope * depth)).toFixed(3));
	});
}

// An explicit screen direction is useful evidence only for a single move.
// Keep this advisory and leave ambiguous, multi-action choreography to review.
function directionWarnings(request: Parameters<typeof prepare>[0], proposal: Proposal) {
	const moves = proposal.actions.filter((a) => a.channel === 'position');
	if (moves.length !== 1) return [];
	const words = [request.description, ...request.cues.map((c) => c.motion)].join(' ');
	const right = /\bleft[\s-]+to[\s-]+right\b/i.test(words);
	const left = /\bright[\s-]+to[\s-]+left\b/i.test(words);
	if (right === left) return [];
	const move = moves[0],
		fps = request.fps ?? 60;
	if (request.cues.some((c) => c.cut && c.at > move.start && c.at < move.end)) return [];
	const start = Math.round(move.start * fps),
		end = Math.round(move.end * fps) - 1;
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
	if ((b - a) * (right ? 1 : -1) > 0.001) return [];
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

export function planRequest(request: Parameters<typeof prepare>[0]) {
	const prompt = prepare(request);
	const { previous, reviewFrames } = request;
	if (!previous) return prompt;
	const input = JSON.parse(prompt.input);
	if (!problems(previous, request).length) {
		const issues = directionWarnings(request, previous);
		input.repair.diagnostics = [...issues, ...input.repair.diagnostics].slice(0, 12);
		prompt.input = JSON.stringify(input);
	}
	if (!reviewFrames?.length) return prompt;
	const ids = [
		...new Set(previous.actions.filter((a) => a.channel === 'position').map((a) => a.target))
	].slice(0, 8);
	if (!ids.length) return prompt;
	const positions = reviewFrames.map((frame) =>
		projectedX(
			sampleGeneration({ request, proposal: previous, frame }).settings,
			request.roll ?? 0,
			ids
		)
	);
	const screenX = Object.fromEntries(ids.map((id, i) => [id, positions.map((row) => row[i])]));
	return { ...prompt, input: JSON.stringify({ ...input, screenX }) };
}
