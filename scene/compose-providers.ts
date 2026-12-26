import type { CatalogEntry, FeatureContracts } from '@golden/sdk';
import { resolveArguments } from '../sdk/arguments.ts';
import type { Checkpoint } from './compile.ts';
import { Budget, type Cost } from './cost.ts';
import {
	invocation,
	localId,
	logicalKey,
	memberSeed,
	type Invocation,
	type LogicalKey
} from './identity.ts';
import { originLimits, prepareOrigins } from './origins.ts';
import { providerKeys, providerLimits } from './provider-limits.ts';
import { providerScale, scaleRecipeRow, scaleTrack } from './provider-units.ts';
import { readOriginInput, readPlan } from './read.ts';
import type { ApprovedOrigin, CapturedMember, ChildBinding, Interval, Plan } from './types.ts';
import { validate, type Capture } from './validate.ts';

type RecipeKey = typeof providerKeys.recipe;
type Recipe = FeatureContracts[RecipeKey];
type Request = Recipe['input'];
export type ApprovedRecipe = Pick<
	CatalogEntry<RecipeKey>,
	'contract' | 'implementation' | 'version' | 'minor' | 'revision'
> & {
	readonly descriptor: Pick<
		CatalogEntry<RecipeKey>['descriptor'],
		'requires' | 'inputs' | 'estimate'
	>;
};
type Reference = Request['references'][number];
type Remaining = Request['remaining'];
type MotionKey = typeof providerKeys.motion;
type Motion = FeatureContracts[MotionKey];
type MotionRequest = Motion['input'];
type Estimate = Recipe['contribution']['estimate'];

export interface RecipeInvocation {
	readonly invocation: string;
	readonly recipe: string;
	readonly args: Request['args'];
	readonly detail: Request['detail'];
	readonly seed?: number;
	readonly children?: readonly ChildBinding[];
}

/** Local admission data obtained from the scene capture and the selected attachment. */
export interface RecipeSite {
	readonly attachment: Request['attachment'];
	readonly sockets: Request['sockets'];
	readonly capabilities: ReadonlySet<string>;
	readonly references: ReadonlyMap<string, LogicalKey>;
}

export interface RecipeSession {
	readonly approved: ReadonlyMap<string, ApprovedRecipe>;
	readonly sites: ReadonlyMap<string, RecipeSite>;
	readonly metresPerUnit?: number;
	readonly fingerprint?: (text: string) => string;
	readonly checkpoint?: Checkpoint;
	/** The service invokes the handle from the reviewed preflight, with its frozen revision. */
	invoke(handle: string, input: Request): Promise<Recipe['output']>;
}

export interface MotionInvocation {
	readonly invocation: string;
	readonly motion: string;
	readonly args: MotionRequest['args'];
	readonly interval: Interval;
	readonly phase: number;
	readonly children?: readonly ChildBinding[];
}

type MotionTarget = MotionRequest['targets'][number];
type MotionProperty = MotionTarget['properties'][number];

export interface MotionTargetSite {
	readonly key: LogicalKey;
	readonly properties: readonly MotionProperty[];
	readonly sockets: MotionTarget['sockets'];
	readonly joint?: MotionTarget['joint'];
}

export interface MotionSite {
	readonly interval: Interval;
	readonly capabilities: ReadonlySet<string>;
	readonly targets: ReadonlyMap<string, MotionTargetSite>;
}

export interface MotionSession {
	readonly approved: ReadonlyMap<string, CatalogEntry<MotionKey>>;
	readonly sites: ReadonlyMap<string, MotionSite>;
	readonly metresPerUnit?: number;
	readonly checkpoint?: Checkpoint;
	invoke(handle: string, input: MotionRequest): Promise<Motion['output']>;
}

function allowances(limit: Readonly<Cost>, used: Readonly<Cost>): Remaining {
	return {
		transforms: Math.min(providerLimits.rows, limit.transforms - used.transforms),
		drawables: Math.min(providerLimits.rows, limit.drawables - used.drawables),
		components: Math.min(providerLimits.rows, limit.components - used.components),
		tracks: Math.min(providerLimits.tracks, limit.tracks - used.tracks),
		keys: Math.min(providerLimits.keys * providerLimits.tracks, limit.keys - used.keys),
		depth: Math.min(64, limit.depth),
		instances: Math.min(providerLimits.rows, limit.instances - used.instances),
		samples: Math.min(providerLimits.samples, limit.samples - used.samples)
	};
}

function compare(a: string, b: string) {
	return a < b ? -1 : a > b ? 1 : 0;
}

