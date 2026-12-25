import type { Proposal } from '../changes.ts';
import { appendMotionLayers, type MotionClip, type MotionTrack } from '../diff.ts';
import { invocation, localId, logicalKey, type Handle, type Invocation } from '../identity.ts';
import type { Interval, Vec3 } from '../types.ts';
import type { CaptureReader, SceneCapture } from './capture.ts';
import { forwardAngles, subtract, waypoints } from './frames.ts';
import { oscillations } from './oscillation.ts';
import { readScene } from './read-scene.ts';
import {
	orbitPoints,
	orbitSpans,
	pathPoints,
	timeSpans,
	trajectoryTools,
	type TrajectoryTool
} from './trajectory.ts';

const axes = [
	['X', 0],
	['Y', 1],
	['Z', 2]
] as const;
const movements = [
	{ id: 'translate', label: 'Translate', property: 'position', amount: 1, pattern: 'ramp' },
	{ id: 'rotate', label: 'Rotate', property: 'rotation', amount: 45, pattern: 'ramp' },
	{ id: 'spin', label: 'Spin', property: 'rotation', amount: 360, pattern: 'ramp' },
	{ id: 'oscillate', label: 'Oscillate', property: 'rotation', amount: 45, pattern: 'cycle' },
	{ id: 'repeat', label: 'Repeat rotation', property: 'rotation', amount: 45, pattern: 'repeat' }
] as const;
const localTools = [
	{ id: 'hold', label: 'Hold local pose', pattern: 'ramp' },
	{ id: 'scale', label: 'Animate scale', property: 'scale', amount: 0.25, pattern: 'ramp' },
	{ id: 'repeat-scale', label: 'Repeat scale', property: 'scale', amount: 0.25, pattern: 'repeat' },
	...movements.flatMap((movement) =>
		axes.map(([name, axis]) => ({
			...movement,
			id: movement.id + '-' + name.toLowerCase(),
			label: movement.label + ' ' + name,
			axis
		}))
	)
] as const;
export const motionTools = [...localTools, ...trajectoryTools];

const nanosPerSecond = 1e9;
const poseProperties = ['position', 'rotation', 'pivot', 'scale'] as const;
type Property = (typeof poseProperties)[number];
type Tool = (typeof localTools)[number];
type FrameRange = NonNullable<ReturnType<typeof frameRange>>;

export default function render() {
	return 'Pause at the start frame. For Follow or Orbit, select the moving transform first, then the guide pivots in order. For Repeat, select independent transforms. Review the motion before applying.';
}

function frameRange(timeline: SceneCapture['timeline']) {
	const at = Number(timeline?.atNs);
	const duration = Number(timeline?.durationNs);
	const fps = timeline?.fps ?? 0;
	if (!Number.isInteger(fps) || fps < 1 || !Number.isFinite(at) || !Number.isFinite(duration))
		throw Error('Pause at a frame in a bound scene timeline.');
	const startFrame = Math.round((at * fps) / nanosPerSecond);
	const lastFrame = Math.round((duration * fps) / nanosPerSecond);
	if (startFrame < 0 || !Number.isSafeInteger(lastFrame) || lastFrame <= startFrame) return;
	return { startFrame, lastFrame, fps };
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
	targets: readonly Handle[],
	properties: readonly Property[],
	startNs: number,
	endNs: number
) {
	const tracks = new Map(
		targets.map((target) => [
			target,
			{
				previous: new Map<Property, { row: Handle; start: number; end: number }>(),
				overlap: undefined as Property | undefined
			}
		])
	);
	for (const clip of reader.roots) {
		if (clip.root !== 'clip' || !clip.enabled) continue;
		const start = Number(clip.startNs);
		const end = start + Number(clip.lengthNs);
		if (start >= endNs) continue;
		for (const row of reader.rows(clip.handle, 'tracks')) {
			const target = trackTarget(reader, row);
			const motion = target && tracks.get(target);
			if (!motion || !enabled(reader, row) || reader.value(row, 'enum', 'role') !== 'row') continue;
			const name = reader.value(row, 'str', 'property');
			const property = properties.find((field) => name === field);
			if (!property) continue;
			if (end > startNs) {
				motion.overlap ??= property;
				continue;
			}
			const last = motion.previous.get(property);
			if (!last || end > last.end || (end === last.end && start >= last.start))
				motion.previous.set(property, { row, start, end });
		}
	}
	return tracks;
}

function offset(value: Vec3, axis: (typeof axes)[number][1], amount: number): Vec3 {
	const result: [number, number, number] = [...value];
	result[axis] += amount;
	return result;
}

