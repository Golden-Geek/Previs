import type { FeatureContracts } from '@golden/sdk';
import type { Change, Proposal } from './changes.ts';
import { compileReviewed, type Checkpoint } from './compile.ts';
import {
	composeRecipes,
	type ApprovedRecipe,
	type RecipeInvocation,
	type RecipeSite
} from './compose-providers.ts';
import type { Cost } from './cost.ts';
import {
	invocation,
	localId,
	logicalKey,
	type Handle,
	type Invocation,
	type LocalId,
	type LogicalKey
} from './identity.ts';
import type { CountKind, PlanningIntent } from './planning.ts';
import { providerKeys } from './provider-limits.ts';
import {
	compileRevisions,
	type Revision,
	type RevisionReference,
	type TrackFormat
} from './revision.ts';
import { bakeCamera, cameraMotionTools } from './stage/camera-motion.ts';
import { clipMeters } from './stage/framing.ts';
import {
	resolveChecks,
	sampleInspection,
	type SceneCheck,
	type SceneInspection
} from './stage/scene-review.ts';
import type { Color, Interval, LocalRow, Placement, Plan, Vec3 } from './types.ts';
import type { Capture } from './validate.ts';

type RecipeInput = FeatureContracts[typeof providerKeys.recipe]['input'];
type RecipeOutput = FeatureContracts[typeof providerKeys.recipe]['output'];
const zero: Vec3 = [0, 0, 0];
export const coreShapes = ['box', 'sphere', 'cylinder', 'cone', 'capsule', 'plane'] as const;

interface Part {
	id: string;
	label: string;
	parent?: string;
	position: Vec3;
	rotation: Vec3;
	pivot?: Vec3;
	shape: (typeof coreShapes)[number];
	size: Vec3;
	color: Color;
	scale?: number;
	controls?: PartControl[];
	motion?: Interval & { property: 'position' | 'rotation'; from: Vec3; to: Vec3 };
}

type PartControl = { label: string } & (
	| { property: 'scale'; min: number; max: number }
	| { property: 'position' | 'pivot' | 'rotation'; min: Vec3; max: Vec3 }
);

type Assembly = {
	kind: 'assembly';
	key: string;
	label: string;
	position: Vec3;
	rotation: Vec3;
	parts: Part[];
	repeat?: { count: number; step: Vec3 };
};
type UseRecipe = {
	kind: 'use-recipe';
	key: string;
	alias: string;
	position: Vec3;
	rotation: Vec3;
	args: RecipeInput['args'];
};
type Pose = { kind: 'pose'; target: string; property: 'position' | 'rotation'; value: Vec3 };
type Background = { kind: 'background'; top: Color; bottom: Color };
type CameraPose = { eye: Vec3; target: Vec3; fov: number };
type CameraCut = CameraPose & { atS: number };
type Camera = CameraPose & { kind: 'camera'; cuts?: CameraCut[] };
type Rebuild = { kind: 'rebuild'; key: string; target: string };
type Operation = Assembly | UseRecipe | Pose | Background | Camera | Revision | Rebuild;
export const operationsByScope: Record<PlanningIntent['scope'], readonly Operation['kind'][]> = {
	create: ['assembly', 'use-recipe', 'background', 'camera'],
	add: ['assembly', 'use-recipe'],
	edit: ['assembly', 'pose', 'background', 'camera', 'revision', 'rebuild'],
	'revise-shot': ['camera', 'revision'],
	replace: ['assembly', 'use-recipe', 'background', 'camera']
};

export type SceneOutline = {
	summary: string;
	items: {
		key: string;
		kind: Operation['kind'];
		label: string;
		description: string;
		option?: string;
	}[];
};

export type PlannedScene = {
	operations: Operation[];
	interpretation: string;
	limitations: string[];
	inferredCounts?: { of: CountKind; count: number }[];
	checks?: SceneCheck[];
	outline?: SceneOutline;
};

