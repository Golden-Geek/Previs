import type { Proposal } from '../changes.ts';
import { bytes } from '../cost.ts';
import { localId, type Handle } from '../identity.ts';
import type { PlannedScene } from '../planned-scene.ts';
import type { CountKind } from '../planning.ts';
import type { Interval, Vec3 } from '../types.ts';
import { CaptureReader, type SceneCapture } from './capture.ts';
import { subtract } from './frames.ts';
import {
	clipMeters,
	combineBounds,
	fitConflict,
	FramingError,
	projectBounds,
	type Bounds,
	type FrameCamera,
	type FrameSettings
} from './framing.ts';

type Axis = 'x' | 'y' | 'z';
type MotionProperty = 'position' | 'rotation';
type SubjectCheck = { subject: string };
export type SceneCheck =
	| (Interval & { kind: 'framing'; subjects: string[]; margin: number })
	| (Interval & SubjectCheck & { kind: 'pin'; position: Vec3; toleranceMetres: number })
	| (Interval &
			SubjectCheck & {
				kind: 'hold';
				toleranceMetres: number;
				toleranceDegrees: number;
			})
	| (Interval &
			SubjectCheck & {
				kind: 'attachment';
				relativeTo: string;
				offset: Vec3;
				toleranceMetres: number;
			})
	| (Interval &
			SubjectCheck & {
				kind: 'movement';
				space: 'world' | 'screen';
				direction: Vec3;
				minimum: number;
			})
	| (Interval &
			SubjectCheck & { kind: 'hinge'; axis: Axis; minDegrees: number; maxDegrees: number })
	| (SubjectCheck & { kind: 'timing'; property: MotionProperty; intervals: Interval[] })
	| { kind: 'cut'; atS: number; eye: Vec3; target: Vec3; fov: number }
	| (SubjectCheck & {
			kind: 'control';
			property: MotionProperty | 'pivot' | 'scale';
			label: string;
	  });

export const sceneCheckKinds = [
	'framing',
	'pin',
	'hold',
	'attachment',
	'movement',
	'hinge',
	'timing',
	'cut',
	'control'
] as const satisfies readonly SceneCheck['kind'][];

export type ResolvedCheck = { check: SceneCheck; subjects: readonly Handle[] };
type Count = { of: CountKind; count: number };
export type ReviewContext = {
	checks: readonly ResolvedCheck[];
	counts: readonly Count[];
	subjectGroups: readonly (readonly Handle[])[];
	instances: readonly Handle[];
	surfaces: readonly Handle[];
	limited: boolean;
};
export type RepairContext = {
	draft: PlannedScene;
	owners: readonly { key: string; members: readonly Handle[] }[];
};
export type SceneInspection = {
	context: ReviewContext;
	sampling?: { subjects: readonly Handle[]; timesNs: readonly string[] };
	repairContext?: RepairContext;
};
type Quaternion = readonly [number, number, number, number];
type SampledSubject = {
	handle: Handle;
	active: boolean;
	origin: Vec3;
	pin: Vec3;
	rotation: Quaternion;
	scale: number;
	localAngles?: Vec3;
	bounds?: Bounds;
};
type ReviewPose = {
	atNs: string;
	camera?: Omit<FrameCamera, 'fov'> & { fov?: number };
	selection: readonly SampledSubject[];
};
export type SceneObservations = {
	snapshot: Pick<SceneCapture, 'items' | 'fields'>;
	extent: NonNullable<SceneCapture['extent']>;
	reviewView?: string;
	timeline?: NonNullable<SceneCapture['timeline']>;
	poseSamples?: readonly ReviewPose[];
};
type Finding = NonNullable<NonNullable<Proposal['review']>['diagnostics']>[number] & {
	constraint?: boolean;
	time?: { startNs: string; lengthNs: string };
};

const nanos = 1e9;
const timeNs = (time: number) => Math.round(time * nanos);
const usesPose = (check: SceneCheck): check is Extract<SceneCheck, Interval> => 'startS' in check;
const difference = (a: Vec3, b: Vec3) => Math.hypot(...subtract(a, b));
const scale = ([x, y, z]: Vec3, factor: number): Vec3 => [x * factor, y * factor, z * factor];
const number = (value: number) => value.toFixed(3);

