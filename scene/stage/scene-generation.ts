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
	type Recipe,
	type RecipeChoice
} from '../planning.ts';
import { providerKeys } from '../provider-limits.ts';
import type { SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';
import { captureForProviders, compositionCapture, compositionLimits } from './reviewed-capture.ts';

type Key = typeof providerKeys.recipe;
type Scene = ReturnType<typeof captureForProviders>;
type Capture = PlanningFields & {
	snapshot: SceneCapture;
	frameSize: { width: number; height: number };
	cues: { at: number; title?: string }[];
	outline?: SceneOutline;
};
type Request = {
	scene: Scene;
	intent: PlanningIntent;
	choices: RecipeChoice[];
	requiredRecipe?: string;
	stage: 'draft' | 'outline' | 'expand';
	outline?: SceneOutline;
	replacement: readonly Handle[];
	prompt: string;
};
type Features = {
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

export function planPreflight(input: Capture, features: Features) {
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
	if (input.outline) validateOutline(input.outline, intent, choices, required.requiredRecipe);
	const review = input.outline ? { outline: input.outline } : {};
	const aliases = new Map(refs.map(({ alias, row }) => [row.handle, alias]));
	const prompt = JSON.stringify({
		stage,
		...required,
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
			stage,
			scene: composition,
			intent,
			choices,
			prompt,
			replacement: replacing ? replaceable(input.snapshot) : []
		},
		routes: choices.map(({ alias, recipe: { implementation, revision } }) => ({
			handle: alias,
			contract: providerKeys.recipe,
			implementation,
			revision
		}))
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
	choices: readonly { alias: string }[],
	required?: string
) {
	if (!outline.summary.trim() || outline.items.length < 1 || outline.items.length > 32)
		throw Error('The outline needs a summary and one to 32 proposed operations.');
	const keys = new Set<string>();
	const aliases = new Set(choices.map(({ alias }) => alias));
	for (const item of outline.items) {
		const key = localId(item.key);
		if (keys.has(key) || !item.label.trim() || !operationsByScope[intent.scope].includes(item.kind))
			throw Error('Outline operations need distinct keys, readable labels and the captured scope.');
		if (
			item.kind === 'use-recipe'
				? !item.option || !aliases.has(item.option)
				: item.option !== undefined
		)
			throw Error('The outline references an unavailable recipe.');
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
				(operation.kind === 'use-recipe' && operation.alias !== item.option)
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
	'Create and replace can build assemblies, use recipes, or set camera and background. Add can only add assemblies or recipes. Edit can set captured poses, camera or background. Revise-shot can only set the camera.',
	'Only selected entity aliases may receive pose edits. Follow explicit counts, units, exclusions, camera goals and editable controls. A still scene has no motion and an environment shot may have no geometry.',
	'Use named controls on a part to expose live scale, position, pivot or rotation controls. Put quantities you infer from the brief in inferredCounts for review.',
	'For outline stage return one outline with a summary and keyed items. Each item has kind, label and description. Include one option alias only for use-recipe. Return no operations in that response.',
	'For expand stage return precisely one operation per approved outline item. Keep each kind and recipe alias. Use keys camera and background for those operations, or pose-<target>-<property> for a pose. Return no new outline.',
	'Put uncertain interpretations and approximations in interpretation and limitations. When a distinctive shape is unclear, describe alternative forms or ask for a distinguishing detail before applying an approximation.'
].join(' ');

export function preparePlan(request: Request) {
	return { input: request.prompt, instructions };
}

export async function composePlan(
	{ request, result }: { request: Request; result: PlannedScene },
	features: Pick<Features, 'invokeApproved'>,
	checkpoint?: Checkpoint,
	fingerprint?: (value: string) => string
): Promise<Proposal & { outline?: SceneOutline }> {
	try {
		if (result.outline) {
			if (request.stage === 'expand' || result.operations.length)
				throw Error('An outline must precede every proposed edit.');
			validateOutline(result.outline, request.intent, request.choices, request.requiredRecipe);
			return { changes: [], outline: result.outline };
		}
		if (request.stage === 'outline')
			throw Error('Review a structural outline before building this brief.');
		if (request.outline) checkExpansion(request.outline, result);
		const { scene } = request;
		const refs = references(scene);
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
			result,
			{
				intent: request.intent,
				choices: request.choices,
				...(request.requiredRecipe ? { requiredRecipe: request.requiredRecipe } : {}),
				fps: scene.fps,
				durationS: scene.durationS,
				seed: scene.seed,
				metresPerUnit: scene.metresPerUnit,
				references: captured,
				sockets,
				editable,
				capabilities: new Set(['local-frame', ...refs.map(({ row }) => row.kind)]),
				replacement: request.replacement,
				invoke: (alias, input) => features.invokeApproved(providerKeys.recipe, alias, input),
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