function header(target: Handle, property: Property, placement: Invocation, index = 0) {
	return {
		kind: 'track',
		key: logicalKey(placement, localId(index === 0 ? property : property + '-' + index)),
		label: property[0]!.toUpperCase() + property.slice(1),
		target: { role: 'row', entity: target },
		property: localId(property),
		space: 'local',
		blend: 'override',
		loop: false
	} as const;
}

function startingVector(
	reader: CaptureReader,
	target: Handle,
	property: Property,
	prior?: Handle
): Vec3 {
	const base = reader.value(target, 'vec3', property);
	if (!prior) return base;
	const last = reader.value(prior, 'vec3', 'to_vector');
	return reader.value(prior, 'enum', 'blend') === 'add'
		? [base[0] + last[0], base[1] + last[1], base[2] + last[2]]
		: last;
}

function lane(
	reader: CaptureReader,
	target: Handle,
	property: Property,
	prior: Handle | undefined,
	tool: Tool,
	placement: Invocation,
	index: number
): (interval: Interval, from: number, to: number, segmentIndex: number) => MotionTrack {
	const common = header(target, property, placement, index);
	if (property === 'scale') {
		const base = reader.value(target, 'float', property);
		const additive = prior && reader.value(prior, 'enum', 'blend') === 'add';
		const value = prior ? reader.value(prior, 'float', 'to_number') + (additive ? base : 0) : base;
		const amount = 'amount' in tool ? tool.amount : 0;
		const scale = (factor: number) => value * (1 + amount * factor);
		return (interval, from, to, segmentIndex) => ({
			...common,
			interval,
			segmentIndex,
			channel: 'number',
			unit: 'scalar',
			interpolation: amount === 0 ? 'step' : 'linear',
			keys: [
				{ timeS: interval.startS, value: scale(from) },
				{ timeS: interval.endS, value: scale(to) }
			]
		});
	}
	const value = startingVector(reader, target, property, prior);
	const endpoint = (factor: number) => {
		const result = 'axis' in tool ? offset(value, tool.axis, tool.amount * factor) : value;
		if (!result.every(Number.isFinite)) throw Error('The local endpoints are out of range.');
		return result;
	};
	return (interval, from, to, segmentIndex) => {
		const keys = [
			{ timeS: interval.startS, value: endpoint(from) },
			{ timeS: interval.endS, value: endpoint(to) }
		];
		return property === 'rotation'
			? {
					...common,
					interval,
					segmentIndex,
					channel: 'rotation',
					unit: 'deg',
					interpolation: 'angular',
					keys
				}
			: {
					...common,
					interval,
					segmentIndex,
					channel: 'vector',
					unit: 'm',
					interpolation: 'linear',
					keys
				};
	};
}

function independent(reader: CaptureReader, selection: readonly Handle[]) {
	const selected = new Set(selection);
	return selection.every((target) => {
		const visited = new Set<Handle>();
		for (
			let parent = reader.reference(target, 'parent');
			parent;
			parent = reader.reference(parent, 'parent')
		) {
			if (selected.has(parent) || visited.has(parent)) return false;
			visited.add(parent);
		}
		return true;
	});
}

function reviewMotion(
	layers: Parameters<typeof appendMotionLayers>[0],
	tracks: ReturnType<typeof previousTracks>,
	occupied: readonly Handle[]
): Proposal {
	const proposal = appendMotionLayers(layers, occupied);
	const diagnostics = [...tracks]
		.filter(([, motion]) => motion.overlap)
		.map(([target, { overlap }]) => ({
			code: localId('motion-overlap'),
			severity: 'error' as const,
			subjects: [target],
			expected: 'A free interval for the selected property',
			actual: `The selected ${overlap} already has motion in this interval.`,
			remedy: 'Move the playhead or retime the existing clip.'
		}));
	return diagnostics.length ? { ...proposal, review: { diagnostics } } : proposal;
}