export function resolveChecks(
	checks: readonly SceneCheck[],
	resolve: (alias: string) => readonly Handle[],
	duration: number
): ResolvedCheck[] {
	const interval = ({ startS, endS }: Interval) => {
		if (!(startS >= 0 && endS > startS && endS <= duration))
			throw Error('A check interval must lie within the scene timeline.');
	};
	return checks.map((check) => {
		if (usesPose(check)) interval(check);
		if (check.kind === 'timing') {
			check.intervals.forEach(interval);
			const ordered = [...check.intervals].sort((a, b) => a.startS - b.startS);
			if (ordered.some((range, i) => i > 0 && range.startS < ordered[i - 1]!.endS))
				throw Error('Requested motion intervals cannot overlap.');
		}
		if (check.kind === 'cut' && !(timeNs(check.atS) > 0 && timeNs(check.atS) < timeNs(duration)))
			throw Error('A camera cut needs a time inside the scene timeline.');
		if (
			(check.kind === 'movement' && Math.hypot(...check.direction) < 0.00001) ||
			(check.kind === 'movement' && check.space === 'screen' && check.direction[2] !== 0) ||
			(check.kind === 'hinge' && check.minDegrees > check.maxDegrees)
		)
			throw Error('A movement direction or hinge range is invalid.');
		if (check.kind === 'cut') return { check, subjects: [] };
		const aliases = check.kind === 'framing' ? check.subjects : [check.subject];
		if (check.kind === 'attachment') aliases.push(check.relativeTo);
		const targets = aliases.map(resolve);
		const unresolved = targets.findIndex(
			(target) => !target.length || (check.kind !== 'framing' && target.length !== 1)
		);
		if (unresolved !== -1)
			throw Error(
				`The ${check.kind} check cannot resolve “${aliases[unresolved]}”. Author the requested parts and motion, then use an unambiguous part or captured alias in the check.`
			);
		const subjects = [...new Set(targets.flat())];
		if (
			!subjects.length ||
			subjects.length > 64 ||
			(check.kind === 'attachment' && subjects.length !== 2)
		)
			throw Error('A check needs distinct subjects within the review limit.');
		return { check, subjects };
	});
}

export function sampleInspection(
	context: Omit<ReviewContext, 'limited'>,
	cues: readonly number[],
	motionTimes: readonly number[]
): SceneInspection {
	const subjects = [
		...new Set(context.checks.flatMap(({ check, subjects }) => (usesPose(check) ? subjects : [])))
	];
	const important = new Set<number>();
	const candidates = new Set<number>();
	for (const { check } of context.checks) {
		if (check.kind === 'cut') {
			const cut = timeNs(check.atS);
			important.add(cut - 1);
			important.add(cut);
		} else if (usesPose(check)) {
			const { startS, endS } = check;
			[startS, (startS + endS) / 2, endS].forEach((time) => important.add(timeNs(time)));
			candidates.add(timeNs((3 * startS + endS) / 4));
			candidates.add(timeNs((startS + 3 * endS) / 4));
			for (const time of [...cues, ...motionTimes])
				if (time >= startS && time <= endS) candidates.add(timeNs(time));
		}
	}
	const budget = subjects.length > 64 ? 0 : Math.floor(256 / Math.max(1, subjects.length));
	const remaining = [...candidates].filter((time) => !important.has(time)).sort((a, b) => a - b);
	const all = [...important, ...remaining];
	const initialBudget = Math.min(budget, Math.max(important.size, Math.floor(budget * 0.75)));
	const timesNs = all
		.slice(0, initialBudget)
		.sort((a, b) => a - b)
		.map(String);
	return {
		context: { ...context, limited: timesNs.length < all.length },
		...(timesNs.length ? { sampling: { subjects, timesNs } } : {})
	};
}

const cameraAt = (pose: ReviewPose): FrameCamera | undefined =>
	pose.camera && { ...pose.camera, fov: pose.camera.fov ?? null };
const find = (pose: ReviewPose, id: Handle) =>
	pose.selection.find(({ handle, active }) => active && handle === id);

function boxAt(pose: ReviewPose, subjects: readonly Handle[]) {
	const bounds = subjects.map((id) => find(pose, id)?.bounds);
	return bounds.every((bound): bound is Bounds => !!bound) ? combineBounds(bounds) : undefined;
}

function settingsForReview(observations: SceneObservations): FrameSettings {
	const root = observations.snapshot.items.find(
		(item) => item.branch === 'root' && item.root === 'settings'
	);
	const value = observations.snapshot.fields.find(
		({ at }) =>
			at.handle === root?.handle &&
			at.fields.length === 2 &&
			at.fields[0] === 'world' &&
			at.fields[1] === 'meters_per_unit'
	)?.value;
	if (value?.kind !== 'float') throw Error('Missing world scale in the staged scene.');
	return {
		aspect: observations.extent.width / observations.extent.height,
		margin: 0,
		metersPerUnit: value.value,
		offset: [0, 0]
	};
}