function admittedArguments(
	inputs: ApprovedRecipe['descriptor']['inputs'],
	supplied: Request['args'],
	references: Reference[],
	keys: ReadonlyMap<string, LogicalKey>
) {
	const resolved = resolveArguments(inputs, supplied, references);
	const args: Request['args'] = [];
	const provenance: ApprovedOrigin['arguments'][number][] = [];
	const specs = new Map(inputs.map((spec) => [spec.key, spec]));
	for (const [key, argument] of [...resolved].sort(([a], [b]) => compare(a, b))) {
		const spec = specs.get(key)!;
		const { key: _, ...value } = argument;
		const input = readOriginInput(
			value.kind === 'reference'
				? { kind: 'reference', value: keys.get(value.value) }
				: 'min' in spec
					? { ...value, min: spec.min, max: spec.max }
					: spec.kind === 'enum'
						? { ...value, choices: spec.choices }
						: value
		);
		provenance.push({ key: localId(key), input });
		args.push(
			argument.kind === 'vector' || argument.kind === 'color'
				? { ...argument, value: [...argument.value] }
				: { ...argument }
		);
	}
	return { args, provenance };
}

function originFor(
	id: Invocation,
	seed: number,
	route: ApprovedRecipe | CatalogEntry<MotionKey>,
	args: ApprovedOrigin['arguments']
): ApprovedOrigin {
	const { implementation, version, contract, minor, revision } = route;
	return {
		invocation: id,
		provider: { implementation, version, contract, minor, revision },
		seed: memberSeed(
			seed,
			logicalKey(id, localId(contract === providerKeys.recipe ? 'recipe' : 'motion'))
		),
		arguments: args,
		buildRevision: 1
	};
}

function bindRecipe(
	call: RecipeInvocation,
	seed: number,
	session: RecipeSession,
	byKey: ReadonlyMap<LogicalKey, CapturedMember>
) {
	const id = invocation(call.invocation);
	const route = session.approved.get(localId(call.recipe));
	if (!route || route.contract !== providerKeys.recipe)
		throw Error('Unapproved recipe ' + call.recipe);
	const site = session.sites.get(id);
	if (!site) throw Error('Unapproved recipe placement ' + id);
	const { descriptor } = route;
	if (descriptor.requires.some((capability) => !site.capabilities.has(capability)))
		throw Error('Missing context for ' + call.recipe);
	if (site.references.size > providerLimits.targets || site.sockets.length > providerLimits.sockets)
		throw Error('Too many recipe references or sockets');
	const references: Reference[] = [...site.references]
		.sort(([a], [b]) => compare(a, b))
		.map(([alias, key]) => {
			const row = byKey.get(key);
			if (
				!row ||
				(row.kind !== 'entity' &&
					row.kind !== 'surface' &&
					row.kind !== 'socket' &&
					row.kind !== 'joint' &&
					row.kind !== 'camera')
			)
				throw Error('Unapproved recipe reference ' + alias);
			return { handle: localId(alias), type: row.kind, label: row.label };
		});
	const { args, provenance } = admittedArguments(
		descriptor.inputs,
		call.args,
		references,
		site.references
	);
	const vector = (items: readonly number[]) => {
		if (items.length !== 3 || !items.every(Number.isFinite))
			throw Error('Invalid recipe attachment');
		return [items[0]!, items[1]!, items[2]!] as const;
	};
	const origin = {
		...originFor(id, seed, route, provenance),
		...(call.children?.length ? { children: call.children } : {}),
		...(call.seed === undefined ? {} : { seed: call.seed }),
		placement: {
			attachment: {
				position: vector(site.attachment.position),
				rotation: vector(site.attachment.rotation)
			},
			detail: call.detail
		}
	} satisfies ApprovedOrigin;
	return {
		origin,
		estimate: descriptor.estimate,
		input: {
			seed: origin.seed,
			args,
			attachment: site.attachment,
			sockets: site.sockets,
			references,
			detail: call.detail
		}
	};
}

function recipeRows(output: Recipe['output'], origin: ApprovedOrigin) {
	if (output.kind !== 'fragment') throw Error('Expected a recipe fragment');
	const rootId = localId(output.root);
	const root = output.rows.find(({ id }) => id === rootId);
	if (!root || root.kind !== 'entity' || root.parent !== undefined)
		throw Error('Expected a recipe root entity');
	const args = new Map<string, ApprovedOrigin['arguments'][number]['input']>(
		origin.arguments.map(({ key, input }) => [key, input])
	);
	for (const row of output.rows) {
		if (row.kind === 'entity' && row !== root && row.parent === undefined)
			throw Error('Recipe entity is outside its root ' + row.id);
		if (row.kind === 'control' && row.binding.mode === 'rebuild') {
			const input = args.get(row.binding.argument);
			if (input?.kind !== row.input.kind)
				throw Error('Unbound recipe control ' + row.binding.argument);
			if (input.kind !== 'reference') {
				const fields = new Map(Object.entries(row.input));
				if (
					Object.entries(input).some(
						([field, value]) => JSON.stringify(fields.get(field)) !== JSON.stringify(value)
					)
				)
					throw Error('Recipe control differs from its argument ' + row.binding.argument);
			}
		}
	}
	return [...output.rows, ...output.tracks];
}