function trajectoryMotion(
	tool: TrajectoryTool,
	reader: CaptureReader,
	selected: readonly Handle[],
	{ startFrame, lastFrame, fps }: FrameRange,
	placement: Invocation,
	occupied: readonly Handle[]
): Proposal {
	const orbit = tool.trajectory === 'orbit';
	const [mover, ...guides] = selected;
	if (!mover || guides.length < 1 || guides.length > (orbit ? 1 : 8))
		throw Error(
			orbit
				? 'Select the mover and the orbit center.'
				: 'Select the mover and up to eight guide pivots in order.'
		);
	const orient = !orbit && tool.orient;
	const properties: readonly Property[] = orient ? ['position', 'rotation'] : ['position'];
	const endFrame = Math.min(
		lastFrame,
		startFrame + Math.max(fps * 2, orbit ? orbitSpans : guides.length)
	);
	const tracks = previousTracks(
		reader,
		[mover],
		properties,
		Math.round((startFrame * nanosPerSecond) / fps),
		Math.round((endFrame * nanosPerSecond) / fps)
	);
	const start = startingVector(
		reader,
		mover,
		'position',
		tracks.get(mover)?.previous.get('position')?.row
	);
	const points = waypoints(reader, mover, guides);
	const route = orbit ? orbitPoints(start, points[0]!, tool.axis) : pathPoints(start, points);
	const position = header(mover, 'position', placement);
	const rotation = header(mover, 'rotation', placement);
	const clips = timeSpans(route, startFrame, endFrame).map((span, segmentIndex): MotionClip => {
		const interval = { startS: span.startFrame / fps, endS: span.endFrame / fps };
		const rows: MotionTrack[] = [
			{
				...position,
				interval,
				segmentIndex,
				channel: 'vector',
				unit: 'm',
				interpolation: 'linear',
				keys: [
					{ timeS: interval.startS, value: span.from },
					{ timeS: interval.endS, value: span.to }
				]
			}
		];
		if (orient) {
			const angles = forwardAngles(subtract(span.to, span.from));
			rows.push({
				...rotation,
				interval,
				segmentIndex,
				channel: 'rotation',
				unit: 'deg',
				interpolation: 'angular',
				keys: [{ timeS: interval.startS, value: angles }]
			});
		}
		return {
			label: tool.label + ' ' + (segmentIndex + 1),
			startFrame: span.startFrame,
			endFrame: span.endFrame,
			tracks: rows
		};
	});
	return reviewMotion([{ label: tool.label, clips }], tracks, occupied);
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
	const selected = [...new Set(input.selected)];
	const entities = new Set(records.get('entity'));
	if (selected.some((target) => !entities.has(target)))
		throw Error('Select transforms in the 3D Editor.');
	const range = frameRange(input.timeline);
	if (!range) throw Error('Move the playhead before the end of the timeline.');
	let next = 1;
	while (invocations.has('manual' + next)) next++;
	const placement = invocation('manual' + next);
	if ('trajectory' in tool)
		return trajectoryMotion(tool, reader, selected, range, placement, occupied);
	const repeating = tool.pattern === 'repeat';
	if (repeating ? selected.length < 2 || selected.length > 4 : selected.length !== 1)
		throw Error(
			repeating ? 'Select two to four transforms.' : 'Select one transform in the 3D Editor.'
		);
	if (repeating && !independent(reader, selected))
		throw Error('Select independent transforms from the assembly.');
	const { startFrame, lastFrame, fps } = range;
	const cycling = tool.pattern !== 'ramp';
	const period = cycling ? Math.max(fps, 4) : fps;
	const endFrame = Math.min(lastFrame, startFrame + period * (repeating ? 2 : 1));
	const properties = 'property' in tool ? [tool.property] : poseProperties;
	const tracks = previousTracks(
		reader,
		selected,
		properties,
		Math.round((startFrame / fps) * nanosPerSecond),
		Math.round((endFrame / fps) * nanosPerSecond)
	);
	const length = endFrame - startFrame;
	const phases = selected.map((_, index) => Math.round((index * period) / selected.length));
	const samples = cycling
		? oscillations(period, length, phases)
		: [
				[
					{ frame: 0, value: 0 },
					{ frame: length, value: 1 }
				]
			];
	const layers = selected.map((target, index) => {
		const previous = tracks.get(target)!.previous;
		const lanes = properties.map((property) =>
			lane(reader, target, property, previous.get(property)?.row, tool, placement, index)
		);
		const points = samples[index]!;
		const clips = points.slice(0, -1).map((from, i): MotionClip => {
			const to = points[i + 1]!;
			const start = startFrame + from.frame;
			const end = startFrame + to.frame;
			const interval = { startS: start / fps, endS: end / fps };
			return {
				label: cycling ? tool.label + ' ' + (i + 1) : tool.label,
				startFrame: start,
				endFrame: end,
				tracks: lanes.map((lane) => lane(interval, from.value, to.value, i))
			};
		});
		return { label: repeating ? 'Phase ' + (index + 1) : 'Local motion', clips };
	});
	return reviewMotion(layers, tracks, occupied);
}