function clearance(
	check: SceneCheck,
	ids: readonly Handle[],
	pose: ReviewPose,
	settings: FrameSettings,
	first: ReviewPose
) {
	if (check.kind === 'framing') {
		const box = boxAt(pose, ids);
		const camera = cameraAt(pose);
		if (!box || !camera || camera.fov === null || camera.fov < 1 || camera.fov > 175) return;
		const measured = projectBounds(camera, { ...settings, margin: check.margin }, box);
		const values = [
			(measured.minDepth - clipMeters.near) / 0.1,
			(clipMeters.far - measured.maxDepth) / 25
		];
		if (measured.screen) values.push(measured.screen.marginClearance / 0.1);
		return Math.min(...values);
	}
	if (check.kind === 'hinge') {
		const angle = find(pose, ids[0]!)?.localAngles?.[{ x: 0, y: 1, z: 2 }[check.axis]];
		if (angle !== undefined)
			return Math.min(angle - check.minDegrees, check.maxDegrees - angle) / 5;
	}
	if (check.kind === 'pin' || check.kind === 'attachment') {
		const subject = find(pose, ids[0]!);
		if (!subject) return;
		const error = positionError(check, subject, pose, ids, settings.metersPerUnit);
		if (error !== undefined)
			return (check.toleranceMetres - error) / Math.max(0.001, check.toleranceMetres / 4);
	}
	if (check.kind === 'hold') {
		const subject = find(pose, ids[0]!);
		const initial = find(first, ids[0]!);
		if (!subject || !initial) return;
		const metres = difference(subject.pin, initial.pin) * settings.metersPerUnit;
		const degrees = angularError(subject, initial);
		return Math.min(
			(check.toleranceMetres - metres) / Math.max(0.001, check.toleranceMetres / 4),
			(check.toleranceDegrees - degrees) / Math.max(0.01, check.toleranceDegrees / 4)
		);
	}
	return undefined;
}

export function refineScene({
	context,
	observations
}: {
	context: ReviewContext;
	observations: SceneObservations;
}): { timesNs: string[] } {
	const samples = observations.poseSamples ?? [];
	const selectionCount = Math.max(1, samples[0]?.selection.length ?? 0);
	const budget = Math.floor(256 / selectionCount) - samples.length;
	if (budget <= 0 || samples.length < 2) return { timesNs: [] };
	const settings = settingsForReview(observations);
	const priorities = new Map<number, number>();
	for (const { check, subjects } of context.checks) {
		if (!usesPose(check)) continue;
		const start = timeNs(check.startS);
		const end = timeNs(check.endS);
		const first = samples.find(({ atNs }) => Number(atNs) === start);
		if (!first) continue;
		const gaps = samples.map((pose) => clearance(check, subjects, pose, settings, first));
		for (let i = 1; i < samples.length; i++) {
			const a = Number(samples[i - 1]!.atNs);
			const b = Number(samples[i]!.atNs);
			if (a < start || b > end || b - a < 4) continue;
			const first = gaps[i - 1];
			const last = gaps[i];
			if (first === undefined || last === undefined) continue;
			const crossed = first >= 0 !== last >= 0;
			const nearest = Math.min(Math.abs(first), Math.abs(last));
			const previous = gaps[i - 2];
			const next = gaps[i + 1];
			const slope = last - first;
			const extremum =
				(previous !== undefined && (first - previous) * slope < -0.000001) ||
				(next !== undefined && (next - last) * slope < -0.000001);
			if (!crossed && !extremum && nearest > 1) continue;
			const midpoint = Math.floor((a + b) / 2);
			const score = (crossed ? 2 : extremum ? 1 : 1 - nearest) + (b - a) / Math.max(1, end - start);
			priorities.set(midpoint, Math.max(score, priorities.get(midpoint) ?? 0));
		}
	}
	return {
		timesNs: [...priorities]
			.sort(([timeA, scoreA], [timeB, scoreB]) => scoreB - scoreA || timeA - timeB)
			.slice(0, budget)
			.map(([time]) => time)
			.sort((a, b) => a - b)
			.map(String)
	};
}