type OptionalFields<T, K extends keyof T> = Omit<T, K> & { [P in K]-?: NonNullable<T[P]>[] };
type ModelPart = OptionalFields<Part, 'parent' | 'pivot' | 'scale' | 'controls' | 'motion'>;
type ModelAssembly = OptionalFields<Omit<Assembly, 'parts'>, 'repeat'> & { parts: ModelPart[] };
type ModelOutline = Omit<SceneOutline, 'items'> & {
	items: OptionalFields<SceneOutline['items'][number], 'option'>[];
};
type ModelScene = OptionalFields<Omit<PlannedScene, 'outline' | 'operations'>, 'inferredCounts'> & {
	outline: ModelOutline[];
	operations: (
		Exclude<Operation, Assembly | Camera> | ModelAssembly | OptionalFields<Camera, 'cuts'>
	)[];
};

export function normalizeModelPlan({
	operations,
	outline,
	inferredCounts,
	...text
}: ModelScene): PlannedScene {
	const approved = outline[0];
	return {
		...text,
		...(approved
			? {
					outline: {
						...approved,
						items: approved.items.map(({ option, ...item }) => ({
							...item,
							...(option[0] ? { option: option[0] } : {})
						}))
					}
				}
			: {}),
		...(inferredCounts[0] ? { inferredCounts: inferredCounts[0] } : {}),
		operations: operations.map((operation) => {
			if (operation.kind === 'camera') {
				const { cuts, ...base } = operation;
				return { ...base, ...(cuts[0]?.length ? { cuts: cuts[0] } : {}) };
			}
			if (operation.kind !== 'assembly') return operation;
			const { repeat, parts, ...identity } = operation;
			return {
				...identity,
				...(repeat[0] ? { repeat: repeat[0] } : {}),
				parts: parts.map(({ parent, pivot, scale, controls, motion, ...part }) => ({
					...part,
					...(parent[0] ? { parent: parent[0] } : {}),
					...(pivot[0] ? { pivot: pivot[0] } : {}),
					...(scale[0] !== undefined ? { scale: scale[0] } : {}),
					...(controls[0] ? { controls: controls[0] } : {}),
					...(motion[0] ? { motion: motion[0] } : {})
				}))
			};
		})
	};
}

interface Session {
	intent: PlanningIntent;
	fps: number;
	durationS: number;
	seed: number;
	metresPerUnit: number;
	choices: readonly { alias: string; recipe: ApprovedRecipe }[];
	requiredRecipe?: string;
	references: ReadonlyMap<string, LogicalKey>;
	sockets: RecipeSite['sockets'];
	editable: ReadonlyMap<string, Handle>;
	revisionRefs?: readonly RevisionReference[];
	trackFormats?: readonly (TrackFormat & { alias: string })[];
	capabilities: ReadonlySet<string>;
	replacement: readonly Handle[];
	cueTimes: readonly number[];
	motionTimes: readonly number[];
	cameraIntervals: readonly Interval[];
	invoke(alias: string, input: RecipeInput): Promise<RecipeOutput>;
	rebuild?(alias: string, occupied: readonly Handle[]): Promise<Proposal>;
	checkpoint?: Checkpoint;
	fingerprint?: (value: string) => string;
}

function scaled(vector: Vec3, unit: number): Vec3 {
	return [vector[0] / unit, vector[1] / unit, vector[2] / unit];
}

