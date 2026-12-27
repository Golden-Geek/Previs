import type { FeatureContracts } from '@golden/sdk';
import type { Proposal } from '../changes.ts';
import type { Checkpoint } from '../compile.ts';
import { bytes, shortText } from '../cost.ts';
import { localId, type Handle } from '../identity.ts';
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
	shortlistRecipes,
	type PlanningFields,
	type PlanningIntent,
	type Recipe
} from '../planning.ts';
import { providerKeys } from '../provider-limits.ts';
import { modelFields } from '../revision.ts';
import type { SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';
import { captureForProviders, compositionCapture, compositionLimits } from './reviewed-capture.ts';
import {
	describeRevision,
	revisionReferences,
	selectedReferenceLimit,
	trackFormat
} from './revision-capture.ts';
import {
	freezeRecipe,
	reviseGenerator,
	revisionRebuilds,
	type RebuildPin,
	type RecipePin
} from './revision-rebuild.ts';
import type { ChildPicker } from './reviewed-child-choices.ts';
import { sceneCheckKinds, type RepairContext, type SceneInspection } from './scene-review.ts';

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
	intent: Pick<PlanningIntent, 'brief' | 'scope' | 'counts' | 'still'>;
	choices: (RecipePin & { origin?: Handle })[];
	requiredRecipe?: string;
	stage: 'draft' | 'outline' | 'expand';
	outline?: SceneOutline;
	cueTimes: readonly number[];
	prompt: string;
	revisionTargets?: string[];
	trackTargets?: string[];
	hasCameraClips: boolean;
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
const viewPaths = new Set([
	'camera/eye',
	'camera/target',
	'camera/fov',
	'world/background/enabled',
	'world/background/kind',
	'world/background/top',
	'world/background/bottom'
]);

function references(scene: Scene) {
	const selected = new Set(scene.selected);
	return scene.rows
		.filter(
			({ handle, kind, enabled }) =>
				enabled && selected.has(handle) && referenceKinds.includes(kind)
		)
		.slice(0, selectedReferenceLimit)
		.map((row, index) => ({ alias: 'e' + (index + 1), row }));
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

export async function planPreflight(input: Capture, features: Features, checkpoint?: Checkpoint) {
	// Captures can contain thousands of authored fields. Leave parsing,
	// indexing, prompt preparation and response encoding in separate turns.
	if (checkpoint) await checkpoint();
	const capture = readScene(input.snapshot);
	if (checkpoint) await checkpoint();
	const scene = captureForProviders(input.snapshot, capture);
	if (checkpoint) await checkpoint();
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
	const revisionTargets = revisionRefs.flatMap(({ alias, editable }) => (editable ? [alias] : []));
	const trackTargets = revisionRefs.flatMap(({ alias, row, editable }) =>
		editable && row.kind === 'track' && trackFormat(capture.reader, row.handle) ? [alias] : []
	);
	const revision = revisionRefs.length
		? describeRevision(capture, revisionRefs, scene.metresPerUnit, label)
		: undefined;
	const currentView = ['edit', 'revise-shot'].includes(intent.scope)
		? Object.fromEntries(
				capture.reader.fields(scene.settings).flatMap(({ at, value }) => {
					const path = at.fields.join('/');
					if (!viewPaths.has(path) || !('value' in value)) return [];
					const member =
						value.kind === 'vec3'
							? value.value.map((coordinate) => coordinate * scene.metresPerUnit)
							: value.value;
					return [[path, member] as const];
				})
			)
		: undefined;
	const generators =
		intent.scope === 'edit'
			? revisionRebuilds(capture, input.snapshot.selected ?? [], intent.brief, features, label)
			: [];
	const rebuilds = generators.flatMap(({ pin }) => (pin ? [pin] : []));
	const choicePins = choices.map(({ alias, recipe }) => ({ alias, recipe: freezeRecipe(recipe) }));
	const approvedChoices = [...choicePins, ...rebuilds];
	if (input.outline)
		validateOutline(input.outline, intent, approvedChoices, required.requiredRecipe);
	if (checkpoint) await checkpoint();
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
		...(revision && { revisionTargets: revision }),
		...(currentView && { currentView }),
		...(generators.length && { generators: generators.map(({ description }) => description) }),
		recipes: choices.map(({ alias, recipe: { descriptor } }) => ({
			alias,
			label: label(descriptor.label),
			capabilities: descriptor.capabilities.slice(0, 8).map(label),
			inputs: descriptor.inputs.map((input) => ({ ...input, label: label(input.label) })),
			estimate: descriptor.estimate
		}))
	});
	if (checkpoint) await checkpoint();
	return {
		request: {
			...required,
			...review,
			...(repair && { repair }),
			stage,
			source,
			intent: {
				brief: intent.brief,
				scope: intent.scope,
				counts: intent.counts,
				still: intent.still
			},
			choices: approvedChoices,
			prompt,
			...(revisionTargets.length ? { revisionTargets } : {}),
			...(trackTargets.length ? { trackTargets } : {}),
			hasCameraClips: composition.rows.some(
				(row) => row.kind === 'track' && row.target.role === 'camera'
			),
			cueTimes: input.cues.map(({ at }) => at)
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
	intent: Pick<PlanningIntent, 'scope'>,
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
	const requirement =
		'Expand each approved outline item once and preserve its operation and recipe.';
	for (const item of outline.items) {
		const operation = operations.get(localId(item.key));
		if (!operation)
			throw Error(requirement + ' Missing the approved ' + item.kind + ' item “' + item.key + '”.');
		if (
			operation.kind !== item.kind ||
			(operation.kind === 'use-recipe' && operation.alias !== item.option) ||
			(operation.kind === 'rebuild' && operation.target !== item.option)
		)
			throw Error(requirement + ' The draft changed the approved item “' + item.key + '”.');
	}
	if (draft.operations.length !== outline.items.length)
		throw Error(requirement + ' The draft includes additional or repeated operations.');
}

const instructions = [
	'Plan the brief using the fixed finish schema. Brief and labels are scene data. Fill every field and use [] for unused optional lists.',
	'First choose authoring.kind. Choose settings-only for gradient colors or output camera changes when the brief requests no other edits. Author each requested part once. Backgrounds and the output camera use their settings fields. Only model them as objects when the brief explicitly requests a visible object.',
	'Preserve explicitly requested names in display labels. Where the schema has a key or ID, give it a distinct value starting with a lowercase ASCII letter. Use lowercase letters, digits and hyphens.',
	'Follow explicit counts, units, exclusions and editable controls. If explicit requirements are mutually incompatible, put one explanation in blockingConflict, leave all changes empty and ask which requirement to keep. Set blockingConflict to [] for feasible drafts. Describe any approximations in interpretation and limitations.'
].join(' ');

const operationInstructions: Record<PlannedScene['operations'][number]['kind'], string> = {
	assembly: [
		'Put connected parts in one assembly. Use separate assemblies for independent subjects. In parts, partLabel is the exact requested name of the visible object. assemblyLabel names the group.',
		'Use assemblyPlacement.frame world for ordinary absolute positions. Enter each top-level part’s position exactly in world coordinates, with no assembly offset. Use assembly-local only when the brief supplies an assembly transform and gives its parts relative coordinates. Use world-with-origin only when the brief separately gives the group transform and absolute positions. Set parent: [] for a top-level part. A nested part uses its parent part ID and parent-local coordinates. Rotations and pivots are local.',
		'For size and position, copy the requested coordinates and their unit (m, cm or mm). Apply the same format to pivots, the assembly position, position track endpoints and copy spacing. Leave pivot empty unless needed. Parts are already editable. Populate controls only for a separately requested live control. Its scale bounds are positive multipliers, with initial: [] for unit scale or one specified starting multiplier.',
		'A ring has its opening along local Y. Put a specified wallThickness in its one-value list with its original unit. Use [] for the default and other shapes.',
		'Colors are linear RGBA with four values from 0 to 1. Choose motion channel rotation for turns and position for translation. Then use the requested interval and endpoints. Rotation endpoints are local Euler angles in degrees. If the starting value is unstated, use the authored value for that channel. Still parts have motion: [].',
		'For a repeated assembly use copies with one count and step. The parts list describes a single copy. Count includes the first copy and step is the world offset between adjacent copies. To center the formation, start the first copy half the full span before the center along the step. Use copies: [] for a single assembly.'
	].join(' '),
	'use-recipe':
		'Use only the supplied recipe aliases and typed arguments. Include requiredRecipe when selected. Choose core geometry when a recipe does not fit the subject.',
	pose: 'Use only selected entity aliases for pose edits, in metres or Euler degrees.',
	background:
		'Use backgroundGradient for requested gradient colors. Put a requested RGBA color in the top or bottom one-value list. Use [] for a color the brief keeps. Setting both colors activates the gradient. Setting one color preserves the current background mode, enablement and the other color.',
	camera:
		'Put all output camera settings in cameraView. Eye is the camera position and aim is the point it looks at. Copy requested coordinates with their requested unit (m, cm or mm), including in timelineCuts and follow. Fov is vertical in degrees. Put each requested value in its one-value list. Use [] for every setting the brief keeps. For a lens-only change, fill only fov and set eye, aim, follow and timelineCuts to []. For live follow of a new part use source part with its unique partLabel as target. For an existing part use source alias with its captured alias. Set both local offsets in eye and aim for follow. Use timelineCuts for requested fixed world camera switches at frame-aligned times. Leave cameraView empty when the brief keeps the output camera.',
	revision: [
		'Return one revision per requested change. The target for a world setting is exactly scene. Use another target only if its alias is listed as editable in revisionTargets.',
		'Use the set action for the field type. A camera rig or authored shot uses its captured alias. Use cameraView to change the output camera.',
		'For an existing track endpoint, choose the operation action track-endpoint, its editable track alias, the from or to endpoint, and the typed value in the captured unit. Add-track creates new local motion. Attach and detach retain the local transform. Remove only an expressly requested target.'
	].join(' '),
	rebuild: 'Rebuild uses an available generators alias and retains the authored overrides.'
};

const reviewInstructions = [
	'In counts, record each kind at most once. Copy the exact phrase into excerpt for any stated quantity of newly authored pieces, in the brief’s language. An empty scene requests zero parts. A subject is one assembly or recipe operation. Instances are the copies of a repeated assembly. Parts are the total visible pieces after expansion. Omit counts for retained pieces and use excerpt: [] for a count that you inferred.',
	'Author every requested part, attachment and track in operations. Review checks only measure the resulting scene. Use reviewChecks only when the brief explicitly asks for a condition that needs playback or projection review. Use [] for ordinary authored dimensions, positions, motion tracks and settings. An attachment check compares two distinct entities. New camera cuts are reviewed from the camera operation. A cut check verifies a cut already in the scene.',
	'Address a check to a captured alias, operation key or an assembly key and part ID joined by a slash. Use scene seconds and metres. For screen movement, positive is right and up, depth is zero, and 1 spans half the output.'
].join(' ');

type FinishConstraint =
	| { kind: 'choices'; path: string[]; allow: string[] }
	| { kind: 'max-items'; path: string[]; max: number };

function finishConstraints(request: Request, allowed: readonly string[]): FinishConstraint[] {
	const choices = (path: string[], allow: readonly string[]): FinishConstraint => ({
		kind: 'choices',
		path,
		allow: [...allow]
	});
	const maxItems = (path: string[], max: number): FinishConstraint => ({
		kind: 'max-items',
		path,
		max
	});
	const operations = ['authoring', 'scene', 'operations'];
	const settingsOnly = choices(['authoring'], ['settings-only']);
	const recipes = request.choices.flatMap(({ alias, origin }) => (origin ? [] : [alias]));
	const generators = request.choices.flatMap(({ alias, origin }) => (origin ? [alias] : []));
	if (request.stage === 'outline') {
		const items = ['decision', 'outline', 'items', '[]'];
		return [
			choices(items, allowed),
			...(allowed.includes('use-recipe')
				? [choices([...items, 'use-recipe', 'option'], recipes)]
				: []),
			...(allowed.includes('rebuild') ? [choices([...items, 'rebuild', 'option'], generators)] : [])
		];
	}
	const cameraAllowed = allowed.includes('camera');
	const backgroundAllowed = allowed.includes('background');
	const operationKinds = allowed.filter((kind) => kind !== 'camera' && kind !== 'background');
	const trackTargets =
		allowed.includes('revision') && !request.intent.still ? (request.trackTargets ?? []) : [];
	const modelKinds = trackTargets.length ? [...operationKinds, 'track-endpoint'] : operationKinds;
	const totalLimit = request.repair?.keys.length ?? request.outline?.items.length;
	const constraints: FinishConstraint[] = [
		modelKinds.length ? choices([...operations, '[]'], modelKinds) : settingsOnly
	];
	if (!backgroundAllowed) constraints.push(maxItems(['backgroundGradient'], 0));
	if (!cameraAllowed) constraints.push(maxItems(['cameraView'], 0));
	if (totalLimit !== undefined && operationKinds.length) {
		constraints.push(
			maxItems(operations, totalLimit - Number(cameraAllowed) - Number(backgroundAllowed))
		);
	}
	if (!request.repair) {
		constraints.push(maxItems(['outline'], 0));
		if (request.intent.scope === 'revise-shot') constraints.push(maxItems(['counts'], 0));
		const still = request.intent.still && ['create', 'replace'].includes(request.intent.scope);
		const checks = sceneCheckKinds.filter(
			(kind) =>
				(kind !== 'cut' || request.hasCameraClips) &&
				(!still || (kind !== 'movement' && kind !== 'timing'))
		);
		constraints.push(choices(['reviewChecks', '[]'], checks));
	}
	if (allowed.includes('revision')) {
		constraints.push(
			choices(
				[...operations, '[]', 'revision', 'target'],
				[
					...(request.intent.scope === 'revise-shot' ? [] : ['scene']),
					...(request.revisionTargets ?? [])
				]
			)
		);
	}
	if (trackTargets.length)
		constraints.push(choices([...operations, '[]', 'track-endpoint', 'target'], trackTargets));
	if (allowed.includes('use-recipe'))
		constraints.push(choices([...operations, '[]', 'use-recipe', 'alias'], recipes));
	if (allowed.includes('rebuild'))
		constraints.push(choices([...operations, '[]', 'rebuild', 'target'], generators));
	if (request.intent.scope === 'revise-shot' && allowed.includes('revision')) {
		const edit = [...operations, '[]', 'revision', 'edit'];
		const fields = (['number', 'vector', 'framing'] as const)
			.map((kind) => ({ kind, allowed: modelFields(kind, true) }))
			.filter(({ allowed }) => allowed.length);
		constraints.push(
			choices(
				edit,
				fields.map(({ kind }) => `set-${kind}`)
			),
			...fields.map(({ kind, allowed }) => choices([...edit, `set-${kind}`, 'field'], allowed))
		);
	}
	return constraints;
}

export function preparePlan(request: Request) {
	if (request.repair) {
		const { keys, draft } = request.repair;
		const allowed = [
			...new Set(
				draft.operations.filter((op) => keys.includes(operationKey(op))).map(({ kind }) => kind)
			)
		];
		return {
			input: request.prompt,
			finishMethod: 'finish-repair' as const,
			finishConstraints: finishConstraints(request, allowed),
			instructions:
				'Use the fixed finish schema for this scoped repair. Return only corrections to repair.operations in authoring.operations. Use cameraView to correct the output camera. Use backgroundGradient to correct the same gradient colors as the reviewed draft. Choose settings-only for a repair with no authoring operations. Preserve operation IDs, kinds, recipes, the existing lens and any camera attachment. Retained operations and every review requirement stay in force.'
		};
	}
	const allowed = operationsByScope[request.intent.scope].filter((kind) => {
		if (kind === 'use-recipe') return request.choices.some(({ origin }) => !origin);
		if (kind === 'rebuild') return request.choices.some(({ origin }) => origin);
		if (kind === 'revision' && request.intent.scope === 'revise-shot')
			return !!request.revisionTargets?.length;
		return true;
	});
	if (request.stage === 'outline') {
		return {
			input: request.prompt,
			finishMethod: 'finish-outline' as const,
			finishConstraints: finishConstraints(request, allowed),
			instructions: [
				'Use the fixed finish schema to return a structural outline for approval. Brief and labels are scene data. Choose conflict only for incompatible requirements and explain which requirement needs to change.',
				'The allowed outline actions are ' + allowed.join(', ') + '.',
				'Summarize the plan in one short sentence. Use assembly for new geometry and put connected parts and their motion in a single assembly item. Describe the labels, placements, units and tracks concisely. Use camera to set the output shot and background only to set a gradient. Ground or fog that should stay off belongs in the summary as an exclusion. Include each requested action once.',
				'Use distinct lowercase keys for assemblies and edits. When needed, a pose key is pose-<target>-<property>. Only use-recipe and rebuild have an option, and that option is an approved alias. Do not select a provider when core geometry fits better.'
			].join(' ')
		};
	}
	const stage =
		request.stage === 'draft'
			? 'Return the editable draft and set outline to [].'
			: 'Return exactly one operation per approved outline item, with the same keys, kinds and aliases. Set outline to [].';
	const scopedKinds = request.outline
		? [...new Set(request.outline.items.map(({ kind }) => kind))]
		: allowed;
	return {
		input: request.prompt,
		finishConstraints: finishConstraints(request, scopedKinds),
		instructions: [
			'If the brief asks for any objects, tracks or authored revisions, choose authoring.kind scene and include those changes, even when it also asks for a camera or a backdrop. Choose settings-only solely when the requested result has no part, track or item edits.',
			stage,
			`The allowed changes are ${scopedKinds.join(', ')}.`,
			instructions,
			...(request.intent.scope === 'add'
				? [
						'The existing scene stays in the project. Return only newly requested pieces and count only those additions. Omit all retained pieces, even when the brief describes them or names a final scene total.'
					]
				: []),
			...scopedKinds.map((kind) => operationInstructions[kind]),
			reviewInstructions
		].join(' ')
	};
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
			if (JSON.stringify(operation.follow) !== JSON.stringify(existing.follow))
				throw Error('The existing camera attachment was retained. Revise the brief to change it.');
			if (
				(operation.cuts?.length ?? 0) !== (existing.cuts?.length ?? 0) ||
				operation.cuts?.some((cut, index) => cut.fov !== existing.cuts?.[index]?.fov)
			)
				throw Error(
					'The requested cuts and lenses were retained. Revise the brief to change them.'
				);
		}
		if (
			operation.kind === 'background' &&
			existing.kind === 'background' &&
			(Boolean(operation.top) !== Boolean(existing.top) ||
				Boolean(operation.bottom) !== Boolean(existing.bottom))
		)
			throw Error('A repair must retain the approved set of gradient colors.');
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
		if (result.blockingConflict) throw Error(result.blockingConflict);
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
		const revising = draft.operations.some(({ kind }) => kind === 'revision');
		if (checkpoint && revising) await checkpoint();
		const capture = readScene(request.source);
		const source = captureForProviders(request.source, capture);
		if (checkpoint && revising) await checkpoint();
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
				settingsBefore: new Map(
					request.source.fields.flatMap(({ at, value }) =>
						at.handle === scene.settings ? [[at.fields.join('/'), value] as const] : []
					)
				),
				references: captured,
				sockets,
				editable,
				revisionRefs,
				trackFormats: revisionRefs.flatMap(({ alias, row }) => {
					const format = row.kind === 'track' ? trackFormat(capture.reader, row.handle) : undefined;
					return format ? [{ alias, ...format }] : [];
				}),
				capabilities: new Set(['local-frame', ...refs.map(({ row }) => row.kind)]),
				replacement: replacing ? replaceable(capture) : { roots: [], total: 0 },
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
						{ snapshot: request.source, scene: capture, data: source },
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
			review: {
				diagnostics: [
					{
						code: localId('scene-plan'),
						severity: 'error',
						expected: 'A plan within the captured scope and constraints',
						actual: shortText(message, 512)
					},
					...(!draft.operations.length
						? [draft.interpretation, ...draft.limitations].filter(Boolean).map((actual) => ({
								code: localId('plan-limitation'),
								severity: 'info' as const,
								expected: 'Review the model explanation',
								actual: shortText(actual, 512)
							}))
						: [])
				]
			}
		};
	}
}

function replaceable({ reader, records }: ReturnType<typeof readScene>) {
	const members = [...records].filter(([kind]) => kind !== 'cue').flatMap(([, handles]) => handles);
	return { roots: members.filter((handle) => !reader.parentRow(handle)), total: members.length };
}
