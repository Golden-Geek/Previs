import type { CatalogEntry, FeatureContracts, ServiceContracts } from '@golden/sdk';
import type { Proposal } from '../changes.ts';
import { compileReviewed, type Checkpoint } from '../compile.ts';
import { composeRecipes, type ApprovedRecipe, type RecipeSite } from '../compose-providers.ts';
import { bytes } from '../cost.ts';
import { localId, type Handle } from '../identity.ts';
import { providerKeys } from '../provider-limits.ts';
import type { ChildBinding, Input, Plan } from '../types.ts';
import { detachGenerators, selectedOrigins } from './assembly-origins.ts';
import type { SceneCapture } from './capture.ts';
import {
	readInput,
	readOrigins,
	type CapturedOrigin,
	type OriginMembership
} from './read-origins.ts';
import { readScene } from './read-scene.ts';
import { rebuildDiff } from './rebuild-diff.ts';
import { captureForProviders, compositionCapture, compositionLimits } from './reviewed-capture.ts';
import {
	childChoiceFields,
	resolveChildChoices,
	type ChildPicker
} from './reviewed-child-choices.ts';

type Service = ServiceContracts['studio.previs.rebuild@1'];
type RecipeKey = typeof providerKeys.recipe;
type Contract = FeatureContracts[RecipeKey];
type Args = Contract['input']['args'];
type Route = CatalogEntry<RecipeKey>;
type Req = Service['preflight']['output']['request'];
type Preflight = Service['preflight']['input'];
type Output = Service['rebuild']['output'];
type Data = ReturnType<typeof captureForProviders>;

interface Features extends ChildPicker {
	catalog(contract: RecipeKey): readonly Route[];
	invokeApproved(
		contract: RecipeKey,
		alias: string,
		input: Contract['input']
	): Promise<Contract['output']>;
}

const modes = ['keep-local', 'accept-generated', 'detach'] as const;
const contextFields = [
	{
		key: 'merge-policy',
		label: 'Local edits',
		kind: 'enum' as const,
		required: true,
		choices: [...modes],
		default: 'keep-local'
	},
	{
		key: 'remove-retired',
		label: 'Confirm removal of retired parts and their edits',
		kind: 'bool' as const,
		required: false,
		default: false
	}
];

function display(value: string, limit: number) {
	let result = '';
	for (const char of value) {
		if (bytes(result) + bytes(char) > limit) break;
		result += char;
	}
	return result;
}

function selectedRecipe(snapshot: SceneCapture, scene = readScene(snapshot)) {
	const selected = selectedOrigins(scene, snapshot.selected ?? []);
	const recipes = selected.origins.filter(
		({ handle }) => scene.reader.value(handle, 'str', 'contract') === providerKeys.recipe
	);
	const explicit = recipes.filter(({ handle }) => selected.selectedOwners.has(handle));
	const options = explicit.length
		? explicit
		: recipes.filter(({ parent }) => !parent || !recipes.some(({ handle }) => handle === parent));
	if (options.length !== 1) return undefined;
	const membership = options[0]!;
	return {
		membership,
		origin: readOrigins(scene.reader, membership.handle)[0]!
	};
}

function refsFor(data: Data, origin: CapturedOrigin) {
	const handles = new Set(data.selected);
	for (const { input } of origin.arguments)
		if (input.kind === 'reference') handles.add(input.value);
	const owned = new Set([...origin.members.values()].flat());
	return data.rows.filter((row) => handles.has(row.handle) && !owned.has(row.handle));
}

export function controlInputs(scene: ReturnType<typeof readScene>, origin: CapturedOrigin) {
	const { reader, records } = scene;
	const values = new Map(origin.arguments.map(({ key, input }) => [key, input]));
	const controls = new Set(records.get('control'));
	for (const row of origin.members.values()) {
		for (const control of row) {
			if (controls.has(control) && reader.value(control, 'enum', 'mode') === 'rebuild') {
				const argument = localId(reader.value(control, 'str', 'argument'));
				if (values.has(argument)) values.set(argument, readInput(reader, control));
			}
		}
	}
	return values;
}

const optionKey = (route: Route) => `${route.implementation}|${route.revision}`;

