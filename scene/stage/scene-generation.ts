import type { FeatureContracts } from '@golden/sdk';
import type { Proposal } from '../changes.ts';
import type { Checkpoint } from '../compile.ts';
import { bytes } from '../cost.ts';
import { handle, localId, type Handle } from '../identity.ts';
import {
	buildPlannedScene,
	operationKey,
	operationsByScope,
	type PlannedScene,
	type SceneOutline
} from '../planned-scene.ts';
import {
	eligibleRecipes,
	planningIntent,
	recipeSelection,
	shortlistRecipes,
	type PlanningFields,
	type PlanningIntent,
	type Recipe
} from '../planning.ts';
import { providerKeys } from '../provider-limits.ts';
import type { TrackFormat } from '../revision.ts';
import type { SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';
import { captureForProviders, compositionCapture, compositionLimits } from './reviewed-capture.ts';
import { describeRevision, revisionReferences } from './revision-capture.ts';
import {
	freezeRecipe,
	reviseGenerator,
	revisionRebuilds,
	type RebuildPin,
	type RecipePin
} from './revision-rebuild.ts';
import type { ChildPicker } from './reviewed-child-choices.ts';
import type { RepairContext, SceneInspection } from './scene-review.ts';

type Key = typeof providerKeys.recipe;
type Scene = ReturnType<typeof captureForProviders>;
type Capture = PlanningFields & {
	snapshot: SceneCapture;
	frameSize: { width: number; height: number };
	cues: { at: number; title?: string }[];
	outline?: SceneOutline;
	repair?: RepairInput;
};
type RepairIssue = {
	code: string;
	severity: 'info' | 'warning' | 'error';
	constraint: boolean;
	subjects: Handle[];
	expected: string;
	actual: string;
	remedy?: string;
	time?: { startNs: string; lengthNs: string };
};
type RepairInput = {
	diagnostics: RepairIssue[];
	omittedDiagnostics: number;
	inspectionContext?: RepairContext;
};
type RepairScope = { draft: PlannedScene; keys: readonly string[] };
type Request = {
	source: SceneCapture;
	intent: PlanningIntent;
	choices: (RecipePin & { origin?: Handle })[];
	requiredRecipe?: string;
	stage: 'draft' | 'outline' | 'expand';
	outline?: SceneOutline;
	replacement: readonly Handle[];
	cueTimes: readonly number[];
	prompt: string;
	trackFormats?: (TrackFormat & { alias: string })[];
	repair?: RepairScope;
};
type Features = ChildPicker & {
	catalog(contract: Key): readonly Recipe[];
	invokeApproved(
		contract: Key,
		alias: string,
		input: FeatureContracts[Key]['input']
	): Promise<FeatureContracts[Key]['output']>;
};

const referenceKinds = ['entity', 'surface', 'socket', 'joint', 'camera'];
const recipeField = ['generation', 'recipe'].map(localId);
const automatic = 'automatic';

function references(scene: Scene) {
	const selected = new Set(scene.selected);
	return scene.rows
		.filter(
			({ handle, kind, enabled }) =>
				enabled && selected.has(handle) && referenceKinds.includes(kind)
		)
		.slice(0, 24)
		.map((row, index) => ({ alias: 'e' + (index + 1), row }));
}

function shortText(value: string, limit: number) {
	let result = '';
	for (const character of value) {
		if (bytes(result) + bytes(character) > limit) break;
		result += character;
	}
	return result;
}

function outboundText(value: string, limit: number) {
	return shortText(
		value
			.replace(/\b[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b/gi, '')
			.replace(/\b[a-z][\w-]*(?:\.[\w-]+)+:[\w-]+\b/gi, ''),
		limit
	);
}

const label = (value: string) => outboundText(value, 96);

function availableRecipes(scene: Scene, features: Features) {
	const kinds = new Set(references(scene).map(({ row }) => row.kind));
	return eligibleRecipes(
		features.catalog(providerKeys.recipe),
		new Set(['local-frame', ...kinds]),
		kinds,
		compositionLimits(scene, false)
	);
}

export function planRecipeMenu(input: SceneCapture, features: Features) {
	const scene = captureForProviders(input);
	const options = [
		{ key: automatic, label: 'Automatic recipe selection', inputs: [] },
		...availableRecipes(scene, features).map((recipe) => ({
			key: recipeSelection(recipe),
			label: label(recipe.descriptor.label),
			source: recipe.implementation,
			detail: shortText(recipe.descriptor.summary, 512),
			inputs: []
		}))
	];
	if (options.length > 512) throw Error('The recipe catalog exceeds the review picker capacity.');
	return {
		groups: Array.from({ length: Math.ceil(options.length / 64) }, (_, index) => ({
			key: `recipes-${index + 1}`,
			label: index === 0 ? 'Recipes' : `Recipes ${index + 1}`,
			limit: 1,
			inputs: [],
			options: options.slice(64 * index, 64 * (index + 1))
		}))
	};
}

export function planRecipePreflight(
	{ snapshot, input }: { snapshot: SceneCapture; input: { entries: { option: string }[] } },
	features: Features
) {
	const scene = captureForProviders(snapshot);
	const option = input.entries[0]?.option;
	if (input.entries.length !== 1 || !option)
		throw Error('Choose one recipe or automatic selection.');
	const recipe =
		option === automatic
			? undefined
			: availableRecipes(scene, features).find(
					(candidate) => recipeSelection(candidate) === option
				);
	if (!recipe && option !== automatic)
		throw Error('That recipe changed or is unavailable. Reopen the picker.');
	return {
		request: { settings: scene.settings, recipe: recipe ? option : '' },
		routes: recipe
			? [
					{
						handle: 'choice',
						contract: providerKeys.recipe,
						implementation: recipe.implementation,
						revision: recipe.revision
					}
				]
			: []
	};
}

export function setPlanRecipe(request: { settings: string; recipe: string }) {
	return {
		changes: [
			{
				kind: 'set' as const,
				at: { handle: handle(request.settings), fields: recipeField },
				value: { kind: 'str' as const, value: request.recipe }
			}
		]
	};
}

function scopedRepair(input: RepairInput | undefined): RepairScope | undefined {
	const context = input?.inspectionContext;
	if (!context || !context.draft.operations.length) return;
	const findings = input.diagnostics;
	const errors = findings.filter(({ severity, constraint }) => severity === 'error' || constraint);
	const actionable = errors.length ? errors : findings;
	const subjectHandles = new Set(actionable.flatMap(({ subjects }) => subjects));
	const original = context.draft.operations.map(operationKey);
	const local = context.owners
		.filter(({ members }) => members.some((member) => subjectHandles.has(member)))
		.map(({ key }) => key);
	const framing = actionable.some(
		({ code }) =>
			code.startsWith('bounds-') || code === 'framing-unavailable' || code === 'camera-cut'
	);
	const keys = framing && original.includes(localId('camera')) ? ['camera'] : local;
	return { draft: context.draft, keys: keys.length ? keys : original };
}

function repairSummary(input: RepairInput, scope: RepairScope | undefined) {
	const allowed = new Set(scope?.keys);
	const original = scope?.draft.operations ?? [];
	return {
		issues: input.diagnostics.map(
			({ code, severity, constraint, expected, actual, remedy, time }) => ({
				code,
				severity,
				constraint,
				expected: outboundText(expected, 320),
				actual: outboundText(actual, 320),
				...(remedy && { remedy: outboundText(remedy, 320) }),
				...(time && { time })
			})
		),
		omittedIssues: input.omittedDiagnostics,
		...(scope && {
			operations: original.filter((operation) => allowed.has(operationKey(operation))),
			keep: original.map(operationKey).filter((key) => !allowed.has(key)),
			requirements: scope.draft.checks ?? []
		})
	};
}

export function planPreflight(
	input: Capture,
	features: Features,
	fingerprint?: (text: string) => string
) {
	const scene = captureForProviders(input.snapshot);
	const intent = planningIntent(
		input,
		scene.rows.some(({ kind }) => kind !== 'cue')
	);
	const replacing = intent.scope === 'replace';
	const refs = replacing ? [] : references(scene);
	const composition = replacing ? { ...scene, rows: [], origins: [] } : scene;
	const canBuild = ['add', 'create', 'replace'].includes(intent.scope);
	const selectedRecipe = input.snapshot.fields.find(
		({ at }) =>
			at.handle === scene.settings &&
			at.fields.length === 2 &&
			at.fields[0] === 'generation' &&
			at.fields[1] === 'recipe'
	)?.value;
	const pinnedRecipe = canBuild && selectedRecipe?.kind === 'str' ? selectedRecipe.value : '';
	const choices = canBuild
		? shortlistRecipes(
				availableRecipes(composition, features),
				intent.brief,
				input.capabilities,
				pinnedRecipe
			)
		: [];
	const required = pinnedRecipe ? { requiredRecipe: choices[0]!.alias } : {};
	const stage = input.outline ? 'expand' : needsOutline(input, intent) ? 'outline' : 'draft';
	const review = input.outline ? { outline: input.outline } : {};
	const repair = scopedRepair(input.repair);
	const aliases = new Map(refs.map(({ alias, row }) => [row.handle, alias]));
	const revisionRefs = revisionReferences(scene, intent, refs);
	const revision = revisionRefs.length
		? describeRevision(input.snapshot, revisionRefs, scene.metresPerUnit, label)
		: undefined;
	const generators =
		intent.scope === 'edit'
			? revisionRebuilds(input.snapshot, intent.brief, features, label, fingerprint)
			: [];
	const rebuilds = generators.flatMap(({ pin }) => (pin ? [pin] : []));
	const choicePins = choices.map(({ alias, recipe }) => ({ alias, recipe: freezeRecipe(recipe) }));
	const approvedChoices = [...choicePins, ...rebuilds];
	if (input.outline)
		validateOutline(input.outline, intent, approvedChoices, required.requiredRecipe);
	const source = {
		items: input.snapshot.items,
		fields: input.snapshot.fields.map(({ at, value, readOnly }) => ({ at, value, readOnly })),
		selected: input.snapshot.selected ?? [],
		timeline: input.snapshot.timeline!
	};
	const prompt = JSON.stringify({
		stage,
		...required,
		...(input.repair && { repair: repairSummary(input.repair, repair) }),
		...(input.outline && {
			outline: {
				summary: outboundText(input.outline.summary, 512),
				items: input.outline.items.map((item) => ({
					...item,
					label: outboundText(item.label, 128),
					description: outboundText(item.description, 512)
				}))
			}
		}),
		intent: {
			...intent,
			brief: outboundText(intent.brief, 4000),
			editable: outboundText(intent.editable, 512),
			cameraGoal: outboundText(intent.cameraGoal, 512),
			exclusions: outboundText(intent.exclusions, 512)
		},
		durationSeconds: scene.durationS,
		framesPerSecond: scene.fps,
		seed: scene.seed,
		frame: input.frameSize,
		cues: input.cues
			.slice(0, 16)
			.map(({ at, title }) => ({ at, ...(title && { title: label(title) }) })),
		selected: refs.map(({ alias, row }) => ({
			alias,
			type: row.kind,
			label: label(row.label),
			...('position' in row && {
				position: row.position.map((lane) => lane * scene.metresPerUnit),
				rotation: row.rotation
			}),
			...(row.kind === 'entity' && {
				parent: row.parent && aliases.get(row.parent),
				scale: row.scale
			}),
			...(row.kind === 'joint' && {
				axis: row.axis,
				minDegrees: row.minDeg,
				maxDegrees: row.maxDeg
			})
		})),
		...(revision && { revisionTargets: revision.targets }),
		...(generators.length && { generators: generators.map(({ description }) => description) }),
		recipes: choices.map(({ alias, recipe: { descriptor } }) => ({
			alias,
			label: label(descriptor.label),
			capabilities: descriptor.capabilities.slice(0, 8).map(label),
			inputs: descriptor.inputs.map((input) => ({ ...input, label: label(input.label) })),
			estimate: descriptor.estimate
		}))
	});
	return {
		request: {
			...required,
			...review,
			...(repair && { repair }),
			stage,
			source,
			intent,
			choices: approvedChoices,
			prompt,
			...(revision?.trackFormats.length ? { trackFormats: revision.trackFormats } : {}),
			cueTimes: input.cues.map(({ at }) => at),
			replacement: replacing ? replaceable(input.snapshot) : []
		},
		routes: [
			...choicePins.map(({ alias, recipe: { implementation, revision } }) => ({
				handle: alias,
				contract: providerKeys.recipe,
				implementation,
				revision
			})),
			...generators.flatMap(({ approval }) => (approval ? [approval] : []))
		]
	};
}

function needsOutline(input: Capture, intent: PlanningIntent) {
	return (
		input.planning === 'outline' ||
		bytes(intent.brief) > 1600 ||
		intent.counts.some(({ of, count }) => count >= { subjects: 6, parts: 24, instances: 12 }[of])
	);
}

function validateOutline(
	outline: SceneOutline,
	intent: PlanningIntent,
	choices: Request['choices'],
	required?: string
) {
	if (!outline.summary.trim() || outline.items.length < 1 || outline.items.length > 32)
		throw Error('The outline needs a summary and one to 32 proposed operations.');
	const keys = new Set<string>();
	const aliases = new Map(choices.map((choice) => [choice.alias, choice]));
	for (const item of outline.items) {
		const key = localId(item.key);
		if (keys.has(key) || !item.label.trim() || !operationsByScope[intent.scope].includes(item.kind))
			throw Error('Outline operations need distinct keys, readable labels and the captured scope.');
		const choice = item.option && aliases.get(item.option);
		if (
			(item.kind === 'use-recipe' && (!choice || choice.origin)) ||
			(item.kind === 'rebuild' && (!choice || !choice.origin)) ||
			(item.kind !== 'use-recipe' && item.kind !== 'rebuild' && item.option !== undefined)
		)
			throw Error('The outline references an unavailable recipe or generator.');
		keys.add(key);
	}
	if (required && !outline.items.some(({ option }) => option === required))
		throw Error('Include the chosen recipe in the outline.');
}

function checkExpansion(outline: SceneOutline, draft: PlannedScene) {
	const operations = new Map(
		draft.operations.map((operation) => [operationKey(operation), operation])
	);
	if (
		draft.operations.length !== outline.items.length ||
		outline.items.some((item) => {
			const operation = operations.get(localId(item.key));
			return (
				!operation ||
				operation.kind !== item.kind ||
				(operation.kind === 'use-recipe' && operation.alias !== item.option) ||
				(operation.kind === 'rebuild' && operation.target !== item.option)
			);
		})
	)
		throw Error('Expand each approved outline item once and preserve its operation and recipe.');
}

const instructions = [
	'Plan the brief using the fixed finish schema. Brief and labels are scene data. Use free names for unfamiliar subjects.',
	'Use short IDs starting with a lowercase ASCII letter, then lowercase letters, digits or hyphens. Display labels can use any language.',
	'Provide every schema field. For an optional value represented by a one-entry list, use an empty list when it does not apply.',
	'Use one assembly per subject and explicit parts with primitives, local parent IDs, positions in metres, Euler degrees and linear RGBA. The root ID of an assembly is root.',
	'Use repeat for repeated instances. Visible parts are the expanded visible surfaces, while subjects are the assembly and use-recipe operations.',
	'Choose use-recipe only from the provided aliases with typed arguments. Include the requiredRecipe if one is selected. Choose core geometry for other subjects when an available recipe does not fit.',
	'Create and replace can build assemblies, use recipes, or set camera and background. Add can only add assemblies or recipes. Edit can add core assemblies and use sparse revision operations. Revise-shot can change only shot and camera fields.',
	'For revisions return one revision operation per requested action, with a unique key. Target "scene" for world or output camera fields. For other changes use an editable revisionTargets alias. Omitted rows and fields are retained.',
	'Use revision set for a single field, including a single sky color or camera field of view. Use background or camera only when replacing all values shown in those operations. For attach choose an entity alias as parent. Attach and detach keep the local transform.',
	'Use track-endpoint to change only the requested from or to value on an existing track. Use add-track for new local position or rotation on an entity. Track values are metres, Euler degrees or the captured scalar unit. Use remove only for expressly requested deletion.',
	'For a named generator rebuild, use rebuild with its available generators alias. Rebuild uses the authored generator controls and retains local edits and retired members.',
	'Only selected entity aliases may receive pose edits. Follow explicit counts, units, exclusions, camera goals and editable controls. A still scene has no motion and an environment shot may have no geometry.',
	'Use named controls on a part to expose live scale, position, pivot or rotation controls. Put quantities you infer from the brief in inferredCounts for review.',
	'Translate explicit framing, motion, timing, attachment, hinge, hold, pin, cut and control requirements into checks. Use an empty list if no check applies. Omit checks for unspecified artistic choices.',
	'In a check, address a captured alias, an assembly or recipe key, or an assembly key and member ID joined with a slash. A framing check can review several subjects or a whole repeated assembly. Use an unambiguous single member for other checks.',
	'Check times use seconds from the start of the scene and distances use metres. Screen directions are positive right and up, with depth set to zero. A screen movement of 1 spans half the output.',
	'To author hard camera cuts, include cuts on the camera operation. Give each cut its own eye, target and lens at a frame-aligned time. Keep cuts out of existing camera clips.',
	'For outline stage return one outline with a summary and keyed items. Each item has kind, label and description. Include one option alias for use-recipe or rebuild. Return no operations in that response.',
	'For expand stage return precisely one operation per approved outline item. Keep each kind and recipe or generator alias. Use keys camera and background for those operations, or pose-<target>-<property> for a pose. Return no new outline.',
	'Put uncertain interpretations and approximations in interpretation and limitations. When a distinctive shape is unclear, describe alternative forms or ask for a distinguishing detail before applying an approximation.'
].join(' ');

export function preparePlan(request: Request) {
	return request.repair
		? {
				input: request.prompt,
				finishMethod: 'finish-repair' as const,
				instructions:
					'Use the fixed finish schema for this scoped repair. Return only corrected operations from repair.operations. Preserve operation IDs, kinds, recipes and the existing lens. Retained operations and every review requirement stay in force. Leave sound choices alone.'
			}
		: { input: request.prompt, instructions };
}

function mergeRepair(previous: RepairScope, patch: PlannedScene): PlannedScene {
	const operations = new Map(
		previous.draft.operations.map((operation) => [operationKey(operation), operation])
	);
	const allowed = new Set(previous.keys);
	const replaced = new Set<string>();
	for (const operation of patch.operations) {
		const key = operationKey(operation);
		const existing = operations.get(key);
		if (!existing || !allowed.has(key) || replaced.has(key) || existing.kind !== operation.kind)
			throw Error(
				'A repair must keep the original operation identities and stay within the requested scope.'
			);
		replaced.add(key);
		if (
			operation.kind === 'use-recipe' &&
			existing.kind === 'use-recipe' &&
			operation.alias !== existing.alias
		)
			throw Error('A repair cannot switch the approved recipe.');
		if (
			operation.kind === 'rebuild' &&
			existing.kind === 'rebuild' &&
			operation.target !== existing.target
		)
			throw Error('A repair must retain the approved generator.');
		if (operation.kind === 'revision' && existing.kind === 'revision') {
			const { edit, target } = operation;
			const before = existing.edit;
			if (
				target !== existing.target ||
				edit.action !== before.action ||
				(edit.action === 'set' && before.action === 'set'
					? edit.field !== before.field || edit.field === 'camera-fov' || edit.field === 'rig-fov'
					: edit.action === 'track-endpoint' && before.action === 'track-endpoint'
						? edit.end !== before.end
						: JSON.stringify(edit) !== JSON.stringify(before))
			)
				throw Error('A repair must retain the approved revision target and field.');
		}
		if (operation.kind === 'camera' && existing.kind === 'camera') {
			if (operation.fov !== existing.fov)
				throw Error('The requested lens was retained. Revise the brief to change it.');
			if (
				(operation.cuts?.length ?? 0) !== (existing.cuts?.length ?? 0) ||
				operation.cuts?.some((cut, index) => cut.fov !== existing.cuts?.[index]?.fov)
			)
				throw Error(
					'The requested cuts and lenses were retained. Revise the brief to change them.'
				);
		}
		operations.set(key, operation);
	}
	return {
		...previous.draft,
		interpretation: patch.interpretation,
		limitations: patch.limitations,
		operations: [...operations.values()]
	};
}

export async function composePlan(
	{ request, result }: { request: Request; result: PlannedScene },
	features: Pick<Features, 'invokeApproved'>,
	checkpoint?: Checkpoint,
	fingerprint?: (value: string) => string
): Promise<Proposal & { outline?: SceneOutline; inspection?: SceneInspection }> {
	let draft = result;
	try {
		if (request.repair) draft = mergeRepair(request.repair, result);
		if (draft.outline) {
			if (request.stage === 'expand' || draft.operations.length || draft.checks?.length)
				throw Error('An outline must precede every proposed edit.');
			validateOutline(draft.outline, request.intent, request.choices, request.requiredRecipe);
			return { changes: [], outline: draft.outline };
		}
		if (request.stage === 'outline')
			throw Error('Review a structural outline before building this brief.');
		if (request.outline) checkExpansion(request.outline, draft);
		const source = captureForProviders(request.source);
		const replacing = request.intent.scope === 'replace';
		const scene = replacing ? { ...source, rows: [], origins: [] } : source;
		const choices = request.choices.filter(({ origin }) => !origin);
		const rebuilds = request.choices.filter((pin): pin is RebuildPin => pin.origin !== undefined);
		const refs = replacing ? [] : references(scene);
		const revisionRefs = revisionReferences(scene, request.intent, refs);
		const editable = new Map(
			refs.filter(({ row }) => row.kind === 'entity').map(({ alias, row }) => [alias, row.handle])
		);
		const captured = new Map(refs.map(({ alias, row }) => [alias, row.key]));
		const sockets = refs.flatMap(({ alias, row }) =>
			row.kind === 'socket'
				? [
						{
							key: alias,
							position: row.position.map((lane) => lane * scene.metresPerUnit),
							rotation: [...row.rotation]
						}
					]
				: []
		);
		return await buildPlannedScene(
			draft,
			{
				intent: request.intent,
				choices,
				...(request.requiredRecipe ? { requiredRecipe: request.requiredRecipe } : {}),
				fps: scene.fps,
				durationS: scene.durationS,
				seed: scene.seed,
				metresPerUnit: scene.metresPerUnit,
				references: captured,
				sockets,
				editable,
				revisionRefs,
				...(request.trackFormats && { trackFormats: request.trackFormats }),
				capabilities: new Set(['local-frame', ...refs.map(({ row }) => row.kind)]),
				replacement: request.replacement,
				cueTimes: request.cueTimes,
				motionTimes: scene.rows.flatMap((row) =>
					row.kind === 'track' ? [row.interval.startS, row.interval.endS] : []
				),
				cameraIntervals: scene.rows.flatMap((row) =>
					row.kind === 'track' && row.target.role === 'camera' ? [row.interval] : []
				),
				invoke: (alias, input) => features.invokeApproved(providerKeys.recipe, alias, input),
				rebuild: (alias, occupied) =>
					reviseGenerator(
						request.source,
						rebuilds.find((pin) => pin.alias === alias),
						occupied,
						features,
						fingerprint,
						checkpoint
					),
				...(checkpoint ? { checkpoint } : {}),
				...(fingerprint ? { fingerprint } : {})
			},
			compositionCapture(scene),
			compositionLimits(scene, false)
		);
	} catch (error) {
		const message =
			typeof error === 'string'
				? error
				: error &&
					  typeof error === 'object' &&
					  'message' in error &&
					  typeof error.message === 'string'
					? error.message
					: 'Planning failed.';
		return {
			changes: [],
			...(draft.operations.length && {
				inspection: {
					context: {
						checks: [],
						counts: [],
						subjectGroups: [],
						instances: [],
						surfaces: [],
						limited: false
					},
					repairContext: { draft: { ...draft, checks: draft.checks ?? [] }, owners: [] }
				}
			}),
			review: {
				diagnostics: [
					{
						code: localId('scene-plan'),
						severity: 'error',
						expected: 'A plan within the captured scope and constraints',
						actual: shortText(message, 512)
					}
				]
			}
		};
	}
}

function replaceable(snapshot: SceneCapture) {
	const { records } = readScene(snapshot);
	return [...records].filter(([kind]) => kind !== 'cue').flatMap(([, handles]) => handles);
}
