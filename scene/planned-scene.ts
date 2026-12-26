import type { FeatureContracts } from '@golden/sdk';
import type { Change, Proposal } from './changes.ts';
import { compileReviewed, type Checkpoint } from './compile.ts';
import { composeRecipes, type RecipeInvocation, type RecipeSite } from './compose-providers.ts';
import type { Cost } from './cost.ts';
import { invocation, localId, type Handle, type LogicalKey } from './identity.ts';
import type { CountKind, PlanningIntent, RecipeChoice } from './planning.ts';
import { providerKeys } from './provider-limits.ts';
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
type Camera = { kind: 'camera'; eye: Vec3; target: Vec3; fov: number };
type Operation = Assembly | UseRecipe | Pose | Background | Camera;
export const operationsByScope: Record<PlanningIntent['scope'], readonly Operation['kind'][]> = {
	create: ['assembly', 'use-recipe', 'background', 'camera'],
	add: ['assembly', 'use-recipe'],
	edit: ['pose', 'background', 'camera'],
	'revise-shot': ['camera'],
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
	operations: (Exclude<Operation, Assembly> | ModelAssembly)[];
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
	choices: readonly RecipeChoice[];
	requiredRecipe?: string;
	references: ReadonlyMap<string, LogicalKey>;
	sockets: RecipeSite['sockets'];
	editable: ReadonlyMap<string, Handle>;
	capabilities: ReadonlySet<string>;
	replacement: readonly Handle[];
	invoke(alias: string, input: RecipeInput): Promise<RecipeOutput>;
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
	if (
		operation.eye.every((component, index) => component === operation.target[index]) ||
		!(operation.fov > 0 && operation.fov < 180)
	)
		throw Error(
			'Use distinct camera and aim positions and a vertical field of view between 0 and 180 degrees.'
		);
	return [
		put(['camera', 'eye'], { kind: 'vec3', value: scaled(operation.eye, unit) }),
		put(['camera', 'target'], { kind: 'vec3', value: scaled(operation.target, unit) }),
		put(['camera', 'fov'], { kind: 'float', value: operation.fov })
	];
}

export function operationKey(operation: Operation) {
	if ('key' in operation) return localId(operation.key);
	if (operation.kind === 'pose') return localId(`pose-${operation.target}-${operation.property}`);
	return localId(operation.kind);
}

function admission(operations: readonly Operation[], session: Session) {
	const { scope } = session.intent;
	const seen = new Set<string>();
	const approved = new Map(session.choices.map(({ alias, recipe }) => [alias, recipe]));
	for (const op of operations) {
		if (!operationsByScope[scope].includes(op.kind))
			throw Error('The ' + scope + ' scope does not admit ' + op.kind + '.');
		const key = operationKey(op);
		if (seen.has(key)) throw Error('Repeated plan operation ' + key + '.');
		seen.add(key);
		if (op.kind === 'use-recipe' && !approved.has(op.alias))
			throw Error('Recipe ' + op.alias + ' is outside the approved shortlist.');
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
): Promise<Proposal> {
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
			placements.push(...assembly(op, prefix + op.key, count, session.metresPerUnit));
		} else if (op.kind === 'use-recipe') {
			const call = prefix + op.key;
			sites.set(call, {
				attachment: { position: [...op.position], rotation: [...op.rotation] },
				references: session.references,
				capabilities: session.capabilities,
				sockets: session.sockets
			});
			calls.push({ invocation: call, recipe: op.alias, detail: 'standard', args: op.args });
		} else {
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
	const { proposal } = await compileReviewed(
		recipe.plan,
		{ ...capture, approvedOrigins: recipe.origins },
		limits,
		session.checkpoint
	);
	const deleted: Change[] =
		session.intent.scope === 'replace'
			? session.replacement.map((target) => ({ kind: 'delete', handle: target }))
			: [];
	const result = [...deleted, ...proposal.changes, ...changes];
	if (!result.length) throw Error('The plan makes no editable scene changes.');
	const diagnostics = [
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
	return {
		...proposal,
		changes: result,
		...(diagnostics.length ? { review: { ...proposal.review, diagnostics } } : {})
	};
}