function beginComposition<T extends { invocation: string }>(
	base: Plan,
	capture: Capture,
	limits: Readonly<Cost>,
	calls: readonly T[],
	checkpoint?: Checkpoint
) {
	const origins = [...(capture.approvedOrigins ?? [])];
	if (
		calls.length + origins.length + (capture.snapshot?.origins.length ?? 0) >
		originLimits.origins
	)
		throw Error('Too many recipe origins');
	const byKey = new Map(capture.snapshot?.rows.map((row) => [row.key, row]));
	const seen = new Set<string>([
		...base.placements.map(({ invocation }) => invocation),
		...origins.map(({ invocation }) => invocation),
		...(capture.snapshot?.origins.map(({ invocation }) => invocation) ?? []),
		...(capture.staticInsertion?.invocations ?? [])
	]);
	for (const row of byKey.values()) seen.add(row.key.split('/')[0]!);
	for (const key of capture.staticInsertion?.links?.keys() ?? []) seen.add(key.split('/')[0]!);
	const ordered = [...calls].sort((a, b) => compare(a.invocation, b.invocation));
	for (const call of ordered) {
		const id = invocation(call.invocation);
		if (seen.has(id)) throw Error('Duplicate provider invocation ' + id);
		seen.add(id);
	}
	async function measure(value: unknown, targets = capture.approvedMotionTargets) {
		const budget = new Budget(limits);
		const plan = readPlan(value, budget);
		if (checkpoint) await checkpoint();
		const graph = validate(
			plan,
			targets ? { ...capture, approvedMotionTargets: targets } : capture,
			budget
		);
		prepareOrigins(origins, graph, capture.snapshot, budget);
		return { plan, graph, cost: budget.cost };
	}
	return { origins, ordered, byKey, measure };
}

function remainingFor(estimate: Estimate, limits: Readonly<Cost>, cost: Readonly<Cost>) {
	const remaining = allowances(limits, cost);
	for (const key of Object.keys(estimate) as (keyof Estimate)[]) {
		if (estimate[key] > remaining[key]) throw Error('Insufficient provider allowance for ' + key);
	}
	return remaining;
}

function checkAllowance(remaining: Remaining, before: Readonly<Cost>, after: Readonly<Cost>) {
	for (const key of Object.keys(remaining) as (keyof Remaining)[]) {
		const used = key === 'depth' ? after.depth : after[key] - before[key];
		if (used > remaining[key]) throw Error('Exceeded provider allowance for ' + key);
	}
}

function append(plan: Plan, invocation: Invocation, rows: readonly unknown[]) {
	return {
		...plan,
		placements: [...plan.placements, { invocation, fragment: { kind: 'fragment', rows } }]
	};
}

export async function composeRecipes(
	base: Plan,
	capture: Capture,
	limits: Readonly<Cost>,
	calls: readonly RecipeInvocation[],
	session: RecipeSession
): Promise<{ plan: Plan; origins: readonly ApprovedOrigin[]; cost: Readonly<Cost> }> {
	const factor = 1 / providerScale(session.metresPerUnit);
	const { origins, ordered, byKey, measure } = beginComposition(
		base,
		capture,
		limits,
		calls,
		session.checkpoint
	);
	const bound = ordered.map((call) => ({
		handle: call.recipe,
		...bindRecipe(call, base.seed, session, byKey)
	}));
	let current = await measure(base);
	for (const { handle, origin, estimate, input } of bound) {
		const remaining = remainingFor(estimate, limits, current.cost);
		const output = await session.invoke(handle, { ...input, remaining });
		const rows = recipeRows(output, origin).map((row) => scaleRecipeRow(row, factor));
		const fingerprint = session.fingerprint?.(
			JSON.stringify({ format: 1, root: output.root, rows }, (_, value: unknown) =>
				value !== null && typeof value === 'object' && !Array.isArray(value)
					? Object.fromEntries(Object.entries(value).sort(([a], [b]) => compare(a, b)))
					: value
			)
		);
		origins.push(fingerprint ? { ...origin, generatedFingerprint: fingerprint } : origin);
		if (session.checkpoint) await session.checkpoint();
		const next = await measure(append(current.plan, origin.invocation, rows));
		checkAllowance(remaining, current.cost, next.cost);
		current = next;
	}
	return { plan: current.plan, cost: current.cost, origins };
}

function contains(outer: Interval, inner: Interval) {
	return inner.startS >= outer.startS && inner.startS < inner.endS && inner.endS <= outer.endS;
}

function onFrame(timeS: number, fps: number) {
	const frame = timeS * fps;
	return Math.abs(frame - Math.round(frame)) < 1e-6;
}

