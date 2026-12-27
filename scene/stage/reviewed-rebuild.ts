import type { FeatureContracts } from '@golden/sdk';
import type { Proposal } from '../changes.ts';
import { compileReviewed, type Checkpoint } from '../compile.ts';
import { composeRecipes, type ApprovedRecipe, type RecipeSite } from '../compose-providers.ts';
import { localId, type Handle } from '../identity.ts';
import { providerKeys } from '../provider-limits.ts';
import type { ChildBinding, Input, Plan } from '../types.ts';
import type { SceneCapture } from './capture.ts';
import { readInput, type CapturedOrigin, type OriginMembership } from './read-origins.ts';
import type { readScene } from './read-scene.ts';
import { rebuildDiff } from './rebuild-diff.ts';
import {
	compositionCapture,
	compositionLimits,
	type captureForProviders
} from './reviewed-capture.ts';

type RecipeKey = typeof providerKeys.recipe;
type Contract = FeatureContracts[RecipeKey];
type Args = Contract['input']['args'];
type Data = ReturnType<typeof captureForProviders>;
export type RebuildCapture = {
	snapshot: SceneCapture;
	scene: ReturnType<typeof readScene>;
	data: Data;
};

interface Features {
	invokeApproved(
		contract: RecipeKey,
		alias: string,
		input: Contract['input']
	): Promise<Contract['output']>;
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

export async function rebuildCapturedRecipe(
	{ snapshot, scene, data }: RebuildCapture,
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
	features: Features,
	fingerprint?: (text: string) => string,
	checkpoint?: Checkpoint
): Promise<Proposal> {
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
