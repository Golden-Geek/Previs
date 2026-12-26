import type { CatalogEntry } from '@golden/sdk';
import type { Cost } from './cost.ts';
import { bytes } from './cost.ts';
import { providerKeys } from './provider-limits.ts';
import type { Scope } from './types.ts';

export const planService = 'studio.previs.scene-plan@1';
export const planPermission = 'scene-plan';
export const planScopes = ['auto', 'create', 'add', 'edit', 'revise-shot', 'replace'] as const;
export const planningModes = ['auto', 'outline'] as const;
export const countKinds = ['subjects', 'parts', 'instances'] as const;
export const maxRequestedCount = 128;
export type CountKind = (typeof countKinds)[number];
export type Recipe = CatalogEntry<typeof providerKeys.recipe>;
export type RecipeChoice = { alias: string; recipe: Recipe };

export interface PlanningFields {
	brief: string;
	scope: (typeof planScopes)[number];
	subjects: number;
	parts: number;
	instances: number;
	still: boolean;
	editable: string;
	cameraGoal: string;
	exclusions: string;
	capabilities: string;
	planning?: (typeof planningModes)[number];
}

export interface PlanningIntent {
	brief: string;
	scope: Scope;
	scopeSource: 'user' | 'default';
	counts: { of: CountKind; count: number; source: 'user' }[];
	still: boolean;
	editable: string;
	cameraGoal: string;
	exclusions: string;
	sources: Record<'still' | 'editable' | 'cameraGoal' | 'exclusions', 'user' | 'default'>;
}

export function planningIntent(fields: PlanningFields, hasScene: boolean): PlanningIntent {
	const brief = fields.brief.trim();
	if (!brief || bytes(brief) > 4000)
		throw Error('Enter a scene brief of at most 4000 UTF-8 bytes.');
	if (fields.scope === 'create' && hasScene)
		throw Error('Choose Add, Edit or explicit Replace for an existing scene.');
	const editable = fields.editable.trim();
	const cameraGoal = fields.cameraGoal.trim();
	const exclusions = fields.exclusions.trim();
	return {
		brief,
		scope: fields.scope === 'auto' ? (hasScene ? 'edit' : 'create') : fields.scope,
		scopeSource: fields.scope === 'auto' ? 'default' : 'user',
		counts: countKinds.flatMap((of) => {
			const count = fields[of];
			if (!Number.isInteger(count) || count < -1 || count > maxRequestedCount)
				throw Error(`Counts must be unspecified or whole numbers from 0 to ${maxRequestedCount}.`);
			return count < 0 ? [] : [{ of, count, source: 'user' as const }];
		}),
		still: fields.still,
		editable,
		cameraGoal,
		exclusions,
		sources: {
			still: fields.still ? 'user' : 'default',
			editable: editable ? 'user' : 'default',
			cameraGoal: cameraGoal ? 'user' : 'default',
			exclusions: exclusions ? 'user' : 'default'
		}
	};
}

const words = (value: string) =>
	new Set(
		value
			.normalize('NFKC')
			.toLowerCase()
			.match(/[\p{L}\p{N}]+/gu) ?? []
	);
const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export const recipeSelection = (recipe: Recipe) => `${recipe.implementation}|${recipe.revision}`;

export function eligibleRecipes(
	catalog: readonly Recipe[],
	available: ReadonlySet<string>,
	referenceKinds: ReadonlySet<string>,
	limits: Readonly<Cost>
): Recipe[] {
	return catalog
		.filter(
			({ descriptor: { requires, inputs, estimate } }) =>
				requires.every((capability) => available.has(capability)) &&
				inputs.every(
					(input) =>
						input.kind !== 'reference' || !input.required || referenceKinds.has(input.target)
				) &&
				Object.entries(estimate).every(([field, amount]) => amount <= limits[field as keyof Cost])
		)
		.sort((a, b) => order(a.implementation, b.implementation));
}

export function shortlistRecipes(
	catalog: readonly Recipe[],
	brief: string,
	preferred: string,
	selected = ''
): RecipeChoice[] {
	const required = selected
		? catalog.find((recipe) => recipeSelection(recipe) === selected)
		: undefined;
	if (selected && !required)
		throw Error('The chosen recipe is unavailable for this scene. Review the recipe choice again.');
	const requested = words(brief);
	const chosen = words(preferred);
	return catalog
		.map((recipe) => {
			const { capabilities, estimate, label, search } = recipe.descriptor;
			const declared = words(capabilities.join(' '));
			const searchTerms = words([label, ...search].join(' '));
			const score = [...requested].reduce(
				(total, word) => total + (declared.has(word) ? 2 : searchTerms.has(word) ? 1 : 0),
				0
			);
			const preference = [...chosen].filter((word) => declared.has(word)).length;
			const cost = Object.values(estimate).reduce((total, amount) => total + amount, 0);
			return { recipe, score, preference, cost };
		})
		.filter(({ recipe, score, preference }) => recipe === required || score > 0 || preference > 0)
		.sort(
			(a, b) =>
				Number(b.recipe === required) - Number(a.recipe === required) ||
				b.preference - a.preference ||
				b.score - a.score ||
				a.cost - b.cost ||
				order(a.recipe.implementation, b.recipe.implementation)
		)
		.slice(0, 8)
		.map(({ recipe }, index) => ({ alias: 'r' + (index + 1), recipe }));
}