export function rebuildMenu(
	value: unknown,
	features: Features,
	fingerprint?: (text: string) => string
): Service['rebuild-menu']['output'] {
	const snapshot = value as SceneCapture;
	const scene = readScene(snapshot);
	const selected = selectedRecipe(snapshot, scene);
	let label = 'Select one generated recipe assembly';
	const options: Service['rebuild-menu']['output']['groups'][number]['options'] = [];
	if (selected) {
		const { origin } = selected;
		const current = controlInputs(scene, origin);
		const refs = refsFor(captureForProviders(snapshot), origin);
		const routes = features
			.catalog(providerKeys.recipe)
			.filter(({ implementation }) => implementation === origin.provider.implementation);
		label = routes.length
			? 'Recipe'
			: display(`Missing provider ${origin.provider.implementation}`, 128);
		for (const route of routes) {
			options.push({
				key: optionKey(route),
				label: route.descriptor.label,
				source: route.implementation,
				detail: display(
					route.revision === origin.provider.revision
						? route.descriptor.summary
						: `${route.descriptor.summary} · Review provider ${route.version}`,
					512
				),
				inputs: [
					...route.descriptor.inputs.map((spec) => {
						const saved = current.get(localId(spec.key));
						if (spec.kind === 'reference') {
							const { target, ...rest } = spec;
							return {
								...rest,
								choices: refs
									.filter(({ kind }) => kind === target)
									.map(({ handle, label }) => ({ key: handle, label: display(label, 128) }))
							};
						}
						if (
							(spec.kind === 'number' || spec.kind === 'integer') &&
							(saved?.kind === 'number' || saved?.kind === 'integer')
						) {
							return saved.unit === spec.unit && saved.value >= spec.min && saved.value <= spec.max
								? { ...spec, default: saved.value }
								: spec;
						}
						if (spec.kind === 'vector') {
							const { min, max, default: fallback, ...rest } = spec;
							const value =
								saved?.kind === 'vector' &&
								saved.unit === spec.unit &&
								saved.value.every((lane, i) => lane >= min[i]! && lane <= max[i]!)
									? saved.value
									: fallback;
							return {
								...rest,
								min: [...min],
								max: [...max],
								...(value ? { default: [...value] } : {})
							};
						}
						if (spec.kind === 'enum') {
							const value =
								saved?.kind === 'enum' && spec.choices.includes(saved.value)
									? saved.value
									: spec.default;
							return {
								...spec,
								choices: [...spec.choices],
								...(value === undefined ? {} : { default: value })
							};
						}
						if (spec.kind === 'color') {
							const { default: fallback, ...rest } = spec;
							const value = saved?.kind === 'color' ? saved.value : fallback;
							return { ...rest, ...(value ? { default: [...value] } : {}) };
						}
						if (spec.kind === 'bool' && saved?.kind === 'bool')
							return { ...spec, default: saved.value };
						return spec;
					}),
					...childChoiceFields(route, features, fingerprint, origin.children)
				]
			});
		}
	}
	return { groups: [{ key: 'recipe', label, limit: 1, inputs: contextFields, options }] };
}

export function rebuildPreflight(
	value: unknown,
	features: Features,
	fingerprint?: (text: string) => string
): Service['preflight']['output'] {
	const request = value as Preflight;
	const selected = selectedRecipe(request.snapshot as unknown as SceneCapture);
	if (!selected)
		return { request: { ...request, issue: 'Select one generated recipe assembly.' }, routes: [] };
	const entry = request.input.entries[0]!;
	const route = features
		.catalog(providerKeys.recipe)
		.find(
			(candidate) =>
				candidate.implementation === selected.origin.provider.implementation &&
				optionKey(candidate) === entry.option
		);
	if (!route)
		return {
			request: {
				...request,
				issue: 'The recipe provider changed or is unavailable. Open the rebuild picker again.'
			},
			routes: []
		};
	const mode = entry.context.find(({ key }) => key === 'merge-policy');
	const reviewed = {
		...request,
		origin: selected.origin.handle,
		route: route as NonNullable<Req['route']>
	};
	if (mode?.kind === 'enum' && mode.value === 'detach') return { request: reviewed, routes: [] };
	const saved = selected.origin.children ?? [];
	try {
		const next = resolveChildChoices(route, entry.args, features, fingerprint, saved);
		const approval = {
			contract: route.contract,
			implementation: route.implementation,
			revision: route.revision
		};
		const routes: Service['preflight']['output']['routes'] = [
			{
				...approval,
				handle: 'recipe',
				...(next.children.length ? { children: next.children } : {})
			}
		];
		let baselineRoute: Req['baselineRoute'];
		if (
			saved.length === next.bindings.length &&
			saved.every(({ input, choice }) =>
				next.bindings.some((binding) => binding.input === input && binding.choice === choice)
			)
		) {
			baselineRoute = 'recipe';
		} else {
			try {
				const baseline = resolveChildChoices(route, [], features, fingerprint, saved);
				routes.push({
					...approval,
					handle: 'baseline',
					...(baseline.children.length ? { children: baseline.children } : {})
				});
				baselineRoute = 'baseline';
			} catch {
				// An explicit replacement may proceed with conservative local edits
				// even when the previous provider can no longer be replayed.
			}
		}
		return {
			request: {
				...reviewed,
				input: { entries: [{ ...entry, args: next.args }] },
				...(next.bindings.length ? { children: next.bindings } : {}),
				...(baselineRoute ? { baselineRoute } : {})
			},
			routes
		};
	} catch (error) {
		return {
			request: {
				...request,
				issue: display(error instanceof Error ? error.message : 'Invalid child provider.', 512)
			},
			routes: []
		};
	}
}

