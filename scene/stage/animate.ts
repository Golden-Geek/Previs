import type { Proposal } from '../changes.ts';
import { appendMotionClip } from '../diff.ts';
import { invocation, localId, logicalKey, type Handle } from '../identity.ts';
import type { Interval, Track, Vec3 } from '../types.ts';
import type { CaptureReader, SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';

const axes = [
	['X', 0],
	['Y', 1],
	['Z', 2]
] as const;
const movements = [
	{ id: 'translate', label: 'Translate', property: 'position', amount: 1 },
	{ id: 'rotate', label: 'Rotate', property: 'rotation', amount: 45 },
	{ id: 'spin', label: 'Spin', property: 'rotation', amount: 360 }
] as const;
export const motionTools = [
	{ id: 'hold', label: 'Hold local pose' },
	...movements.flatMap((movement) =>
		axes.map(([name, axis]) => ({
			...movement,
			id: movement.id + '-' + name.toLowerCase(),
			label: movement.label + ' ' + name,
			axis
		}))
	)
] as const;

const nanosPerSecond = 1e9;
const poseProperties = ['position', 'rotation', 'pivot', 'scale'] as const;
type Property = (typeof poseProperties)[number];
type MotionTrack = Track<Handle> & {
	readonly key: ReturnType<typeof logicalKey>;
	readonly label: string;
};

export default function render() {
	return 'Select one transform in the 3D Editor and pause before the end of the sequence. Translate adds 1 m, Rotate adds 45°, and Spin adds 360°. Edit the resulting clip in the Sequence Editor.';
}

function frameRange(timeline: SceneCapture['timeline']) {
	const at = Number(timeline?.atNs);
	const duration = Number(timeline?.durationNs);
	const fps = timeline?.fps ?? 0;
	if (!Number.isInteger(fps) || fps < 1 || !Number.isFinite(at) || !Number.isFinite(duration))
		throw Error('Pause at a frame in a bound scene timeline.');
	const startFrame = Math.round((at * fps) / nanosPerSecond);
	const endFrame = Math.min(startFrame + fps, Math.round((duration * fps) / nanosPerSecond));
	if (startFrame < 0 || !Number.isSafeInteger(endFrame) || endFrame <= startFrame) return;
	return { startFrame, endFrame, fps };
}

function enabled(reader: CaptureReader, handle: Handle) {
	let item = reader.item(handle);
	while (item.enabled && item.branch !== 'root') item = reader.item(item.parent.handle);
	return item.enabled;
}

function trackTarget(reader: CaptureReader, track: Handle) {
	const value = reader
		.fields(track)
		.find(({ at }) => at.fields.length === 1 && at.fields[0] === 'target')?.value;
	return value?.kind === 'reference' && !value.target?.fields.length
		? value.target?.handle
		: undefined;
}

function previousTracks(
	reader: CaptureReader,
	target: Handle,
	properties: readonly Property[],
	startNs: number,
	endNs: number
) {
	const previous = new Map<Property, { row: Handle; start: number; end: number }>();
	let overlap: Property | undefined;
	for (const clip of reader.roots) {
		if (clip.root !== 'clip' || !clip.enabled) continue;
		const start = Number(clip.startNs);
		const end = start + Number(clip.lengthNs);
		if (start >= endNs) continue;
		for (const row of reader.rows(clip.handle, 'tracks')) {
			if (
				!enabled(reader, row) ||
				reader.value(row, 'enum', 'role') !== 'row' ||
				trackTarget(reader, row) !== target
			)
				continue;
			const name = reader.value(row, 'str', 'property');
			const property = properties.find((field) => name === field);
			if (!property) continue;
			if (end > startNs) {
				overlap ??= property;
				continue;
			}
			const last = previous.get(property);
			if (!last || end > last.end || (end === last.end && start >= last.start))
				previous.set(property, { row, start, end });
		}
	}
	return { previous, overlap };
}

function offset(value: Vec3, axis: (typeof axes)[number][1], amount: number): Vec3 {
	const result: [number, number, number] = [...value];
	result[axis] += amount;
	return result;
}

export function action({
	id,
	input
}: {
	readonly id: string;
	readonly input: SceneCapture;
}): Proposal {
	const tool = motionTools.find((tool) => tool.id === id);
	if (!tool) throw Error('Unknown motion tool.');
	const { reader, records, occupied, invocations } = readScene(input);
	const [target] = input.selected ?? [];
	if (input.selected?.length !== 1 || !target || !records.get('entity')?.includes(target))
		throw Error('Select one transform in the 3D Editor.');
	const range = frameRange(input.timeline);
	if (!range) throw Error('Move the playhead before the end of the timeline.');
	const { startFrame, endFrame, fps } = range;
	const interval: Interval = { startS: startFrame / fps, endS: endFrame / fps };
	const properties = 'property' in tool ? [tool.property] : poseProperties;
	const { previous, overlap } = previousTracks(
		reader,
		target,
		properties,
		Math.round(interval.startS * nanosPerSecond),
		Math.round(interval.endS * nanosPerSecond)
	);
	let next = 1;
	while (invocations.has('manual' + next)) next++;
	const placement = invocation('manual' + next);
	const tracks = properties.map((property): MotionTrack => {
		const prior = previous.get(property)?.row;
		const additive = prior && reader.value(prior, 'enum', 'blend') === 'add';
		const common = {
			kind: 'track',
			key: logicalKey(placement, localId(property)),
			label: property[0]!.toUpperCase() + property.slice(1),
			target: { role: 'row', entity: target },
			property: localId(property),
			space: 'local',
			interval,
			blend: 'override',
			loop: false
		} as const;
		if (property === 'scale') {
			const base = reader.value(target, 'float', property);
			const value = prior
				? reader.value(prior, 'float', 'to_number') + (additive ? base : 0)
				: base;
			return {
				...common,
				channel: 'number',
				unit: 'scalar',
				interpolation: 'step',
				keys: [
					{ timeS: interval.startS, value },
					{ timeS: interval.endS, value }
				]
			};
		}
		const base = reader.value(target, 'vec3', property);
		let from = prior ? reader.value(prior, 'vec3', 'to_vector') : base;
		if (additive) from = [base[0] + from[0], base[1] + from[1], base[2] + from[2]];
		const to = 'axis' in tool ? offset(from, tool.axis, tool.amount) : from;
		if (![...from, ...to].every(Number.isFinite))
			throw Error('The local endpoints are out of range.');
		const keys = [
			{ timeS: interval.startS, value: from },
			{ timeS: interval.endS, value: to }
		];
		return property === 'rotation'
			? { ...common, channel: 'rotation', unit: 'deg', interpolation: 'angular', keys }
			: { ...common, channel: 'vector', unit: 'm', interpolation: 'linear', keys };
	});
	const proposal = appendMotionClip(tool.label, { startFrame, endFrame }, tracks, occupied);
	if (!overlap) return proposal;
	return {
		...proposal,
		review: {
			diagnostics: [
				{
					code: localId('motion-overlap'),
					severity: 'error',
					subjects: [target],
					expected: 'A free interval for the selected property',
					actual: `The selected ${overlap} already has motion in this interval.`,
					remedy: 'Move the playhead or retime the existing clip.'
				}
			]
		}
	};
}
