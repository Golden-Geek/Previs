import type { Budget } from './cost.ts';
import { invocation, localId, type Invocation, type LogicalKey } from './identity.ts';
import type { Member } from './index.ts';
import { readOriginInput } from './read.ts';
import type { ApprovedOrigin, CompositionSnapshot, Input } from './types.ts';

// Keep the admitted origin expansion within the authored collection limits.
export const originLimits = { origins: 16, arguments: 16, choices: 8, outputs: 128 } as const;

interface OriginOutput {
	readonly key: LogicalKey;
	readonly count: number;
}

export interface PreparedOrigin extends ApprovedOrigin {
	readonly outputs: readonly OriginOutput[];
}

export function checkInputValue<R>(input: Input<R>, key: string, context: 'control' | 'argument') {
	function range(min: number, value: number, max: number) {
		if (!(min <= value && value <= max)) throw Error('Invalid ' + context + ' range ' + key);
	}
	if (input.kind === 'number' || input.kind === 'integer') range(input.min, input.value, input.max);
	if (input.kind === 'vector') {
		input.value.forEach((value, i) => range(input.min[i]!, value, input.max[i]!));
		if (input.unit === 'direction' && Math.abs(Math.hypot(...input.value) - 1) >= 1e-6)
			throw Error('Expected unit direction');
	}
	if (input.kind === 'enum') {
		if (new Set(input.choices).size !== input.choices.length)
			throw Error('Duplicate ' + context + ' choice');
		if (!input.choices.includes(input.value)) throw Error('Invalid ' + context + ' choice');
	}
}

export function prepareOrigins(
	approved: readonly ApprovedOrigin[] | undefined,
	graph: ReadonlyMap<LogicalKey, Member>,
	snapshot: CompositionSnapshot | undefined,
	budget: Budget
): readonly PreparedOrigin[] {
	if (!approved?.length) return [];
	if (approved.length + (snapshot?.origins.length ?? 0) > originLimits.origins)
		throw Error('Too many recipe origins');

	// Copy the separately admitted data through the same input budget as the plan.
	const incoming = budget.copy(approved) as readonly ApprovedOrigin[];
	const existing = new Set(snapshot?.rows.map((row) => row.key));
	const occupied = new Set(snapshot?.origins.map((row) => row.invocation));
	const byInvocation = new Map<Invocation, PreparedOrigin>();
	const outputs = new Map<Invocation, OriginOutput[]>();
	for (const [key, row] of graph) {
		const list = outputs.get(row.invocation) ?? [];
		list.push({ key, count: row.kind === 'track' ? Math.max(1, row.keys.length - 1) : 1 });
		outputs.set(row.invocation, list);
	}

	for (const entry of incoming) {
		const id = invocation(entry.invocation);
		if (occupied.has(id) || byInvocation.has(id)) throw Error('Duplicate recipe origin ' + id);
		if (entry.parent !== undefined) invocation(entry.parent);
		const { implementation, version, contract, minor, revision } = entry.provider;
		if (
			[implementation, version, contract, revision].some(
				(value) => typeof value !== 'string' || value.length === 0 || value.length > 256
			)
		)
			throw Error('Invalid provider identity for ' + id);
		if (
			!Number.isInteger(minor) ||
			minor < 0 ||
			minor > 0xffff ||
			!Number.isInteger(entry.seed) ||
			entry.seed < 0 ||
			entry.seed > 0xffffffff ||
			!Number.isInteger(entry.buildRevision) ||
			entry.buildRevision < 1 ||
			entry.buildRevision > 0x7fffffff
		)
			throw Error('Invalid origin version or seed for ' + id);
		if (
			!Array.isArray(entry.arguments) ||
			entry.arguments.length + (entry.children?.length ?? 0) > originLimits.arguments
		)
			throw Error('Too many recipe arguments for ' + id);
		const childInputs = new Set<string>();
		const children = entry.children?.map(({ input, choice }) => {
			const name = localId(input);
			if (childInputs.has(name) || !/^[0-9a-f]{64}$/.test(choice))
				throw Error('Invalid child provider choice for ' + id);
			childInputs.add(name);
			return { input: name, choice };
		});
		if ((children?.length ?? 0) > 8) throw Error('Too many child providers for ' + id);
		const keys = new Set<string>();
		const args = entry.arguments.map((argument: ApprovedOrigin['arguments'][number]) => {
			const key = localId(argument.key);
			if (keys.has(key)) throw Error('Duplicate recipe argument ' + key);
			keys.add(key);
			const input = readOriginInput(argument.input);
			checkInputValue(input, key, 'argument');
			if (input.kind === 'enum' && input.choices.length > originLimits.choices)
				throw Error('Too many recipe argument choices ' + key);
			if (input.kind === 'reference' && !existing.has(input.value)) {
				const target = graph.get(input.value);
				if (target?.kind !== 'entity' || target.invocation === id)
					throw Error('Unapproved recipe argument reference ' + input.value);
			}
			return { key, input };
		});
		const members = outputs.get(id) ?? [];
		if (
			entry.generatedFingerprint !== undefined &&
			!/^[0-9a-f]{64}$/.test(entry.generatedFingerprint)
		)
			throw Error('Invalid generated fingerprint for ' + id);
		if (members.reduce((total, output) => total + output.count, 0) > originLimits.outputs)
			throw Error('Too many recipe outputs for ' + id);
		if (
			entry.placement &&
			(!['draft', 'standard', 'fine'].includes(entry.placement.detail) ||
				![entry.placement.attachment.position, entry.placement.attachment.rotation].every(
					(vector) => Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite)
				))
		)
			throw Error('Invalid origin attachment for ' + id);
		byInvocation.set(id, {
			invocation: id,
			...(entry.parent === undefined ? {} : { parent: entry.parent }),
			provider: { implementation, version, contract, minor, revision },
			seed: entry.seed,
			...(entry.generatedFingerprint ? { generatedFingerprint: entry.generatedFingerprint } : {}),
			...(children?.length ? { children: children.sort((a, b) => ascii(a.input, b.input)) } : {}),
			...(entry.placement ? { placement: entry.placement } : {}),
			buildRevision: entry.buildRevision,
			arguments: args.sort((a, b) => ascii(a.key, b.key)),
			outputs: members.sort((a, b) => ascii(a.key, b.key))
		});
	}

	// A composite origin may produce only child invocations. Every ancestry
	// path must end in this approved batch and reach an authored output.
	const live = new Set<Invocation>();
	for (const entry of byInvocation.values()) {
		const chain = new Set<Invocation>();
		let id: Invocation | undefined = entry.invocation;
		while (id !== undefined) {
			const current = byInvocation.get(id);
			if (!current) throw Error('Unapproved parent origin ' + id);
			if (chain.has(id)) throw Error('Recipe origin cycle at ' + id);
			chain.add(id);
			if (entry.outputs.length) live.add(id);
			id = current.parent;
		}
	}
	for (const id of byInvocation.keys())
		if (!live.has(id)) throw Error('Recipe origin has no outputs ' + id);
	return [...byInvocation.values()].sort((a, b) => ascii(a.invocation, b.invocation));
}

function ascii(a: string, b: string) {
	return a < b ? -1 : a > b ? 1 : 0;
}