export function wireArg(key: string, input: Input<Handle>): Args[number] {
	switch (input.kind) {
		case 'number':
		case 'integer':
			return { key, kind: input.kind, unit: input.unit, value: input.value };
		case 'vector':
			return { key, kind: input.kind, unit: input.unit, value: [...input.value] };
		case 'color':
			return { key, kind: input.kind, value: [...input.value] };
		case 'reference':
		case 'enum':
			return { key, kind: input.kind, value: input.value };
		case 'bool':
			return { key, kind: input.kind, value: input.value };
	}
}

function blocked(reason: string): Output {
	return {
		changes: [],
		review: {
			diagnostics: [
				{
					code: 'rebuild-recipe',
					severity: 'error',
					expected: 'A valid recipe rebuild',
					actual: display(reason, 512)
				}
			]
		}
	};
}

export async function rebuildRecipe(
	value: unknown,
	features: Features,
	fingerprint?: (text: string) => string,
	checkpoint?: Checkpoint
): Promise<Output> {
	const request = value as Req;
	if (request.issue || !request.route)
		return blocked(request.issue ?? 'The recipe provider is unavailable.');
	try {
		const snapshot = request.snapshot as unknown as SceneCapture;
		const scene = readScene(snapshot);
		const selected = selectedRecipe(snapshot, scene);
		if (!selected || selected.origin.handle !== request.origin)
			return blocked('The selected recipe changed.');
		const { origin } = selected;
		const entry = request.input.entries[0]!;
		const mode = entry.context.find(({ key }) => key === 'merge-policy');
		if (mode?.kind === 'enum' && mode.value === 'detach')
			return detachGenerators(scene, [origin.handle]) as unknown as Output;
		const remove = entry.context.find(({ key }) => key === 'remove-retired');
		return (await rebuildCapturedRecipe(
			snapshot,
			scene,
			selected,
			{
				route: request.route as Route,
				args: entry.args,
				alias: 'recipe',
				...(request.children ? { children: request.children } : {}),
				...(request.baselineRoute ? { baselineRoute: request.baselineRoute } : {}),
				acceptGenerated: mode?.kind === 'enum' && mode.value === 'accept-generated',
				removeRetired: remove?.kind === 'bool' && remove.value
			},
			features,
			fingerprint,
			checkpoint
		)) as unknown as Output;
	} catch (error) {
		return blocked(error instanceof Error ? error.message : 'The recipe rebuild failed.');
	}
}

