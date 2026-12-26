import type { CatalogEntry, ChildChoice, ChildOption } from '@golden/sdk';
import type { providerKeys } from '../provider-limits.ts';
import type { ChildBinding } from '../types.ts';

type RecipeKey = typeof providerKeys.recipe;

export interface ChildPicker {
	childOptions?(
		contract: RecipeKey,
		implementation: string,
		input: string
	): readonly Readonly<Pick<ChildOption, 'choice' | 'catalogRevision' | 'handle'>>[];
}

const digest = /^[0-9a-f]{64}$/;

export function resolveSavedChildren(
	route: CatalogEntry<RecipeKey>,
	features: ChildPicker,
	saved: readonly ChildBinding[] = []
): ChildChoice[] {
	return saved.map(({ input, choice }) => {
		if (!route.childInputs.includes(input))
			throw Error('A saved child provider slot is unavailable.');
		const option = features
			.childOptions?.(route.contract, route.implementation, input)
			.find(
				(candidate) =>
					candidate.choice === choice &&
					digest.test(choice) &&
					candidate.catalogRevision &&
					digest.test(candidate.catalogRevision)
			);
		if (!option) throw Error(`The saved provider for ${input} changed or is unavailable.`);
		return { input, handle: option.handle };
	});
}
