import type { CatalogEntry, FeatureContracts, ServiceContracts } from '@golden/sdk';
import { resolveArguments } from '../../sdk/arguments.ts';
import { compileReviewed, type Checkpoint } from '../compile.ts';
import {
	composeMotion,
	composeRecipes,
	type MotionInvocation,
	type MotionSite,
	type RecipeInvocation,
	type RecipeSite
} from '../compose-providers.ts';
import { bytes } from '../cost.ts';
import {
	handle,
	invocation,
	localId,
	logicalKey,
	type Handle,
	type LogicalKey
} from '../identity.ts';
import { collectAdvisories } from '../provider-checks.ts';
import { providerKeys } from '../provider-limits.ts';
import type { CapturedMember, ChildBinding, Interval, Plan } from '../types.ts';
import type { SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';
import { captureForProviders, compositionCapture, compositionLimits } from './reviewed-capture.ts';
import { jointMotionTargets } from './reviewed-motion-targets.ts';
import {
	childChoiceFields,
	resolveChildChoices,
	type ChildPicker
} from './reviewed-child-choices.ts';

const author = 'studio.previs.author@1';
type Service = ServiceContracts[typeof author];
type Key = (typeof providerKeys)[keyof typeof providerKeys];
type Spec = CatalogEntry<typeof providerKeys.recipe>['descriptor']['inputs'][number];
type Arg = FeatureContracts[typeof providerKeys.recipe]['input']['args'][number];
type Scope = ReturnType<typeof captureForProviders>;

interface Features extends ChildPicker {
	catalog<K extends Key>(contract: K): readonly CatalogEntry<K>[];
	invokeApproved<K extends Key>(
		contract: K,
		alias: string,
		input: FeatureContracts[K]['input']
	): Promise<FeatureContracts[K]['output']>;
}

const groups = [
	{ key: 'recipes', contract: providerKeys.recipe, label: 'Recipes', limit: 6 },
	{ key: 'motion', contract: providerKeys.motion, label: 'Motion', limit: 6 },
	{ key: 'checks', contract: providerKeys.check, label: 'Checks', limit: 4 }
] as const;
type Group = (typeof groups)[number]['key'];
type Entry = {
	group: Group;
	id: string;
	option: string;
	target?: string;
	args: Arg[];
	context: Arg[];
};
type Selection = { entries: Entry[] };
type BoundEntry = Omit<Entry, 'option'> & {
	call: string;
	route: CatalogEntry<Key>;
	children?: readonly ChildBinding[];
};
type Frozen = Omit<Scope, 'atS'> & { entries: BoundEntry[]; issue?: string };
const properties = ['position', 'pivot', 'rotation', 'scale'] as const;
const referenceKinds = ['entity', 'surface', 'socket', 'joint', 'camera'] as const;
type ReferenceKind = (typeof referenceKinds)[number];
type ProviderTarget = { handle: Handle; key: LogicalKey; label: string; type: ReferenceKind };
const originPrefix = (index: number) => `provider-${index}-`;

function display(value: string, limit: number) {
	let result = '';
	for (const char of value) {
		if (bytes(result) + bytes(char) > limit) break;
		result += char;
	}
	return result;
}

function selectedReferences(data: Scope | Frozen): ProviderTarget[] {
	const selected = new Set(data.selected);
	return data.rows.flatMap((row) => {
		const type = referenceKinds.find((kind) => kind === row.kind);
		return type && selected.has(row.handle)
			? [{ handle: row.handle, key: row.key, label: display(row.label, 128), type }]
			: [];
	});
}

function numberField(
	key: string,
	label: string,
	unit: 's' | 'scalar',
	min: number,
	max: number,
	value: number
) {
	return { key, label, kind: 'number' as const, required: false, unit, min, max, default: value };
}

function groupInputs(group: Group, data: Scope): readonly Spec[] {
	if (group === 'recipes')
		return [
			{
				key: 'placement',
				label: 'Position',
				required: false,
				kind: 'vector',
				unit: 'm',
				min: [-1e6, -1e6, -1e6],
				max: [1e6, 1e6, 1e6],
				default: [0, 0, 0]
			},
			{
				key: 'angles',
				label: 'Rotation',
				required: false,
				kind: 'vector',
				unit: 'deg',
				min: [-360, -360, -360],
				max: [360, 360, 360],
				default: [0, 0, 0]
			}
		];
	if (group === 'motion') {
		const start = Math.min(data.atS, Math.max(0, data.durationS - 1 / data.fps));
		return [
			numberField('from', 'Start', 's', 0, data.durationS, start),
			numberField('to', 'End', 's', 0, data.durationS, Math.min(data.durationS, start + 1)),
			numberField('phase', 'Phase', 'scalar', 0, 1, 0)
		];
	}
	return [];
}

function routeOption(route: CatalogEntry<Key>) {
	return `${route.implementation}|${route.revision}`;
}

function capabilities(group: Group, refs: readonly ProviderTarget[]) {
	return new Set<string>(
		group === 'motion'
			? [...properties, 'joint']
			: group === 'checks'
				? ['sampled-bounds']
				: ['local-frame', ...refs.map(({ type }) => type)]
	);
}

export function providerMenu(
	snapshot: unknown,
	features: Features,
	fingerprint?: (text: string) => string
): Service['provider-menu']['output'] {
	const data = captureForProviders(snapshot as SceneCapture);
	const refs = selectedReferences(data);
	const choicesFor = (type: ReferenceKind, group: Group) =>
		group === 'motion' && type === 'entity'
			? [{ key: 'target', label: 'Motion target' }]
			: refs
					.filter((ref) => ref.type === type)
					.map((ref) => ({ key: ref.handle, label: ref.label }));
	return {
		groups: groups.map((group) => {
			const supported = capabilities(group.key, refs);
			const options = features
				.catalog(group.contract)
				.filter(
					({ descriptor }) =>
						descriptor.requires.every((item) => supported.has(item)) &&
						descriptor.inputs.every(
							(input) =>
								input.kind !== 'reference' ||
								!input.required ||
								choicesFor(input.target, group.key).length
						)
				)
				.slice(0, 64)
				.map((entry) => {
					const { label, summary, estimate, inputs } = entry.descriptor;
					const cost =
						group.key === 'recipes'
							? ` · ${estimate.transforms} transforms, ${estimate.drawables} drawables`
							: group.key === 'motion'
								? ` · ${estimate.tracks} track segments`
								: '';
					return {
						key: routeOption(entry),
						label,
						source: entry.implementation,
						detail: `${summary}${cost}`,
						inputs: [
							...inputs.map((input) => {
								if (input.kind === 'reference') {
									const { target, ...field } = input;
									return { ...field, choices: choicesFor(target, group.key) };
								}
								return input;
							}),
							...childChoiceFields(entry, features, fingerprint)
						]
					};
				});
			return {
				key: group.key,
				label: group.label,
				limit: group.limit,
				inputs: groupInputs(group.key, data),
				options,
				...(group.key === 'motion'
					? { targetGroup: 'recipes', targets: choicesFor('entity', 'recipes') }
					: {})
			};
		})
	} as unknown as Service['provider-menu']['output'];
}

export function providerPreflight(
	value: unknown,
	features: Features,
	fingerprint?: (text: string) => string
): Service['preflight']['output'] {
	const { snapshot, input } = value as { snapshot: SceneCapture; input: Selection };
	const data = captureForProviders(snapshot);
	const { atS: _, ...project } = data;
	const refs = selectedReferences(data);
	const existing = new Set([
		...data.origins.map(({ invocation }) => invocation),
		...data.rows.map(({ key }) => key.split('/')[0]!)
	]);
	let index = 1;
	while (input.entries.some(({ id }) => existing.has(originPrefix(index) + id))) index++;
	const entries: BoundEntry[] = [];
	const routes: Service['preflight']['output']['routes'] = [];
	let issue: string | undefined;
	const seen = new Set<string>();
	for (const entry of input.entries) {
		const group = groups.find(({ key }) => key === entry.group)!;
		if (!/^[a-z][a-z0-9_-]*$/.test(entry.id)) {
			issue = 'A provider selection has an invalid identity.';
			break;
		}
		const id = localId(entry.id);
		if (seen.has(id)) {
			issue = 'Each provider selection needs a distinct identity.';
			break;
		}
		seen.add(id);
		if (input.entries.filter((item) => item.group === group.key).length > group.limit) {
			issue = `Too many ${group.label.toLowerCase()} selected for one draft.`;
			break;
		}
		const route = features
			.catalog(group.contract)
			.find((candidate) => routeOption(candidate) === entry.option);
		if (!route) {
			const [implementation, revision, extra] = entry.option.split('|');
			if (
				!extra &&
				implementation &&
				/^[a-f0-9]{64}$/.test(revision ?? '') &&
				/^[a-z0-9.-]+:[a-z0-9_-]+$/.test(implementation)
			) {
				// The host compares the selected revision with the live registry and
				// rejects this preflight before running the action.
				routes.push({ handle: id, contract: group.contract, implementation, revision: revision! });
			}
			issue = 'The selected provider changed. Open the picker again.';
			break;
		}
		const supported = capabilities(entry.group, refs);
		if (!route.descriptor.requires.every((key) => supported.has(key))) {
			issue = `${route.descriptor.label} needs more scene context.`;
			break;
		}
		let context;
		let selectedChildren;
		try {
			context = resolveArguments(groupInputs(entry.group, data), entry.context);
			selectedChildren = resolveChildChoices(route, entry.args, features, fingerprint);
		} catch (error) {
			issue = display(error instanceof Error ? error.message : 'Invalid authoring inputs.', 512);
			break;
		}
		const effective: Arg[] = [...context.values()].map((item) =>
			item.kind === 'vector' || item.kind === 'color'
				? { ...item, value: [...item.value] }
				: { ...item }
		);
		routes.push({
			handle: id,
			contract: route.contract,
			implementation: route.implementation,
			revision: route.revision,
			...(selectedChildren.children.length ? { children: selectedChildren.children } : {})
		});
		entries.push({
			group: entry.group,
			id,
			call: invocation(originPrefix(index) + id),
			route,
			args: selectedChildren.args,
			...(selectedChildren.bindings.length ? { children: selectedChildren.bindings } : {}),
			context: effective,
			...(entry.target ? { target: entry.target } : {})
		});
	}
	return {
		request: { ...project, entries, ...(issue ? { issue } : {}) },
		routes
	} as unknown as Service['preflight']['output'];
}

function vector(entry: BoundEntry, id: string): number[] {
	const value = entry.context.find((input) => input.key === id);
	if (value?.kind !== 'vector') throw Error('Missing ' + id);
	return value.value;
}

function scalar(entry: BoundEntry, id: string) {
	const value = entry.context.find((input) => input.key === id);
	if (value?.kind !== 'number') throw Error('Missing ' + id);
	return value.value;
}

function blocked(reason: string): Service['compose']['output'] {
	return {
		changes: [],
		review: {
			diagnostics: [
				{
					code: 'provider-draft',
					severity: 'error',
					expected: 'A valid provider draft',
					actual: display(reason, 512)
				}
			]
		}
	};
}

export async function composeProviders(
	value: unknown,
	features: Features,
	fingerprint?: (text: string) => string,
	checkpoint?: Checkpoint
): Promise<Service['compose']['output']> {
	const data = value as Frozen;
	if (data.issue) return blocked(data.issue);
	try {
		const capture = compositionCapture(data);
		const limits = compositionLimits(data, true);
		const base: Plan = {
			scope: 'add',
			seed: data.seed,
			durationS: data.durationS,
			fps: data.fps,
			placements: []
		};
		const recipes = data.entries.filter((entry) => entry.group === 'recipes');
		const motions = data.entries.filter((entry) => entry.group === 'motion');
		if (!recipes.length && !motions.length)
			return blocked('Add a recipe or a motion to review a provider draft.');
		const refs = selectedReferences(data);
		const selected = new Set(refs.map((ref) => ref.handle));
		const selectedSockets = data.rows.flatMap((row) =>
			row.kind === 'socket' && selected.has(row.handle)
				? [
						{
							key: localId(row.handle),
							position: row.position.map((lane) => lane * data.metresPerUnit),
							rotation: [...row.rotation]
						}
					]
				: []
		);
		const recipeSites = new Map<string, RecipeSite>();
		const recipesToCall: RecipeInvocation[] = recipes.map((entry) => {
			recipeSites.set(entry.call, {
				attachment: { position: vector(entry, 'placement'), rotation: vector(entry, 'angles') },
				sockets: selectedSockets,
				references: new Map(refs.map((ref) => [ref.handle, ref.key])),
				capabilities: capabilities('recipes', refs)
			});
			return {
				invocation: entry.call,
				recipe: entry.id,
				args: entry.args,
				detail: 'standard',
				...(entry.children ? { children: entry.children } : {})
			};
		});
		const recipe = await composeRecipes(base, capture, limits, recipesToCall, {
			approved: new Map(
				recipes.map((entry) => [entry.id, entry.route as CatalogEntry<typeof providerKeys.recipe>])
			),
			sites: recipeSites,
			metresPerUnit: data.metresPerUnit,
			...(fingerprint ? { fingerprint } : {}),
			...(checkpoint ? { checkpoint } : {}),
			invoke: (alias, input) => features.invokeApproved(providerKeys.recipe, alias, input)
		});
		const recipeById = new Map(recipes.map((entry) => [entry.id, entry]));
		const motionSites = new Map<string, MotionSite>();
		const motionCalls: MotionInvocation[] = motions.map((entry) => {
			const recipe = entry.target ? recipeById.get(entry.target) : undefined;
			const placement = recipe ? recipePlanPlacement(recipe.call) : undefined;
			const root =
				placement && placement.fragment.rows.find((row) => row.kind === 'entity' && !row.parent);
			const selected = refs.find((ref) => ref.type === 'entity' && ref.handle === entry.target);
			const key = root && placement ? logicalKey(placement.invocation, root.id) : selected?.key;
			if (!key) throw Error(`Choose a target for ${entry.route.descriptor.label}.`);
			const lastFrame = Math.floor(data.durationS * data.fps + 1e-7);
			const position = (time: number) =>
				Math.min(lastFrame, Math.round(time * data.fps)) / data.fps;
			const interval = {
				startS: position(scalar(entry, 'from')),
				endS: position(scalar(entry, 'to'))
			};
			const sockets =
				root && placement
					? placement.fragment.rows.flatMap((row) =>
							row.kind === 'socket' && row.owner === root.id
								? [
										{
											key: row.id,
											position: row.position.map((lane) => lane * data.metresPerUnit),
											rotation: [...row.rotation]
										}
									]
								: []
						)
					: [];
			const targets = entry.route.descriptor.requires.includes('joint')
				? jointMotionTargets(placement, data.rows, selected?.handle)
				: new Map([['target', { key, properties, sockets }]]);
			if (!targets.size)
				throw Error(`Choose an assembly with declared joints for ${entry.route.descriptor.label}.`);
			motionSites.set(entry.call, {
				interval: { startS: 0, endS: data.durationS },
				capabilities: capabilities('motion', refs),
				targets
			});
			return {
				invocation: entry.call,
				motion: entry.id,
				args: entry.args,
				...(entry.children ? { children: entry.children } : {}),
				interval,
				phase: scalar(entry, 'phase')
			};
		});
		function recipePlanPlacement(key: string) {
			return recipe.plan.placements.find((placement) => placement.invocation === key);
		}
		const motion = await composeMotion(
			recipe.plan,
			{ ...capture, approvedOrigins: recipe.origins },
			limits,
			motionCalls,
			{
				approved: new Map(
					motions.map((entry) => [
						entry.id,
						entry.route as CatalogEntry<typeof providerKeys.motion>
					])
				),
				sites: motionSites,
				metresPerUnit: data.metresPerUnit,
				...(checkpoint ? { checkpoint } : {}),
				invoke: (alias, input) => features.invokeApproved(providerKeys.motion, alias, input)
			}
		);
		const { proposal } = await compileReviewed(
			motion.plan,
			{
				...capture,
				approvedOrigins: motion.origins,
				approvedMotionTargets: motion.targets
			},
			limits,
			checkpoint
		);
		if (!proposal.changes.length)
			return blocked('The selected providers returned no scene changes.');
		return proposal as unknown as Service['compose']['output'];
	} catch (error) {
		return blocked(
			error instanceof Error ? error.message : 'A selected provider did not return a valid result.'
		);
	}
}

function reviewTime(interval: Interval | undefined, durationS: number) {
	if (!interval) return {};
	const start = Math.round(interval.startS * 1e9);
	const end = Math.min(Math.round(durationS * 1e9), Math.round(interval.endS * 1e9));
	return end > start ? { time: { startNs: String(start), lengthNs: String(end - start) } } : {};
}

export async function inspectProviders(
	value: unknown,
	features: Features,
	checkpoint?: Checkpoint
): Promise<Service['inspect-draft']['output']> {
	const { request, observations } = value as {
		request: Frozen;
		observations: {
			snapshot: SceneCapture;
			extent: NonNullable<SceneCapture['extent']>;
			poseSamples?: SceneCapture['poseSamples'];
		};
	};
	const checks = request.entries.filter((entry) => entry.group === 'checks');
	if (!checks.length) return { diagnostics: [] };
	const { reader, records } = readScene(observations.snapshot);
	if (checkpoint) await checkpoint();
	const recipeIds = new Set(
		request.entries.filter(({ group }) => group === 'recipes').map(({ call }) => call)
	);
	const selected = new Set(request.selected);
	const roots = new Map<Handle, string>();
	for (const entity of records.get('entity') ?? []) {
		const key = reader.value(entity, 'str', 'key');
		if (
			selected.has(entity) ||
			(recipeIds.has(key.split('/')[0]!) && !reader.reference(entity, 'parent'))
		)
			roots.set(entity, display(reader.item(entity).label, 128));
	}
	const { width, height } = observations.extent;
	if (checkpoint) await checkpoint();
	const samples = (observations.poseSamples ?? []).flatMap(({ camera, selection, atNs }) => {
		if (!camera || typeof camera.fov !== 'number') return [];
		return [
			{
				atS: Number(atNs) / 1e9,
				camera: {
					eye: [...camera.eye],
					aim: [...camera.target],
					fovYDeg: camera.fov,
					aspect: width / height
				},
				targets: selection.flatMap(({ handle, bounds }) =>
					roots.has(handle) && bounds
						? [
								{
									handle,
									bounds: {
										center: bounds.min.map((min, i) => (min + bounds.max[i]!) / 2),
										size: bounds.min.map((min, i) => bounds.max[i]! - min)
									}
								}
							]
						: []
				)
			}
		];
	});
	const visible = new Set(samples.flatMap(({ targets }) => targets.map(({ handle }) => handle)));
	const targets = [...roots]
		.filter(([handle]) => visible.has(handle))
		.map(([handle, label]) => ({ handle, label }));
	try {
		if (checkpoint) await checkpoint();
		if (!samples.length || !targets.length)
			throw Error('No visible target bounds were sampled for the selected checks.');
		const interval = { startS: samples[0]!.atS, endS: samples[samples.length - 1]!.atS };
		if (interval.endS <= interval.startS)
			interval.endS = Math.min(request.durationS, interval.startS + 1 / request.fps);
		if (interval.endS <= interval.startS)
			interval.startS = Math.max(0, interval.endS - 1 / request.fps);
		const advisories = await collectAdvisories(
			{
				interval,
				metersPerUnit: request.metresPerUnit,
				targets,
				samples,
				goals: [
					{
						key: 'screen-margin',
						targets: targets.map(({ handle }) => handle),
						description: 'Keep subjects inside the frame margins.',
						margin: reader.value(reader.settings, 'float', 'camera', 'safe_margin')
					}
				]
			},
			checks.map((entry) => ({ check: entry.id, args: entry.args })),
			{
				approved: new Map(
					checks.map((entry) => [entry.id, entry.route as CatalogEntry<typeof providerKeys.check>])
				),
				capabilities: capabilities('checks', []),
				invoke: (alias, input) => features.invokeApproved(providerKeys.check, alias, input)
			}
		);
		return {
			diagnostics: advisories.map((finding) => ({
				code: finding.code,
				severity: finding.severity,
				...(finding.targets.length ? { subjects: finding.targets.slice(0, 16) } : {}),
				...reviewTime(finding.interval, request.durationS),
				expected: 'Framing goals for the sampled scene',
				actual: display(
					[
						finding.message,
						...finding.metrics.map(
							({ key, value, unit }) =>
								`${key} ${value.toFixed(3)}${unit === 'scalar' ? '' : ` ${unit}`}`
						)
					].join(' · '),
					512
				),
				...(finding.suggestion ? { remedy: finding.suggestion } : {})
			}))
		};
	} catch (error) {
		return {
			diagnostics: [
				{
					code: 'provider-check',
					severity: 'warning',
					expected: 'A review of the sampled scene',
					actual: display(
						error instanceof Error ? error.message : 'A selected check did not complete.',
						512
					)
				}
			]
		};
	}
}