function rotate([x, y, z]: Vec3, [a, b, c, w]: Quaternion): Vec3 {
	const u = 2 * (b * z - c * y);
	const v = 2 * (c * x - a * z);
	const t = 2 * (a * y - b * x);
	return [x + w * u + b * t - c * v, y + w * v + c * u - a * t, z + w * t + a * v - b * u];
}

function angularError(subject: SampledSubject, initial: SampledSubject): number {
	const alignment = initial.rotation.reduce(
		(dot, lane, index) => dot + lane * subject.rotation[index]!,
		0
	);
	return (Math.acos(Math.min(1, Math.abs(alignment))) * 360) / Math.PI;
}

function positionError(
	check: Extract<SceneCheck, { kind: 'pin' | 'attachment' }>,
	subject: SampledSubject,
	pose: ReviewPose,
	subjects: readonly Handle[],
	unit: number
) {
	if (check.kind === 'pin') return difference(scale(subject.pin, unit), check.position);
	const anchor = find(pose, subjects[1]!);
	if (!anchor) return;
	const actual = scale(subtract(subject.pin, anchor.origin), unit);
	return difference(actual, rotate(scale(check.offset, anchor.scale), anchor.rotation));
}

function sampleTime(pose: ReviewPose, duration: number) {
	const start = Math.max(0, Math.min(Number(pose.atNs), duration - 1));
	return duration > 0 ? { startNs: String(start), lengthNs: '1' } : undefined;
}

function coverage(intervals: (readonly [number, number])[]) {
	intervals.sort(([a], [b]) => a - b);
	const spans: [number, number][] = [];
	let overlap = false;
	for (const [from, to] of intervals) {
		const last = spans[spans.length - 1];
		if (!last || from > last[1] + 1) spans.push([from, to]);
		else {
			overlap ||= from < last[1] - 1;
			last[1] = Math.max(last[1], to);
		}
	}
	return { spans, overlap };
}

function inspectTime(
	check: Extract<SceneCheck, Interval>,
	subjects: readonly Handle[],
	samples: readonly ReviewPose[],
	settings: FrameSettings,
	issue: (
		code: string,
		expected: string,
		actual: string,
		sample?: ReviewPose,
		remedy?: string
	) => Finding
): Finding | undefined {
	const available = samples.filter(({ atNs }) => {
		const time = Number(atNs);
		return time >= timeNs(check.startS) && time <= timeNs(check.endS);
	});
	const start = available[0];
	const end = available[available.length - 1];
	if (
		!start ||
		!end ||
		Number(start.atNs) !== timeNs(check.startS) ||
		Number(end.atNs) !== timeNs(check.endS) ||
		available.some((pose) => subjects.some((id) => !find(pose, id)))
	)
		return issue(
			'pose-unavailable',
			'Active subjects throughout the check',
			'Required pose samples are missing.'
		);

	const primary = subjects[0]!;
	const unit = settings.metersPerUnit;
	if (check.kind === 'movement') {
		const project = (pose: ReviewPose): Vec3 | undefined => {
			if (check.space === 'world') return scale(find(pose, primary)!.origin, unit);
			const camera = cameraAt(pose);
			const box = boxAt(pose, [primary]);
			const center = camera && box && projectBounds(camera, settings, box).screen?.center;
			return center && [center[0], center[1], 0];
		};
		const direction = check.direction;
		const norm = Math.hypot(...direction);
		const positions = available.map(project);
		if (!positions.every((p): p is Vec3 => !!p))
			return issue(
				'direction-unavailable',
				'Projectable subject motion',
				'The subject cannot be projected throughout the interval.'
			);
		const along = (point: Vec3) =>
			(point[0] * direction[0] + point[1] * direction[1] + point[2] * direction[2]) / norm;
		const offsets = positions.map(along);
		const travel = offsets[offsets.length - 1]! - offsets[0]!;
		const backtrack = offsets.findIndex(
			(value, index) => index > 0 && value + 0.0001 < offsets[index - 1]!
		);
		if (travel < Math.max(0.000001, check.minimum - 0.0001) || backtrack >= 0)
			return issue(
				'movement-direction',
				`At least ${check.minimum} along the specified ${check.space} direction`,
				backtrack >= 0
					? 'The sampled motion reverses direction.'
					: `Measured displacement ${number(travel)}.`,
				backtrack >= 0 ? available[backtrack] : end
			);
		return;
	}
	for (const pose of available) {
		const subject = find(pose, primary)!;
		if (check.kind === 'framing') {
			const box = boxAt(pose, subjects);
			const camera = cameraAt(pose);
			if (!box || !camera || camera.fov === null)
				return issue(
					'framing-unavailable',
					'Visible subject bounds and a perspective camera',
					'The view or subject bounds are unavailable.',
					pose
				);
			const framing = { ...settings, margin: check.margin };
			const measured = projectBounds(camera, framing, box);
			const code = measured.issues[0];
			const depth = `Depth ${number(measured.minDepth)} to ${number(measured.maxDepth)} m. Camera clips at ${clipMeters.near} and ${clipMeters.far} m.`;
			const lateral =
				measured.screen &&
				`Screen margin clearance ${number((measured.screen.marginClearance / 2) * 100)}% of output.`;
			if (code)
				return issue(
					code,
					`The entire selection inside a ${number(check.margin * 100)}% margin and the clipping planes`,
					fitConflict(camera, framing, box) ??
						(code === 'bounds-screen-clip' || code === 'bounds-screen-margin'
							? (lateral ?? depth)
							: depth),
					pose,
					'Adjust the camera pose within the explicit view and lens requirements.'
				);
		} else if (check.kind === 'hinge') {
			const lane = { x: 0, y: 1, z: 2 }[check.axis];
			const angle = subject.localAngles?.[lane];
			if (
				angle === undefined ||
				angle < check.minDegrees - 0.0001 ||
				angle > check.maxDegrees + 0.0001
			)
				return issue(
					'hinge-limit',
					`${check.axis.toUpperCase()} rotation from ${check.minDegrees}° to ${check.maxDegrees}°`,
					angle === undefined ? 'Local angles are unavailable.' : `Measured ${number(angle)}°.`,
					pose
				);
		} else if (check.kind === 'hold') {
			const initial = find(start, primary)!;
			const degrees = angularError(subject, initial);
			const metres = difference(subject.pin, initial.pin) * unit;
			if (metres > check.toleranceMetres + 0.0001 || degrees > check.toleranceDegrees + 0.0001)
				return issue(
					'pose-hold',
					`A hold within ${check.toleranceMetres} m and ${check.toleranceDegrees}°`,
					`Drifted ${number(metres)} m and ${number(degrees)}°.`,
					pose
				);
		} else {
			const error = positionError(check, subject, pose, subjects, unit);
			if (error === undefined || error > check.toleranceMetres + 0.0001)
				return issue(
					check.kind === 'pin' ? 'pinned-position' : 'attachment-offset',
					`Position within ${check.toleranceMetres} m of the requested offset`,
					error === undefined
						? 'The attachment pose is unavailable.'
						: `Measured error ${number(error)} m.`,
					pose
				);
		}
	}
	return undefined;
}

