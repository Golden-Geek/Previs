import type { Brief, Proposal } from './generation.ts';
import { problems, floorWarnings } from './generation.ts';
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
	request: Brief & { fps?: number; review_rounds?: number };
	result: { proposal: P };
}) {
	const { proposal } = result;
	const issues = problems(proposal, request);
	const response = { proposal, issues, repairLimit: request.review_rounds ?? 2 };
	if (issues.length) return { ...response, warnings: [], summary: 'The scene needs corrections.' };
	try {
		const draft = materialize(proposal, request, request.fps ?? 60);
		const warnings = floorWarnings(proposal).slice(0, 12);
		const clips = draft.layers.flatMap(({ clips }, layer) =>
			clips.map((clip) => ({ ...clip, layer }))
		);
		const count = (n: number, name: string) => n + ' ' + name + (n === 1 ? '' : 's');
		return {
			...response,
			warnings,
			settings: draft.settings,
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
