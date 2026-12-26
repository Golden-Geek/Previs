import type { ChildChoice, FeatureContracts } from '@golden/sdk';
import type { Checkpoint } from '../compile.ts';
import type { ApprovedRecipe } from '../compose-providers.ts';
import type { Handle } from '../identity.ts';
import type { Recipe } from '../planning.ts';
import { providerKeys } from '../provider-limits.ts';
import type { SceneCapture } from './capture.ts';
import { readOriginMembership, readOrigins } from './read-origins.ts';
import { readScene } from './read-scene.ts';
import { briefNames } from './revision-capture.ts';
import { resolveChildChoices, type ChildPicker } from './reviewed-child-choices.ts';
import { controlInputs, rebuildCapturedRecipe, wireArg } from './reviewed-rebuild.ts';

type Key = typeof providerKeys.recipe;
type Features = ChildPicker & {
	catalog(contract: Key): readonly Recipe[];
	invokeApproved(
		contract: Key,
		alias: string,
		input: FeatureContracts[Key]['input']
	): Promise<FeatureContracts[Key]['output']>;
};

export type RecipePin = { alias: string; recipe: ApprovedRecipe };
export type RebuildPin = RecipePin & { origin: Handle };
type Candidate = {
	description: { alias: string; label: string; member?: string; available: boolean };
	pin?: RebuildPin;
	approval?: {
		handle: string;
		contract: Key;
		implementation: string;
		revision: string;
		children?: ChildChoice[];
	};
};

export function freezeRecipe({
	implementation,
	contract,
	version,
	minor,
	revision,
	descriptor
}: Recipe): ApprovedRecipe {
	const { requires, inputs, estimate } = descriptor;
	return {
		implementation,
		contract,
		version,
		minor,
		revision,
		descriptor: { requires, inputs, estimate }
	};
}

export function revisionRebuilds(
	snapshot: SceneCapture,
	brief: string,
	features: Features,
	label: (value: string) => string,
	fingerprint?: (text: string) => string
) {
	const scene = readScene(snapshot);
	const { reader, records } = scene;
	if (!records.get('origin')?.length) return [];
	const named = briefNames(brief);
	const selected = new Set(snapshot.selected ?? []);
	const catalog = features.catalog(providerKeys.recipe);
	const admitted: Candidate[] = [];
	for (const membership of readOriginMembership(reader)) {
		if (reader.value(membership.handle, 'str', 'contract') !== providerKeys.recipe) continue;
		const members = membership.outputs.flatMap(({ member }) => (member ? [member] : []));
		const explicit =
			selected.has(membership.handle) || members.some((handle) => selected.has(handle));
		if (membership.parent && !explicit) continue;
		const implementation = reader.value(membership.handle, 'str', 'implementation');
		const savedRevision = reader.value(membership.handle, 'str', 'revision');
		const routes = catalog.filter((route) => route.implementation === implementation);
		const route = routes.find(({ revision }) => revision === savedRevision) ?? routes[0];
		const partNames = members.map((handle) => reader.item(handle).label);
		const authoredLabel = reader.item(membership.handle).label;
		const name =
			authoredLabel !== membership.invocation
				? authoredLabel
				: (route?.descriptor.label ?? partNames[0] ?? 'Recipe');
		const selectedName = partNames.find(named);
		const namedRecipe = route && named(route.descriptor.label);
		if (!explicit && (selected.size || (!named(name) && !namedRecipe && !selectedName))) continue;
		const alias = 'g' + (admitted.length + 1);
		const description = {
			alias,
			label: label(name),
			...(selectedName ? { member: label(selectedName) } : {})
		};
		try {
			if (!route) throw Error('The saved recipe provider is unavailable.');
			const origin = readOrigins(reader, membership.handle)[0]!;
			const { children } = resolveChildChoices(route, [], features, fingerprint, origin.children);
			const pin = { alias, origin: membership.handle, recipe: freezeRecipe(route) };
			admitted.push({
				description: { ...description, available: true },
				pin,
				approval: {
					handle: alias,
					contract: providerKeys.recipe,
					implementation,
					revision: route.revision,
					...(children.length ? { children } : {})
				}
			});
		} catch {
			admitted.push({ description: { ...description, available: false } });
		}
		if (admitted.length === 8) break;
	}
	return admitted;
}

export async function reviseGenerator(
	snapshot: SceneCapture,
	pin: RebuildPin | undefined,
	occupied: readonly Handle[],
	features: Pick<Features, 'invokeApproved'>,
	fingerprint?: (text: string) => string,
	checkpoint?: Checkpoint
) {
	if (!pin) throw Error('Choose an available generator alias from this scene capture.');
	const scene = readScene(snapshot);
	const membership = readOriginMembership(scene.reader).find(({ handle }) => handle === pin.origin);
	const origin = membership && readOrigins(scene.reader, pin.origin)[0];
	if (!membership || !origin || origin.provider.implementation !== pin.recipe.implementation)
		throw Error('The captured generator is no longer available.');
	const route = pin.recipe;
	const keys = new Set(route.descriptor.inputs.map(({ key }) => key));
	const args = [...controlInputs(scene, origin)]
		.filter(([key]) => keys.has(key))
		.map(([key, value]) => wireArg(key, value));
	return rebuildCapturedRecipe(
		snapshot,
		scene,
		{ membership, origin },
		{
			route,
			args,
			alias: pin.alias,
			baselineRoute: pin.alias,
			...(origin.children ? { children: origin.children } : {}),
			acceptGenerated: false,
			removeRetired: false,
			occupied
		},
		features,
		fingerprint,
		checkpoint
	);
}