export function inspectScene({
	context,
	observations
}: {
	context: ReviewContext;
	observations: SceneObservations;
}): { diagnostics: Finding[] } {
	try {
		return { diagnostics: inspectDraft(context, observations) };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		let actual = '';
		for (const character of message) {
			if (bytes(actual + character) > 512) break;
			actual += character;
		}
		return {
			diagnostics: [
				{
					code: localId(error instanceof FramingError ? error.code : 'scene-inspection'),
					severity: 'error',
					constraint: true,
					expected: 'A complete staged scene review',
					actual,
					...(error instanceof FramingError ? { remedy: error.remedy } : {})
				}
			]
		};
	}
}

function inspectDraft(context: ReviewContext, observations: SceneObservations): Finding[] {
	const samples = observations.poseSamples ?? [];
	if (!context.checks.length && !context.counts.length && !samples.length && !context.limited)
		return [];
	const reader = new CaptureReader(observations.snapshot);
	const diagnostics: Finding[] = [];
	const duration = Number(observations.timeline?.durationNs ?? 0);
	const settings = settingsForReview(observations);
	const activeEntity = (entity: Handle): boolean => {
		const seen = new Set<Handle>();
		let id: Handle | undefined = entity;
		while (id) {
			if (seen.has(id) || !reader.isEnabled(id)) return false;
			seen.add(id);
			id = reader.reference(id, 'parent');
		}
		return true;
	};
	const counts: Record<CountKind, number> = {
		subjects: context.subjectGroups.filter((group) => group.some(activeEntity)).length,
		instances: context.instances.filter(activeEntity).length,
		parts: context.surfaces.filter((surface) => {
			const owner = reader.reference(surface, 'entity');
			return (
				reader.isEnabled(surface) &&
				reader.value(surface, 'bool', 'visible') &&
				!!owner &&
				activeEntity(owner)
			);
		}).length
	};
	for (const { of, count } of context.counts)
		if (counts[of] !== count)
			diagnostics.push({
				code: localId('staged-count-' + of),
				severity: 'error',
				constraint: true,
				expected: `${count} ${of}`,
				actual: `The staged scene has ${counts[of]} ${of}.`
			});
	for (const { check, subjects } of context.checks) {
		const issue = (
			code: string,
			expected: string,
			actual: string,
			sample?: ReviewPose,
			remedy?: string
		): Finding => {
			const time = sample && sampleTime(sample, duration);
			return {
				code: localId(code),
				severity: 'error',
				constraint: true,
				expected,
				actual,
				...(subjects.length ? { subjects: subjects.slice(0, 16) } : {}),
				...(time ? { time } : {}),
				...(remedy ? { remedy } : {})
			};
		};
		let report: Finding | undefined;
		if (
			(check.kind === 'framing' || (check.kind === 'movement' && check.space === 'screen')) &&
			!observations.reviewView
		)
			report = issue(
				'view-unavailable',
				'A declared review view',
				'The staged source supplied no review view.'
			);
		else if (usesPose(check)) report = inspectTime(check, subjects, samples, settings, issue);
		else if (check.kind === 'cut') {
			const at = timeNs(check.atS);
			const before = samples.find(({ atNs }) => Number(atNs) === at - 1);
			const after = samples.find(({ atNs }) => Number(atNs) === at);
			const camera = after && cameraAt(after);
			const prior = before && cameraAt(before);
			const metres = (point: Vec3) => scale(point, settings.metersPerUnit);
			if (
				!camera ||
				!prior ||
				difference(camera.eye, prior.eye) +
					difference(camera.target, prior.target) +
					Math.abs((camera.fov ?? 0) - (prior.fov ?? 0)) <=
					0.00001 ||
				difference(metres(camera.eye), check.eye) > 0.001 ||
				difference(metres(camera.target), check.target) > 0.001 ||
				Math.abs((camera.fov ?? 0) - check.fov) > 0.001
			)
				report = issue(
					'camera-cut',
					`A hard cut to the requested camera at ${check.atS} s`,
					'The sampled camera did not switch to the specified pose and lens.',
					after
				);
		} else if (check.kind === 'control') {
			const exposed = reader
				.rows(reader.settings, 'controls')
				.some(
					(control) =>
						reader.isEnabled(control) &&
						reader.item(control).label === check.label &&
						reader.value(control, 'enum', 'mode') === 'live' &&
						reader.reference(control, 'target') === subjects[0] &&
						reader.value(control, 'str', 'property') === check.property
				);
			if (!exposed)
				report = issue(
					'exposed-control',
					`An enabled ${check.property} control named ${check.label}`,
					'No matching live control was staged on the subject.'
				);
		} else {
			const intervals = reader.roots.flatMap((clip) =>
				clip.root !== 'clip' || !reader.isEnabled(clip.handle)
					? []
					: reader
							.rows(clip.handle, 'tracks')
							.flatMap((track) =>
								reader.isEnabled(track) &&
								reader.value(track, 'enum', 'role') === 'row' &&
								reader.reference(track, 'target') === subjects[0] &&
								reader.value(track, 'str', 'property') === check.property
									? [[Number(clip.startNs), Number(clip.startNs) + Number(clip.lengthNs)] as const]
									: []
							)
			);
			const { spans: merged, overlap } = coverage(intervals);
			const { spans: desired } = coverage(
				check.intervals.map(({ startS, endS }) => [timeNs(startS), timeNs(endS)] as const)
			);
			if (
				overlap ||
				merged.length !== desired.length ||
				desired.some(
					([a, b], i) => Math.abs(merged[i]![0] - a) > 1 || Math.abs(merged[i]![1] - b) > 1
				)
			)
				report = issue(
					'motion-timing',
					'The requested motion intervals with no gaps or overlaps',
					overlap
						? 'The staged clips overlap.'
						: 'The staged clips do not cover the specified intervals exactly.'
				);
		}
		if (report) diagnostics.push(report);
	}
	if (samples.length || context.limited)
		diagnostics.push({
			code: localId('sampling-coverage'),
			severity: context.limited ? 'warning' : 'info',
			expected: 'Review at sampled poses',
			actual: context.limited
				? 'The sample budget omitted some requested times or subjects.'
				: `Reviewed ${samples.length} sampled poses. Changes between samples can be missed.`
		});
	return diagnostics;
}