function partRows(part: Part, unit: number): LocalRow[] {
	const id = localId(part.id);
	const geometry = localId(id + '-shape');
	const material = localId(id + '-material');
	const identity = { label: part.label, enabled: true };
	const dimensions = scaled(part.size, unit);
	const transform = {
		kind: 'entity',
		id,
		...identity,
		parent: localId(part.parent ?? 'root'),
		position: scaled(part.position, unit),
		pivot: scaled(part.pivot ?? zero, unit),
		rotation: part.rotation,
		scale: part.scale ?? 1
	} as const;
	const rows: LocalRow[] = [
		transform,
		{
			kind: 'geometry',
			id: geometry,
			...identity,
			shape: { kind: part.shape },
			bounds: { center: zero, size: dimensions }
		},
		{ kind: 'material', id: material, ...identity, color: part.color, roughness: 0.6, emission: 0 },
		{
			kind: 'surface',
			id: localId(id + '-surface'),
			...identity,
			entity: id,
			geometry,
			material,
			dimensions,
			visible: true,
			castsShadow: true,
			receivesShadow: true
		}
	];
	for (const control of part.controls ?? []) {
		const { property } = control;
		const factor = property === 'rotation' ? 1 : unit;
		rows.push({
			kind: 'control',
			id: localId(id + '-control-' + property),
			label: control.label,
			enabled: true,
			input:
				control.property === 'scale'
					? {
							kind: 'number',
							unit: 'scalar',
							value: transform.scale,
							min: control.min,
							max: control.max
						}
					: {
							kind: 'vector',
							unit: control.property === 'rotation' ? 'deg' : 'm',
							value: transform[control.property],
							min: scaled(control.min, factor),
							max: scaled(control.max, factor)
						},
			binding: { mode: 'live', target: id, property: localId(property) }
		});
	}
	if (part.motion) {
		const { property, startS, endS, from, to } = part.motion;
		const movement = property === 'position';
		rows.push({
			kind: 'track',
			id: localId(id + '-motion'),
			...identity,
			target: { role: 'row', entity: id },
			property: localId(property),
			space: 'local',
			interval: { startS, endS },
			blend: 'override',
			loop: false,
			keys: [
				{ timeS: startS, value: movement ? scaled(from, unit) : from },
				{ timeS: endS, value: movement ? scaled(to, unit) : to }
			],
			...(movement
				? { channel: 'vector', unit: 'm', interpolation: 'linear' }
				: { channel: 'rotation', unit: 'deg', interpolation: 'rotation' })
		});
	}
	return rows;
}

function assembly(part: Assembly, name: string, count: number, unit: number): Placement[] {
	const rows = part.parts.flatMap((member) => partRows(member, unit));
	const step = part.repeat?.step ?? zero;
	return Array.from({ length: count }, (_, index) => {
		const position: Vec3 = [
			part.position[0] + index * step[0],
			part.position[1] + index * step[1],
			part.position[2] + index * step[2]
		];
		return {
			invocation: invocation(name + '-' + (index + 1)),
			fragment: {
				kind: 'fragment',
				rows: [
					{
						kind: 'entity',
						id: localId('root'),
						label: part.label,
						enabled: true,
						position: scaled(position, unit),
						rotation: part.rotation,
						pivot: zero,
						scale: 1
					},
					...rows
				]
			}
		};
	});
}

function verifyCamera(operation: CameraPose) {
	if (
		operation.eye.every((component, index) => component === operation.target[index]) ||
		!(operation.fov >= 1 && operation.fov <= 175)
	)
		throw Error(
			'Use distinct camera and aim positions and a vertical field of view between 1 and 175 degrees.'
		);
}

function settingChanges(
	operation: Pose | Background | Camera,
	session: Session,
	settings: Handle
): Change[] {
	const { metresPerUnit: unit, editable } = session;
	const put = (path: string[], value: Extract<Change, { kind: 'set' }>['value']): Change => ({
		kind: 'set',
		at: { handle: settings, fields: path.map(localId) },
		value
	});
	if (operation.kind === 'pose') {
		const target = editable.get(operation.target);
		if (!target) throw Error('Choose a captured editable entity.');
		return [
			{
				kind: 'set',
				at: { handle: target, fields: [localId(operation.property)] },
				value: {
					kind: 'vec3',
					value: operation.property === 'position' ? scaled(operation.value, unit) : operation.value
				}
			}
		];
	}
	if (operation.kind === 'background') {
		return [
			put(['world', 'background', 'enabled'], { kind: 'bool', value: true }),
			put(['world', 'background', 'kind'], { kind: 'enum', value: 'gradient' }),
			put(['world', 'background', 'top'], { kind: 'color', value: operation.top }),
			put(['world', 'background', 'bottom'], { kind: 'color', value: operation.bottom })
		];
	}
	verifyCamera(operation);
	return [
		put(['camera', 'eye'], { kind: 'vec3', value: scaled(operation.eye, unit) }),
		put(['camera', 'target'], { kind: 'vec3', value: scaled(operation.target, unit) }),
		put(['camera', 'fov'], { kind: 'float', value: operation.fov })
	];
}