export async function composeMotion(
	base: Plan,
	capture: Capture,
	limits: Readonly<Cost>,
	calls: readonly MotionInvocation[],
	session: MotionSession
): Promise<{
	plan: Plan;
	origins: readonly ApprovedOrigin[];
	cost: Readonly<Cost>;
	targets: ReadonlyMap<LogicalKey, LogicalKey>;
}> {
	const metresPerUnit = providerScale(session.metresPerUnit);
	const { origins, ordered, byKey, measure } = beginComposition(
		base,
		capture,
		limits,
		calls,
		session.checkpoint
	);
	const targets = new Map(capture.approvedMotionTargets);
	let current = await measure(base, targets);
	const initial = current.graph;
	const bound = ordered.map((call) => {
		const id = invocation(call.invocation);
		const route = session.approved.get(localId(call.motion));
		if (!route || route.contract !== providerKeys.motion)
			throw Error('Unapproved motion ' + call.motion);
		const site = session.sites.get(id);
		if (!site) throw Error('Unapproved motion placement ' + id);
		if (route.descriptor.requires.some((capability) => !site.capabilities.has(capability)))
			throw Error('Missing context for ' + call.motion);
		const { interval, phase } = call;
		if (
			!contains(site.interval, interval) ||
			!contains({ startS: 0, endS: base.durationS }, interval)
		)
			throw Error('Motion interval is outside the approved scene range');
		if (!(phase >= 0 && phase <= 1)) throw Error('Invalid motion phase');
		if (!Number.isInteger(base.fps) || base.fps < 1 || base.fps > 240)
			throw Error('Invalid motion frame rate');
		if (!onFrame(interval.startS, base.fps) || !onFrame(interval.endS, base.fps))
			throw Error('Motion interval must start and end on frames');
		if (!site.targets.size || site.targets.size > providerLimits.targets)
			throw Error('Invalid motion target count');
		const references: Reference[] = [];
		const keys = new Map<string, LogicalKey>();
		const offered: MotionTarget[] = [];
		for (const [alias, target] of [...site.targets].sort(([a], [b]) => compare(a, b))) {
			const handle = localId(alias);
			const entity = initial.get(target.key) ?? byKey.get(target.key);
			if (entity?.kind !== 'entity') throw Error('Unapproved motion target ' + handle);
			if (
				new Set(target.properties).size !== target.properties.length ||
				!target.properties.length ||
				target.sockets.length > providerLimits.sockets
			)
				throw Error('Invalid target properties or sockets for ' + handle);
			keys.set(handle, target.key);
			references.push({ handle, type: 'entity', label: entity.label });
			offered.push({
				handle,
				position: entity.position.map((lane) => lane * metresPerUnit),
				rotation: [...entity.rotation],
				pivot: entity.pivot.map((lane) => lane * metresPerUnit),
				scale: entity.scale,
				sockets: target.sockets,
				properties: [...target.properties],
				...(target.joint ? { joint: target.joint } : {})
			});
		}
		if (new Set(keys.values()).size !== keys.size) throw Error('Duplicate motion target');
		const { args, provenance } = admittedArguments(
			route.descriptor.inputs,
			call.args,
			references,
			keys
		);
		const origin = {
			...originFor(id, base.seed, route, provenance),
			...(call.children?.length ? { children: call.children } : {})
		};
		return { call, site, origin, estimate: route.descriptor.estimate, offered, args };
	});
	for (const { call, site, origin, estimate, offered, args } of bound) {
		const remaining = remainingFor(estimate, limits, current.cost);
		const { tracks } = await session.invoke(call.motion, {
			seed: origin.seed,
			args,
			interval: call.interval,
			phase: call.phase,
			fps: base.fps,
			remaining,
			targets: offered
		});
		if (!tracks.length) continue;
		for (const track of tracks) {
			const target = site.targets.get(track.target.entity);
			if (!target || !target.properties.includes(track.property))
				throw Error('Motion wrote outside its approved target properties');
			if (!contains(call.interval, track.interval))
				throw Error('Motion wrote outside its approved interval');
			if (
				!onFrame(track.interval.endS, base.fps) ||
				track.keys.some(({ timeS }) => !onFrame(timeS, base.fps))
			)
				throw Error('Motion keys must be on frames');
			const key = logicalKey(origin.invocation, localId(track.id));
			if (targets.has(key)) throw Error('Duplicate motion track ' + key);
			targets.set(key, target.key);
		}
		origins.push(origin);
		const next = await measure(
			append(
				current.plan,
				origin.invocation,
				tracks.map((track) => scaleTrack(track, 1 / metresPerUnit))
			),
			targets
		);
		checkAllowance(remaining, current.cost, next.cost);
		current = next;
	}
	return { plan: current.plan, origins, cost: current.cost, targets };
}