export async function rebuildCapturedRecipe(
	snapshot: SceneCapture,
	scene: ReturnType<typeof readScene>,
	{ origin, membership }: { origin: CapturedOrigin; membership: OriginMembership },
	request: {
		route: ApprovedRecipe;
		args: Args;
		alias: string;
		children?: readonly ChildBinding[];
		baselineRoute?: string;
		acceptGenerated: boolean;
		removeRetired: boolean;
		occupied?: readonly Handle[];
	},
	features: Pick<Features, 'invokeApproved'>,
	fingerprint?: (text: string) => string,
	checkpoint?: Checkpoint
): Promise<Proposal> {
	const data = captureForProviders(snapshot);
	const owned = new Set([...origin.members.values()].flat());
	const members = data.rows.filter(({ handle }) => owned.has(handle));
	const root = members.find(
		(row) => row.kind === 'entity' && (!row.parent || !owned.has(row.parent))
	);
	const placement =
		origin.placement ??
		(root?.kind === 'entity'
			? {
					detail: 'standard' as const,
					attachment: {
						position: root.position.map((lane) => lane * data.metresPerUnit),
						rotation: [...root.rotation]
					}
				}
			: undefined);
	if (!placement) throw Error('The recipe placement is missing.');
	const refs = refsFor(data, origin);
	const site: RecipeSite = {
		attachment: {
			position: [...placement.attachment.position],
			rotation: [...placement.attachment.rotation]
		},
		sockets: refs.flatMap((row) =>
			row.kind === 'socket'
				? [
						{
							key: localId(row.handle),
							position: row.position.map((lane) => lane * data.metresPerUnit),
							rotation: [...row.rotation]
						}
					]
				: []
		),
		references: new Map(refs.map((row) => [row.handle, row.key])),
		capabilities: new Set(['local-frame', ...refs.map(({ kind }) => kind)])
	};
	const remaining = {
		...data,
		occupied: [...data.occupied, ...(request.occupied ?? [])],
		rows: data.rows.filter(({ handle }) => !owned.has(handle)),
		origins: data.origins.filter(({ invocation }) => invocation !== origin.invocation)
	};
	const capture = compositionCapture(remaining);
	const limits = compositionLimits(remaining, false);
	const base: Plan = {
		scope: 'add',
		seed: data.seed,
		durationS: data.durationS,
		fps: data.fps,
		placements: []
	};
	const { route } = request;
	const keys = new Set(route.descriptor.inputs.map(({ key }) => key));
	const saved = origin.arguments
		.filter(({ key }) => keys.has(key))
		.map(({ key, input }) => wireArg(key, input));
	const next = new Map([...saved, ...request.args].map((argument) => [argument.key, argument]));
	const build = async (
		args: Args,
		revision: number,
		alias: string,
		children?: readonly ChildBinding[]
	) => {
		const result = await composeRecipes(
			base,
			capture,
			limits,
			[
				{
					invocation: origin.invocation,
					recipe: alias,
					args,
					detail: placement.detail,
					seed: origin.seed,
					...(children ? { children } : {})
				}
			],
			{
				approved: new Map([[alias, route]]),
				sites: new Map([[origin.invocation, site]]),
				metresPerUnit: data.metresPerUnit,
				...(fingerprint ? { fingerprint } : {}),
				...(checkpoint ? { checkpoint } : {}),
				invoke: (alias, input) => features.invokeApproved(providerKeys.recipe, alias, input)
			}
		);
		const { proposal } = await compileReviewed(
			result.plan,
			{
				...capture,
				approvedOrigins: result.origins.map((receipt) => ({
					...receipt,
					buildRevision: revision
				}))
			},
			limits,
			checkpoint
		);
		return { proposal, fingerprint: result.origins[0]?.generatedFingerprint };
	};
	const draft = await build(
		[...next.values()],
		origin.buildRevision + 1,
		request.alias,
		request.children
	);
	let previous: Awaited<ReturnType<typeof build>> | undefined;
	const baselineRoute = request.baselineRoute;
	if (baselineRoute && origin.generatedFingerprint && fingerprint) {
		// A current route can reproduce data from an earlier registry. Only
		// admit the replay as a baseline if it matches the stored fingerprint.
		const replay = await build(saved, origin.buildRevision, baselineRoute, origin.children).catch(
			() => undefined
		);
		if (replay?.fingerprint === origin.generatedFingerprint) previous = replay;
	} else if (
		baselineRoute &&
		!origin.generatedFingerprint &&
		route.revision === origin.provider.revision
	) {
		previous = await build(saved, origin.buildRevision, baselineRoute, origin.children);
	}
	if (checkpoint) await checkpoint();
	const proposal = rebuildDiff(
		scene.reader,
		snapshot,
		origin,
		membership,
		draft.proposal,
		previous?.proposal,
		{
			acceptGenerated: request.acceptGenerated,
			removeRetired: request.removeRetired,
			occupied: request.occupied ?? []
		},
		limits
	);
	if (origin.generatedFingerprint && !previous) {
		return {
			...proposal,
			review: {
				...proposal.review,
				diagnostics: [
					...(proposal.review?.diagnostics ?? []),
					{
						code: localId('unverified-baseline'),
						severity: 'warning',
						expected: 'A reproducible generated baseline',
						actual: 'The current provider did not reproduce the previous generated output.',
						remedy: 'Keep local preserves existing fields. Choose Accept generated to replace them.'
					}
				]
			}
		};
	}
	return proposal;
}