function addCameraCuts(
	operation: Camera | undefined,
	base: Proposal,
	session: Session,
	prefix: string,
	capture: Capture
): Proposal {
	if (!operation?.cuts?.length) return base;
	const { fps, durationS, metresPerUnit, cameraIntervals } = session;
	const changes = [...base.changes];
	const timelineAppend = [...(base.timelineAppend ?? [])];
	const occupied = [...(capture.occupied ?? [])];
	const usedFrames = new Set<number>();
	for (const [index, cut] of operation.cuts.entries()) {
		verifyCamera(cut);
		const frame = Math.round(cut.atS * fps);
		const from = frame / fps;
		const to = (frame + 1) / fps;
		if (
			Math.abs(from - cut.atS) > 0.000001 ||
			frame < 1 ||
			to > durationS ||
			usedFrames.has(frame) ||
			cameraIntervals.some(({ startS, endS }) => startS < to && endS > from)
		)
			throw Error('Camera cuts need distinct free frames within the captured timeline.');
		const focus = Math.hypot(
			cut.eye[0] - cut.target[0],
			cut.eye[1] - cut.target[1],
			cut.eye[2] - cut.target[2]
		);
		if (focus <= clipMeters.near || focus >= clipMeters.far)
			throw Error('The cut camera aim must lie within the clipping planes.');
		const pose = {
			eye: scaled(cut.eye, metresPerUnit),
			target: scaled(cut.target, metresPerUnit),
			fov: cut.fov,
			focus
		};
		const motion = bakeCamera(
			cameraMotionTools[2],
			[
				{ ...pose, frame },
				{ ...pose, frame: frame + 1 }
			],
			fps,
			invocation(prefix + 'cut-' + (index + 1)),
			occupied
		);
		usedFrames.add(frame);
		for (const layer of motion.timelineAppend ?? []) {
			timelineAppend.push(layer);
			occupied.push(layer.handle, ...layer.clips.map(({ handle }) => handle));
		}
		for (const change of motion.changes) if (change.kind === 'create') occupied.push(change.handle);
		changes.push(...motion.changes);
	}
	if (timelineAppend.length > 16) throw Error('Too many timeline layers in one scene review.');
	return { changes, timelineAppend };
}

export function operationKey(operation: Operation) {
	if ('key' in operation) return localId(operation.key);
	if (operation.kind === 'pose') return localId(`pose-${operation.target}-${operation.property}`);
	return localId(operation.kind);
}

function admission(operations: readonly Operation[], session: Session) {
	const { scope } = session.intent;
	const seen = new Set<string>();
	const generators = new Set<string>();
	const approved = new Map(session.choices.map(({ alias, recipe }) => [alias, recipe]));
	for (const op of operations) {
		if (!operationsByScope[scope].includes(op.kind))
			throw Error('The ' + scope + ' scope does not admit ' + op.kind + '.');
		const key = operationKey(op);
		if (seen.has(key)) throw Error('Repeated plan operation ' + key + '.');
		seen.add(key);
		if (op.kind === 'use-recipe' && !approved.has(op.alias))
			throw Error('Recipe ' + op.alias + ' is outside the approved shortlist.');
		if (op.kind === 'rebuild') {
			if (generators.has(op.target)) throw Error('A plan rebuilds the same generator twice.');
			generators.add(op.target);
		}
	}
	if (
		session.requiredRecipe &&
		!operations.some((op) => op.kind === 'use-recipe' && op.alias === session.requiredRecipe)
	)
		throw Error(
			'This draft omitted the chosen recipe. Retry or choose automatic recipe selection explicitly.'
		);
	return approved;
}

