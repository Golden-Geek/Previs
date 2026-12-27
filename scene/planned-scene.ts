import type { FeatureContracts } from '@golden/sdk';
import type { Change, Literal, Proposal } from './changes.ts';
import { compileReviewed, type Checkpoint } from './compile.ts';
import {
	composeRecipes,
	type ApprovedRecipe,
	type RecipeInvocation,
	type RecipeSite
} from './compose-providers.ts';
import { shortText, type Cost } from './cost.ts';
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
	normalizeModelRevision,
	type ModelRevision,
	type Revision,
	type RevisionReference,
	type TrackFormat
} from './revision.ts';
import { bakeCamera, cameraMotionTools } from './stage/camera-motion.ts';
import type { CaptureValue } from './stage/capture.ts';
import { clipMeters } from './stage/framing.ts';
import { frameTransform } from './stage/frames.ts';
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
export const coreShapes = [
	'box',
	'sphere',
	'cylinder',
	'cone',
	'capsule',
	'plane',
	'ring'
] as const;

interface Part {
	id: string;
	label: string;
	parent?: string;
	position: Vec3;
	rotation: Vec3;
	pivot?: Vec3;
	shape: (typeof coreShapes)[number];
	size: Vec3;
	wallThickness?: number;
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
type Background = { kind: 'background'; top?: Color; bottom?: Color };
type CameraPose = { eye: Vec3; target: Vec3; fov: number };
type CameraCut = CameraPose & { atS: number };
type CameraFollow = { source: 'alias' | 'part'; target: string };
type Camera = Partial<CameraPose> & { kind: 'camera'; cuts?: CameraCut[]; follow?: CameraFollow };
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

type CountClaim = { of: CountKind; count: number; excerpt?: string };

export type PlannedScene = {
	operations: Operation[];
	interpretation: string;
	limitations: string[];
	blockingConflict?: string;
	counts?: CountClaim[];
	checks?: SceneCheck[];
	outline?: SceneOutline;
};

type OptionalFields<T, K extends keyof T> = Omit<T, K> & { [P in K]-?: NonNullable<T[P]>[] };
type ModelControl =
	| (Extract<PartControl, { property: 'scale' }> & { initial: number[] })
	| Exclude<PartControl, { property: 'scale' }>;
const metresByUnit = { m: 1, cm: 0.01, mm: 0.001 } as const;
type LengthUnit = keyof typeof metresByUnit;
export const lengthUnits = Object.keys(metresByUnit) as LengthUnit[];
type ModelDistance = { coordinates: Vec3; unit: LengthUnit };
type ModelLength = { value: number; unit: LengthUnit };
const distanceMetres = ({ coordinates: [x, y, z], unit }: ModelDistance): Vec3 => {
	const factor = metresByUnit[unit];
	return [x * factor, y * factor, z * factor];
};
type ModelMotion = Interval &
	(
		| { channel: 'position'; from: ModelDistance; to: ModelDistance }
		| { channel: 'rotation'; from: Vec3; to: Vec3 }
	);
type ModelPart = Omit<
	Part,
	| 'label'
	| 'scale'
	| 'controls'
	| 'position'
	| 'size'
	| 'parent'
	| 'pivot'
	| 'wallThickness'
	| 'motion'
> & {
	partLabel: string;
	position: ModelDistance;
	size: ModelDistance;
	parent: string[];
	pivot: ModelDistance[];
	wallThickness: ModelLength[];
	controls: ModelControl[][];
	motion: ModelMotion[];
};
type ModelAssemblyPlacement =
	| { frame: 'world' }
	| { frame: 'assembly-local' | 'world-with-origin'; position: ModelDistance; rotation: Vec3 };
type ModelAssembly = Omit<Assembly, 'parts' | 'label' | 'position' | 'rotation' | 'repeat'> & {
	assemblyLabel: string;
	assemblyPlacement: ModelAssemblyPlacement;
	copies: { count: number; step: ModelDistance }[];
	parts: ModelPart[];
};
type ModelOutline = Omit<SceneOutline, 'items'> & {
	items: OptionalFields<SceneOutline['items'][number], 'option'>[];
};
type OutlineDecision =
	| { kind: 'conflict'; reason: string }
	| {
			kind: 'outline';
			summary: string;
			items: ({
				label: string;
				description: string;
			} & (
				| { action: 'camera' | 'background' }
				| { action: 'assembly' | 'pose' | 'revision'; key: string }
				| { action: 'use-recipe' | 'rebuild'; key: string; option: string }
			))[];
	  };

export function normalizeModelOutline({ decision }: { decision: OutlineDecision }): PlannedScene {
	if (decision.kind === 'conflict')
		return {
			interpretation: '',
			limitations: [],
			operations: [],
			blockingConflict: decision.reason
		};
	const { items } = decision;
	const summary = shortText(decision.summary.trim(), 512);
	return {
		interpretation: summary,
		limitations: [],
		operations: [],
		outline: {
			summary,
			items: items.map(({ action, ...item }) => ({
				...item,
				kind: action,
				key: 'key' in item ? item.key : action
			}))
		}
	};
}

type ModelTrackEndpoint = Pick<Revision, 'key' | 'target'> &
	Omit<Extract<Revision['edit'], { action: 'track-endpoint' }>, 'action'> & {
		kind: 'track-endpoint';
	};
type ModelOperation =
	| Exclude<Operation, Assembly | Background | Camera | Revision>
	| ModelAssembly
	| ModelRevision
	| ModelTrackEndpoint;
type Action<T> = T extends { kind: infer Kind } ? Omit<T, 'kind'> & { action: Kind } : never;
type ModelCameraPose = { eye: ModelDistance; aim: ModelDistance; fov: number };
type ModelScene = Omit<
	PlannedScene,
	'outline' | 'operations' | 'checks' | 'counts' | 'blockingConflict'
> & {
	blockingConflict: string[];
	counts: OptionalFields<CountClaim, 'excerpt'>[];
	reviewChecks?: SceneCheck[];
	outline: ModelOutline[];
	backgroundGradient: { top: Color[]; bottom: Color[] }[];
	cameraView: (OptionalFields<ModelCameraPose, keyof ModelCameraPose> & {
		timelineCuts: (ModelCameraPose & { atS: number })[];
		follow: CameraFollow[];
	})[];
	authoring: { kind: 'settings-only' } | { kind: 'scene'; operations: Action<ModelOperation>[] };
};

export function normalizeModelPlan({
	authoring,
	outline,
	backgroundGradient,
	cameraView: [camera],
	counts,
	blockingConflict: [blockingConflict],
	reviewChecks,
	...text
}: ModelScene): PlannedScene {
	const approved = outline[0];
	const operations = authoring.kind === 'scene' ? authoring.operations : [];
	const normalized = operations.map<Operation>(({ action, ...fields }) => {
		const operation = { kind: action, ...fields } as ModelOperation;
		if (operation.kind === 'track-endpoint') {
			const { key, target, end, value } = operation;
			return { kind: 'revision', key, target, edit: { action: 'track-endpoint', end, value } };
		}
		if (operation.kind === 'revision') return normalizeModelRevision(operation);
		if (operation.kind !== 'assembly') return operation;
		const {
			copies: [repeat],
			parts,
			assemblyLabel,
			assemblyPlacement,
			...identity
		} = operation;
		const position =
			assemblyPlacement.frame === 'world' ? zero : distanceMetres(assemblyPlacement.position);
		const rotation = assemblyPlacement.frame === 'world' ? zero : assemblyPlacement.rotation;
		const toLocal =
			assemblyPlacement.frame === 'world-with-origin'
				? frameTransform(position, zero, rotation, 1).fromParent
				: undefined;
		return {
			...identity,
			position,
			rotation,
			label: assemblyLabel,
			...(repeat ? { repeat: { ...repeat, step: distanceMetres(repeat.step) } } : {}),
			parts: parts.map(
				({
					partLabel,
					parent,
					pivot,
					wallThickness: [thickness],
					controls: [controls],
					motion,
					...part
				}) => {
					const scale = controls?.find((control) => control.property === 'scale')?.initial[0];
					const convert = parent[0] ? undefined : toLocal;
					const positionMetres = (position: ModelDistance) => {
						const metres = distanceMetres(position);
						return convert ? convert(metres) : metres;
					};
					const parentKey = parent[0];
					const prefix = identity.key + '/';
					const localParent = parentKey?.startsWith(prefix)
						? parentKey.slice(prefix.length)
						: parentKey;
					const [track] = motion;
					return {
						...part,
						position: positionMetres(part.position),
						size: distanceMetres(part.size),
						label: partLabel,
						...(parentKey ? { parent: localParent } : {}),
						...(pivot[0] ? { pivot: distanceMetres(pivot[0]) } : {}),
						...(scale !== undefined ? { scale } : {}),
						...(thickness && { wallThickness: thickness.value * metresByUnit[thickness.unit] }),
						...(controls && {
							controls: controls.map<PartControl>((control) =>
								control.property === 'scale'
									? { property: 'scale', label: control.label, min: control.min, max: control.max }
									: control
							)
						}),
						...(track && {
							motion: {
								property: track.channel,
								startS: track.startS,
								endS: track.endS,
								from: track.channel === 'position' ? positionMetres(track.from) : track.from,
								to: track.channel === 'position' ? positionMetres(track.to) : track.to
							}
						})
					};
				}
			)
		};
	});
	if (camera) {
		const {
			eye: [eye],
			aim: [target],
			fov: [fov],
			timelineCuts,
			follow: [follow]
		} = camera;
		const cuts = timelineCuts.map(({ eye, aim, ...cut }) => ({
			...cut,
			eye: distanceMetres(eye),
			target: distanceMetres(aim)
		}));
		normalized.push({
			kind: 'camera',
			...(eye && { eye: distanceMetres(eye) }),
			...(target && { target: distanceMetres(target) }),
			...(fov !== undefined && { fov }),
			...(cuts.length ? { cuts } : {}),
			...(follow && { follow })
		});
	}
	const gradient = backgroundGradient[0];
	if (gradient) {
		const {
			top: [top],
			bottom: [bottom]
		} = gradient;
		if (top || bottom)
			normalized.push({ kind: 'background', ...(top && { top }), ...(bottom && { bottom }) });
	}
	return {
		...text,
		...(blockingConflict?.trim() && { blockingConflict: blockingConflict.trim() }),
		...(reviewChecks ? { checks: reviewChecks } : {}),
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
		...(counts.length
			? {
					counts: counts.map(({ excerpt, ...claim }) => {
						const text = excerpt[0]?.trim();
						return text ? { ...claim, excerpt: text } : claim;
					})
				}
			: {}),
		operations: normalized
	};
}

interface Session {
	intent: Pick<PlanningIntent, 'brief' | 'scope' | 'counts' | 'still'>;
	fps: number;
	durationS: number;
	seed: number;
	metresPerUnit: number;
	settingsBefore: ReadonlyMap<string, CaptureValue>;
	choices: readonly { alias: string; recipe: ApprovedRecipe }[];
	requiredRecipe?: string;
	references: ReadonlyMap<string, LogicalKey>;
	sockets: RecipeSite['sockets'];
	editable: ReadonlyMap<string, Handle>;
	revisionRefs?: readonly RevisionReference[];
	trackFormats?: readonly (TrackFormat & { alias: string })[];
	capabilities: ReadonlySet<string>;
	replacement: { roots: readonly Handle[]; total: number };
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

function sameLiteral(value: Literal, previous: CaptureValue | undefined) {
	return (
		value.kind === previous?.kind && JSON.stringify(value.value) === JSON.stringify(previous.value)
	);
}

function partShape(part: Part, unit: number): Extract<LocalRow, { kind: 'geometry' }>['shape'] {
	if (part.shape !== 'ring') {
		if (part.wallThickness !== undefined) throw Error('Wall thickness is available on rings.');
		return { kind: part.shape };
	}
	const radius = Math.min(part.size[0], part.size[2]) / 2;
	const thickness = part.wallThickness ?? radius * 0.35;
	if (!(thickness >= radius * 0.002 && thickness <= radius * 0.98))
		throw Error(
			'Ring wall thickness must be between 0.2% and 98% of its smaller horizontal radius.'
		);
	return { kind: 'ring', thickness: thickness / unit };
}

function partRows(part: Part, unit: number): LocalRow[] {
	const id = localId(part.id);
	if (part.parent?.includes('/'))
		throw Error('Attach the part to a local parent in the same assembly.');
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
			shape: partShape(part, unit),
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

function assembly(
	part: Assembly,
	name: string,
	count: number,
	unit: number,
	partLabels: ReadonlySet<string>
): Placement[] {
	const rows = part.parts.flatMap((member) => partRows(member, unit));
	const step = part.repeat?.step ?? zero;
	let rootLabel = part.label.trim() || 'Item';
	if (partLabels.has(rootLabel)) {
		const base = rootLabel + ' assembly';
		rootLabel = base;
		for (let suffix = 2; partLabels.has(rootLabel); suffix++) rootLabel = base + ' ' + suffix;
	}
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
						label: rootLabel,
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

function verifyCamera(eye: Vec3 | undefined, target: Vec3 | undefined, fov: number | undefined) {
	if (
		(eye && target && eye.every((component, index) => component === target[index])) ||
		(fov !== undefined && !(fov >= 1 && fov <= 175))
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
		const { top, bottom } = operation;
		return [
			...(top && bottom
				? [
						put(['world', 'background', 'enabled'], { kind: 'bool', value: true }),
						put(['world', 'background', 'kind'], { kind: 'enum', value: 'gradient' })
					]
				: []),
			...(top ? [put(['world', 'background', 'top'], { kind: 'color', value: top })] : []),
			...(bottom ? [put(['world', 'background', 'bottom'], { kind: 'color', value: bottom })] : [])
		];
	}
	const { eye, target, fov, follow, cuts } = operation;
	if (follow && cuts?.length)
		throw Error('Use a camera attachment or fixed world camera cuts in the same draft.');
	if (follow && (!eye || !target))
		throw Error('A camera attachment needs both the local eye and aim coordinates.');
	const current = (field: 'eye' | 'target') => {
		const value = session.settingsBefore.get('camera/' + field);
		return value?.kind === 'vec3' ? value.value : undefined;
	};
	const nextEye = eye && scaled(eye, unit);
	const nextTarget = target && scaled(target, unit);
	verifyCamera(
		nextEye ?? (nextTarget && current('eye')),
		nextTarget ?? (nextEye && current('target')),
		fov
	);
	return [
		...(nextEye ? [put(['camera', 'eye'], { kind: 'vec3', value: nextEye })] : []),
		...(nextTarget ? [put(['camera', 'target'], { kind: 'vec3', value: nextTarget })] : []),
		...(fov !== undefined ? [put(['camera', 'fov'], { kind: 'float', value: fov })] : [])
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
		verifyCamera(cut.eye, cut.target, cut.fov);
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
	if (
		session.intent.still &&
		draft.operations.some(
			(op) => op.kind === 'assembly' && op.parts.some(({ motion }) => motion !== undefined)
		)
	)
		throw Error('The brief requires a still scene, but the draft adds local motion.');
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
	const partLabels = new Set(
		draft.operations.flatMap((op) =>
			op.kind === 'assembly' ? op.parts.map(({ label }) => label.trim() || 'Item') : []
		)
	);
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
			const placed = assembly(op, prefix + op.key, count, session.metresPerUnit, partLabels);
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
	const requirements = new Map<CountKind, CountClaim>(
		session.intent.counts.map(({ of, count }) => [of, { of, count }])
	);
	const interpretations = new Map<CountKind, CountClaim>();
	const reviewsNewCounts =
		session.intent.scope !== 'revise-shot' &&
		(session.intent.scope !== 'edit' || counts.subjects > 0);
	for (const claim of (reviewsNewCounts ? draft.counts : undefined) ?? []) {
		const { of, count, excerpt } = claim;
		const grounded = !!excerpt && /\p{L}/u.test(excerpt) && session.intent.brief.includes(excerpt);
		const reviewed = grounded ? claim : { of, count };
		const previous = interpretations.get(of);
		if (previous) {
			if (
				previous.excerpt &&
				reviewed.excerpt &&
				previous.count !== count &&
				!session.intent.counts.some((explicit) => explicit.of === of)
			)
				throw Error(
					`The draft found conflicting counts for ${of}. Clarify the requested quantity.`
				);
			if (previous.excerpt || !reviewed.excerpt) continue;
		}
		interpretations.set(of, reviewed);
		if (grounded && !requirements.has(of)) requirements.set(of, reviewed);
	}
	for (const { of, count, excerpt } of requirements.values()) {
		if (counts[of] === count) continue;
		const mismatch = `Expected ${count} ${of}; the expanded plan produced ${counts[of]}.`;
		throw Error(excerpt ? `The brief says “${excerpt}”. ${mismatch}` : mismatch);
	}
	const compiled = await compileReviewed(
		recipe.plan,
		{ ...capture, approvedOrigins: recipe.origins },
		limits,
		session.checkpoint
	);
	const camera = draft.operations.find((op): op is Camera => op.kind === 'camera');
	const proposal = addCameraCuts(camera, compiled.proposal, session, prefix, capture);
	const deleted: Change[] =
		session.intent.scope === 'replace'
			? session.replacement.roots.map((target) => ({ kind: 'delete', handle: target }))
			: [];
	const occupied = [...(capture.occupied ?? [])];
	const reserve = ({ changes, timelineAppend }: Proposal) => {
		for (const change of changes) if (change.kind === 'create') occupied.push(change.handle);
		for (const layer of timelineAppend ?? []) {
			occupied.push(layer.handle, ...layer.clips.map(({ handle }) => handle));
		}
	};
	reserve(proposal);
	const revisions = draft.operations.filter((op): op is Revision => op.kind === 'revision');
	if (revisions.length && session.checkpoint) await session.checkpoint();
	const revision = compileRevisions(revisions, {
		scope: session.intent.scope,
		still: session.intent.still,
		refs: session.revisionRefs ?? [],
		trackFormats: session.trackFormats ?? [],
		capture: { ...capture.snapshot, settings: capture.settings },
		occupied,
		metresPerUnit: session.metresPerUnit,
		prefix
	});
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
	if (revisions.length && session.checkpoint) await session.checkpoint();
	const authored = [...changes, ...revision.changes, ...rebuilds.flatMap(({ changes }) => changes)];
	const writes = new Map<string, Extract<Change, { kind: 'set' | 'reference' }>>();
	const edits: Change[] = [];
	for (const change of authored) {
		if (change.kind === 'set' || change.kind === 'reference') {
			const path = change.at.fields.join('/');
			const key = change.at.handle + '/' + path;
			const previous = writes.get(key);
			const rootSetting = change.kind === 'set' && change.at.handle === capture.settings;
			if (previous) {
				if (rootSetting && previous.kind === 'set' && sameLiteral(change.value, previous.value))
					continue;
				throw Error('A plan assigns the same authored field twice.');
			}
			writes.set(key, change);
			if (rootSetting && sameLiteral(change.value, session.settingsBefore.get(path))) continue;
		}
		edits.push(change);
	}
	const spatialMembers = new Set<Handle>(
		capture.snapshot.rows.filter((row) => row.kind === 'entity').map(({ handle }) => handle)
	);
	for (const change of proposal.changes) {
		if (change.kind !== 'create') continue;
		const { handle: owner, fields } = change.parent;
		if (
			(owner === capture.settings && (fields[0] === 'entities' || fields[0] === 'surfaces')) ||
			(!fields.length && spatialMembers.has(owner))
		)
			spatialMembers.add(change.handle);
	}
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
	const follow = camera?.follow;
	const followLabel =
		follow?.source === 'part' ? follow.target.trim().normalize('NFC').toLowerCase() : undefined;
	const namedTargets: Handle[] = [];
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
			const visualParts = followLabel
				? new Set(
						placed.fragment.rows.flatMap((row) => (row.kind === 'surface' ? [row.entity] : []))
					)
				: undefined;
			for (const row of placed.fragment.rows) {
				if (row.kind === 'entity') {
					const handle = get(site, row.id);
					if (
						visualParts?.has(row.id) &&
						row.label.trim().normalize('NFC').toLowerCase() === followLabel
					)
						namedTargets.push(handle);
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
	if (follow) {
		const targets = follow.source === 'part' ? namedTargets : resolvePart(follow.target);
		if (targets.length !== 1)
			throw Error(
				'The output camera needs one unambiguous entity to follow. Choose a unique new part label or a captured alias.'
			);
		const target = { handle: targets[0]!, fields: [] };
		for (const field of ['eye_parent', 'target_parent'])
			edits.push({
				kind: 'reference',
				at: { handle: capture.settings, fields: [localId('camera'), localId(field)] },
				target
			});
		if (
			!sameLiteral(
				{ kind: 'bool', value: false },
				session.settingsBefore.get('camera/target_bounds')
			)
		)
			edits.push({
				kind: 'set',
				at: { handle: capture.settings, fields: [localId('camera'), localId('target_bounds')] },
				value: { kind: 'bool', value: false }
			});
	}
	const result = [...deleted, ...proposal.changes, ...edits];
	if (!result.length) throw Error('The plan makes no editable scene changes.');
	const checks = [...(draft.checks ?? [])];
	for (const cut of camera?.cuts ?? []) {
		if (!checks.some((check) => check.kind === 'cut' && check.atS === cut.atS))
			checks.push({ kind: 'cut', ...cut });
	}
	const inspection = sampleInspection(
		{
			checks: resolveChecks(checks, resolvePart, session.durationS),
			counts: [...requirements.values()].map(({ of, count }) => ({ of, count })),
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
		...[...interpretations.values()]
			.filter(
				({ of, count }) =>
					counts[of] !== count || !session.intent.counts.some((explicit) => explicit.of === of)
			)
			.map(({ of, count, excerpt }) => {
				const actual = counts[of];
				const describe = (value: number) => value + ' ' + (value === 1 ? of.slice(0, -1) : of);
				if (excerpt && requirements.get(of)?.excerpt === excerpt)
					return {
						code: localId('brief-count-' + of),
						severity: 'info' as const,
						expected: 'Review the count taken from the brief',
						actual: `“${excerpt}”. Expansion produced ${describe(actual)}.`
					};
				return {
					code: localId('interpreted-' + of),
					severity: actual === count ? ('info' as const) : ('warning' as const),
					expected: 'Review the inferred count',
					actual:
						actual === count
							? `The plan interprets the brief as ${describe(count)}.`
							: `The planner inferred ${describe(count)}. Expansion produced ${describe(actual)}.`
				};
			}),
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
						actual:
							'Removes ' +
							session.replacement.total +
							' authored items before building the replacement.'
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
