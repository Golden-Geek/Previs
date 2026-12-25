import type { CatalogEntry, FeatureContracts } from '@golden/sdk';
import { resolveArguments } from '../sdk/arguments.ts';
import { localId } from './identity.ts';
import { providerKeys, providerLimits } from './provider-limits.ts';

type Key = typeof providerKeys.check;
type Check = FeatureContracts[Key];
type Request = Check['input'];
type Diagnostic = Check['output']['diagnostics'][number];

export interface CheckSelection {
	readonly check: string;
	readonly args: Request['args'];
}

export interface CheckSession {
	readonly approved: ReadonlyMap<string, CatalogEntry<Key>>;
	readonly capabilities: ReadonlySet<string>;
	invoke(handle: string, input: Request): Promise<Check['output']>;
}

function uniqueKeys(values: readonly string[], label: string) {
	const keys = new Set(values.map(localId));
	if (keys.size !== values.length) throw Error('Duplicate ' + label);
	return keys;
}

function compare(a: string, b: string) {
	return a < b ? -1 : a > b ? 1 : 0;
}

function normalizedRequest(input: Omit<Request, 'args'>) {
	const { interval, metersPerUnit, targets, goals, samples } = input;
	if (!(
		interval.startS >= 0 &&
		interval.startS < interval.endS &&
		interval.endS <= providerLimits.durationS
	))
		throw Error('Invalid check interval');
	if (!(metersPerUnit > 0) || !Number.isFinite(metersPerUnit)) throw Error('Invalid check scale');
	if (
		!samples.length ||
		samples.length > providerLimits.samples ||
		targets.length > providerLimits.targets ||
		goals.length > providerLimits.diagnostics
	)
		throw Error('Check exceeds its approved scene summary');
	const allowed = uniqueKeys(
		targets.map(({ handle }) => handle),
		'check target'
	);
	uniqueKeys(
		goals.map(({ key }) => key),
		'check goal'
	);
	const sortedTargets = <T extends { handle: string }>(items: readonly T[]) =>
		[...items].sort((a, b) => compare(a.handle, b.handle));
	function targetKeys(values: readonly string[]) {
		const keys = uniqueKeys(values, 'check subject');
		if ([...keys].some((id) => !allowed.has(id))) throw Error('Unapproved check subject');
		return [...keys].sort();
	}
	for (const sample of samples) {
		if (!(sample.atS >= interval.startS && sample.atS <= interval.endS))
			throw Error('Check sample is outside its interval');
		targetKeys(sample.targets.map(({ handle }) => handle));
	}
	if (new Set(samples.map(({ atS }) => atS)).size !== samples.length)
		throw Error('Duplicate check sample time');
	return {
		targetKeys,
		request: {
			interval,
			metersPerUnit,
			targets: sortedTargets(targets),
			goals: goals
				.map((goal) => ({ ...goal, targets: targetKeys(goal.targets) }))
				.sort((a, b) => compare(a.key, b.key)),
			samples: samples
				.map((sample) => ({ ...sample, targets: sortedTargets(sample.targets) }))
				.sort((a, b) => a.atS - b.atS)
		}
	};
}

/** Observations come from the caller's validated draft. A check can only report findings. */
export async function collectAdvisories(
	input: Omit<Request, 'args'>,
	selections: readonly CheckSelection[],
	session: CheckSession
): Promise<readonly (Diagnostic & { readonly provider: string })[]> {
	if (!selections.length) return [];
	if (selections.length > providerLimits.checks) throw Error('Too many advisory checks');
	const { request, targetKeys } = normalizedRequest(input);
	const references = request.targets.map((target) => ({ ...target, type: 'entity' as const }));
	const seen = new Set<string>();
	const bound = selections
		.map(({ check, args: supplied }) => {
			const route = session.approved.get(localId(check));
			if (!route || route.contract !== providerKeys.check) throw Error('Unapproved check ' + check);
			if (seen.has(route.implementation))
				throw Error('Duplicate advisory check ' + route.implementation);
			seen.add(route.implementation);
			if (route.descriptor.requires.some((capability) => !session.capabilities.has(capability)))
				throw Error('Missing context for ' + check);
			const values = resolveArguments(route.descriptor.inputs, supplied, references);
			const args: Request['args'] = [...values.values()]
				.sort((a, b) => compare(a.key, b.key))
				.map((argument) =>
					argument.kind === 'vector' || argument.kind === 'color'
						? { ...argument, value: [...argument.value] }
						: { ...argument }
				);
			return { check, implementation: route.implementation, args };
		})
		.sort((a, b) => compare(a.implementation, b.implementation));
	const unique = new Map<string, Diagnostic & { provider: string }>();
	for (const { check, implementation, args } of bound) {
		const { diagnostics } = await session.invoke(check, { ...request, args });
		if (diagnostics.length > providerLimits.diagnostics)
			throw Error('Too many provider diagnostics');
		for (const diagnostic of diagnostics) {
			const code = localId(diagnostic.code);
			const targets = targetKeys(diagnostic.targets);
			const interval = diagnostic.interval ?? request.interval;
			if (!(
				interval.startS >= request.interval.startS &&
				interval.startS <= interval.endS &&
				interval.endS <= request.interval.endS
			))
				throw Error('Diagnostic is outside its approved interval');
			if (diagnostic.severity !== 'info' && diagnostic.severity !== 'warning')
				throw Error('Provider checks return advisory diagnostics only');
			uniqueKeys(
				diagnostic.metrics.map(({ key }) => key),
				'diagnostic metric'
			);
			const metrics = [...diagnostic.metrics].sort((a, b) => compare(a.key, b.key));
			const key = JSON.stringify([code, targets, interval.startS, interval.endS]);
			const previous = unique.get(key);
			if (!previous || (previous.severity === 'info' && diagnostic.severity === 'warning'))
				unique.set(key, { ...diagnostic, code, targets, metrics, provider: implementation });
		}
	}
	return [...unique].sort(([a], [b]) => compare(a, b)).map(([, diagnostic]) => diagnostic);
}