export async function buildPlannedScene(
	draft: PlannedScene,
	session: Session,
	capture: Capture,
	limits: Readonly<Cost>
): Promise<Proposal & { inspection: SceneInspection }> {
	const approved = admission(draft.operations, session);
	if (!capture.snapshot) throw Error('Capture a scene before compiling a plan.');
	const used = new Set([
		...capture.snapshot.rows.map(({ key }) => key.split('/')[0]),
		...capture.snapshot.origins.map(({ invocation }) => invocation)
	]);
	let batch = 1;
	while ([...used].some((key) => key?.startsWith('plan-' + batch + '-'))) batch++;
	const prefix = 'plan-' + batch + '-';
	const placements: Placement[] = [];
	const calls: RecipeInvocation[] = [];
	const sites = new Map<string, RecipeSite>();
	const changes: Change[] = [];
	const placementsBySubject = new Map<
		string,
		{ invocations: readonly Invocation[]; repeat: boolean }
	>();
	let instances = 0;
	for (const op of draft.operations) {
		if (op.kind === 'assembly') {
			const count = op.repeat?.count ?? 1;
			if (
				!Number.isInteger(count) ||
				count < 1 ||
				count * (op.parts.length + 1) > limits.transforms
			)
				throw Error('Requested repetitions exceed the scene transform budget.');
			if (op.repeat) instances += count;
			const placed = assembly(op, prefix + op.key, count, session.metresPerUnit);
			placements.push(...placed);
			placementsBySubject.set(op.key, {
				invocations: placed.map(({ invocation }) => invocation),
				repeat: !!op.repeat
			});
		} else if (op.kind === 'use-recipe') {
			const call = prefix + op.key;
			sites.set(call, {
				attachment: { position: [...op.position], rotation: [...op.rotation] },
				references: session.references,
				capabilities: session.capabilities,
				sockets: session.sockets
			});
			calls.push({ invocation: call, recipe: op.alias, detail: 'standard', args: op.args });
			placementsBySubject.set(op.key, { invocations: [invocation(call)], repeat: false });
		} else if (op.kind !== 'revision' && op.kind !== 'rebuild') {
			changes.push(...settingChanges(op, session, capture.settings));
		}
	}
	const base: Plan = {
		scope: 'add',
		seed: session.seed,
		durationS: session.durationS,
		fps: session.fps,
		placements
	};
	const recipe = await composeRecipes(base, capture, limits, calls, {
		approved,
		sites,
		metresPerUnit: session.metresPerUnit,
		invoke: session.invoke,
		...(session.checkpoint ? { checkpoint: session.checkpoint } : {}),
		...(session.fingerprint ? { fingerprint: session.fingerprint } : {})
	});
	const rows = recipe.plan.placements.flatMap(({ fragment }) => fragment.rows);
	if (session.intent.still && rows.some(({ kind }) => kind === 'track'))
		throw Error('The brief requires a still scene.');
	const counts: Record<CountKind, number> = {
		subjects: draft.operations.filter(({ kind }) => kind === 'assembly' || kind === 'use-recipe')
			.length,
		parts: rows.filter((row) => row.kind === 'surface' && row.visible && row.enabled).length,
		instances
	};
	for (const { of, count } of session.intent.counts) {
		if (counts[of] !== count)
			throw Error(
				'Expected ' + count + ' ' + of + '; the expanded plan produced ' + counts[of] + '.'
			);
	}
	const interpretations = new Map<CountKind, number>();
	for (const { of, count } of draft.inferredCounts ?? []) {
		if (interpretations.has(of) || counts[of] !== count)
			throw Error(`The inferred ${of} count does not match the expanded plan.`);
		interpretations.set(of, count);
	}
	const compiled = await compileReviewed(
		recipe.plan,
		{ ...capture, approvedOrigins: recipe.origins },
		limits,
		session.checkpoint
	);
	const proposal = addCameraCuts(
		draft.operations.find((op): op is Camera => op.kind === 'camera'),
		compiled.proposal,
		session,
		prefix,
		capture
	);
	const deleted: Change[] =
		session.intent.scope === 'replace'
			? session.replacement.map((target) => ({ kind: 'delete', handle: target }))
			: [];
	const occupied = [...(capture.occupied ?? [])];
	const reserve = ({ changes, timelineAppend }: Proposal) => {
		for (const change of changes) if (change.kind === 'create') occupied.push(change.handle);
		for (const layer of timelineAppend ?? []) {
			occupied.push(layer.handle, ...layer.clips.map(({ handle }) => handle));
		}
	};
	reserve(proposal);
	const revision = compileRevisions(
		draft.operations.filter((op): op is Revision => op.kind === 'revision'),
		{
			scope: session.intent.scope,
			still: session.intent.still,
			refs: session.revisionRefs ?? [],
			trackFormats: session.trackFormats ?? [],
			capture: { ...capture.snapshot, settings: capture.settings },
			occupied,
			metresPerUnit: session.metresPerUnit,
			prefix
		}
	);
	reserve(revision);
	const rebuilds: Proposal[] = [];
	for (const operation of draft.operations) {
		if (operation.kind !== 'rebuild') continue;
		if (!session.rebuild) throw Error('Choose a generator from the current revision capture.');
		const rebuilt = await session.rebuild(operation.target, occupied);
		if (session.intent.still && rebuilt.timelineAppend?.length)
			throw Error('The brief requires a still scene.');
		reserve(rebuilt);
		rebuilds.push(rebuilt);
	}
	const authored = [...changes, ...revision.changes, ...rebuilds.flatMap(({ changes }) => changes)];
	const writes = new Set<string>();
	for (const change of authored) {
		if (change.kind !== 'set' && change.kind !== 'reference') continue;
		const key = [change.at.handle, ...change.at.fields].join('/');
		if (writes.has(key)) throw Error('A plan assigns the same authored field twice.');
		writes.add(key);
	}
	const result = [...deleted, ...proposal.changes, ...authored];
	if (!result.length) throw Error('The plan makes no editable scene changes.');
	const spatialMembers = new Set(
		proposal.changes.flatMap((change) =>
			change.kind === 'create' &&
			change.parent.handle === capture.settings &&
			(change.parent.fields[0] === 'entities' || change.parent.fields[0] === 'surfaces')
				? [change.handle]
				: []
		)
	);
	const handles = new Map(
		proposal.changes.flatMap((change) =>
			change.kind === 'set' &&
			spatialMembers.has(change.at.handle) &&
			change.at.fields.length === 1 &&
			change.at.fields[0] === 'key' &&
			change.value.kind === 'str'
				? [[change.value.value, change.at.handle] as const]
				: []
		)
	);
	const get = (site: Invocation, member: LocalId) => {
		const key = logicalKey(site, member);
		const handle = handles.get(key);
		if (!handle) throw Error('Missing compiled member for staged review.');
		return handle;
	};
	const entities = new Map<string, Handle[]>();
	const repeated: Handle[] = [];
	const subjectGroups: Handle[][] = [];
	const surfaces: Handle[] = [];
	const owners = draft.operations.flatMap((operation) =>
		operation.kind === 'pose'
			? [{ key: operationKey(operation), members: [session.editable.get(operation.target)!] }]
			: operation.kind === 'revision'
				? [
						{
							key: operationKey(operation),
							members: [
								session.revisionRefs?.find(({ alias }) => alias === operation.target)?.row.handle ??
									capture.settings
							]
						}
					]
				: []
	);
	const motionTimes = [
		...session.motionTimes,
		...[revision, ...rebuilds]
			.flatMap(({ timelineAppend }) => timelineAppend ?? [])
			.flatMap(({ clips }) =>
				clips.flatMap(({ startFrame, endFrame }) => [
					startFrame / session.fps,
					endFrame / session.fps
				])
			)
	];
	const byInvocation = new Map(
		recipe.plan.placements.map((placement) => [placement.invocation, placement])
	);
	for (const [alias, subject] of placementsBySubject) {
		const roots: Handle[] = [];
		const members: Handle[] = [];
		for (const site of subject.invocations) {
			const placed = byInvocation.get(site)!;
			for (const row of placed.fragment.rows) {
				if (row.kind === 'entity') {
					const handle = get(site, row.id);
					const selector = alias + '/' + row.id;
					const selected = entities.get(selector) ?? [];
					selected.push(handle);
					entities.set(selector, selected);
					members.push(handle);
					if (row.parent === undefined) roots.push(handle);
				} else if (row.kind === 'surface') {
					surfaces.push(get(site, row.id));
				} else if (row.kind === 'track' && row.enabled) {
					motionTimes.push(row.interval.startS, row.interval.endS);
					for (const key of row.keys) motionTimes.push(key.timeS);
				}
			}
		}
		entities.set(alias, roots);
		owners.push({ key: localId(alias), members });
		subjectGroups.push(roots);
		if (subject.repeat) repeated.push(...roots);
	}
	const resolvePart = (alias: string) => {
		const match = session.revisionRefs?.find(
			(ref) => ref.alias === alias && ref.row.kind === 'entity'
		);
		const captured = session.editable.get(alias) ?? match?.row.handle;
		const generated = entities.get(alias);
		if (captured) return generated ? [] : [captured];
		return generated ?? [];
	};
	const inspection = sampleInspection(
		{
			checks: resolveChecks(draft.checks ?? [], resolvePart, session.durationS),
			counts: session.intent.counts.map(({ of, count }) => ({ of, count })),
			subjectGroups,
			instances: repeated,
			surfaces
		},
		session.cueTimes,
		motionTimes
	);
	const diagnostics = [
		...(proposal.review?.diagnostics ?? []),
		...rebuilds.flatMap(({ review }) => review?.diagnostics ?? []),
		...[...interpretations]
			.filter(([of]) => !session.intent.counts.some((explicit) => explicit.of === of))
			.map(([of, count]) => ({
				code: localId('interpreted-' + of),
				severity: 'info' as const,
				expected: 'Review the inferred count',
				actual: `The plan interprets the brief as ${count} ${of}.`
			})),
		...(draft.interpretation
			? [
					{
						code: localId('plan-interpretation'),
						severity: 'info' as const,
						expected: 'Review the interpretation before applying',
						actual: draft.interpretation
					}
				]
			: []),
		...draft.limitations.map((actual) => ({
			code: localId('plan-limitation'),
			severity: 'warning' as const,
			expected: 'A complete editable scene',
			actual
		})),
		...(deleted.length
			? [
					{
						code: localId('replace-scene'),
						severity: 'warning' as const,
						expected: 'Review the explicit scene replacement',
						actual: 'Removes ' + deleted.length + ' authored items before building the replacement.'
					}
				]
			: [])
	];
	const overrides = rebuilds.flatMap(({ review }) => review?.overrides ?? []);
	const timelineAppend = [proposal, revision, ...rebuilds].flatMap(
		({ timelineAppend }) => timelineAppend ?? []
	);
	return {
		...proposal,
		...(timelineAppend.length ? { timelineAppend } : {}),
		changes: result,
		inspection: {
			...inspection,
			repairContext: { draft: { ...draft, checks: draft.checks ?? [] }, owners }
		},
		...(diagnostics.length || overrides.length
			? {
					review: {
						...proposal.review,
						...(diagnostics.length ? { diagnostics } : {}),
						...(overrides.length
							? { overrides: [...(proposal.review?.overrides ?? []), ...overrides] }
							: {})
					}
				}
			: {})
	};
}
