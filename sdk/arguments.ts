import type { FeatureContracts } from '@golden/sdk';

type Recipe = FeatureContracts['studio.previs.recipe@1'];
type ReadonlyData<T> = T extends object ? { readonly [K in keyof T]: ReadonlyData<T[K]> } : T;
type Spec = ReadonlyData<Recipe['contribution']['inputs'][number]>;
type Argument = ReadonlyData<Recipe['input']['args'][number]>;
type Reference = ReadonlyData<Recipe['input']['references'][number]>;

function legalKey(value: string) {
	return (
		/^[a-z][a-z0-9_-]{0,63}$/.test(value) &&
		!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
	);
}

function vector(value: unknown, length: number): value is readonly number[] {
	return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function inRange(value: number, min: number, max: number) {
	return Number.isFinite(value) && min <= value && value <= max;
}

function defaultFor(spec: Spec): Argument | undefined {
	if (spec.kind === 'reference' || spec.default === undefined) return undefined;
	const key = spec.key;
	switch (spec.kind) {
		case 'number':
			return { key, kind: 'number', unit: spec.unit, value: spec.default };
		case 'integer':
			return { key, kind: 'integer', unit: spec.unit, value: spec.default };
		case 'vector':
			return { key, kind: 'vector', unit: spec.unit, value: spec.default };
		case 'bool':
			return { key, kind: 'bool', value: spec.default };
		case 'enum':
			return { key, kind: 'enum', value: spec.default };
		case 'color':
			return { key, kind: 'color', value: spec.default };
	}
}

function checkValue(spec: Spec, input: Argument, refs: ReadonlyMap<string, Reference>) {
	if (input.kind !== spec.kind) throw new Error('Wrong argument kind for ' + spec.key);
	if ('unit' in spec && (!('unit' in input) || spec.unit !== input.unit))
		throw new Error('Wrong argument unit for ' + spec.key);
	const value = input.value;
	let valid = false;
	switch (spec.kind) {
		case 'number':
			valid = typeof value === 'number' && inRange(value, spec.min, spec.max);
			break;
		case 'integer':
			valid =
				typeof value === 'number' && Number.isInteger(value) && inRange(value, spec.min, spec.max);
			break;
		case 'bool':
			valid = typeof value === 'boolean';
			break;
		case 'enum':
			valid = typeof value === 'string' && spec.choices.includes(value);
			break;
		case 'color':
			valid = vector(value, 4) && value.every((lane) => inRange(lane, 0, 1));
			break;
		case 'vector':
			valid =
				vector(value, 3) &&
				value.every((lane, i) => inRange(lane, spec.min[i]!, spec.max[i]!)) &&
				(spec.unit !== 'direction' || Math.abs(Math.hypot(...value) - 1) < 1e-6);
			break;
		case 'reference':
			valid = typeof value === 'string' && refs.get(value)?.type === spec.target;
			break;
	}
	if (!valid) throw new Error('Invalid argument value for ' + spec.key);
}

/** Use after Golden's wire validation. References must come from the approved request. */
export function resolveArguments(
	specs: readonly Spec[],
	supplied: readonly Argument[],
	references: readonly Reference[] = []
): ReadonlyMap<string, Argument> {
	const refs = new Map(references.map((ref) => [ref.handle, ref]));
	const definitions = new Map<string, Spec>();
	const resolved = new Map<string, Argument>();
	for (const spec of specs) {
		if (!legalKey(spec.key) || definitions.has(spec.key))
			throw new Error('Invalid or repeated input key ' + spec.key);
		if (
			(spec.kind === 'number' || spec.kind === 'integer') &&
			!inRange(spec.min, spec.min, spec.max)
		)
			throw new Error('Invalid input range ' + spec.key);
		if (
			spec.kind === 'vector' &&
			(!vector(spec.min, 3) ||
				!vector(spec.max, 3) ||
				spec.min.some((min, i) => min > spec.max[i]!))
		)
			throw new Error('Invalid input range ' + spec.key);
		if (
			spec.kind === 'enum' &&
			(new Set(spec.choices).size !== spec.choices.length || !spec.choices.every(legalKey))
		)
			throw new Error('Invalid input choices ' + spec.key);
		definitions.set(spec.key, spec);
		const fallback = defaultFor(spec);
		if (fallback) {
			checkValue(spec, fallback, refs);
			resolved.set(spec.key, fallback);
		}
	}
	const seen = new Set<string>();
	for (const input of supplied) {
		const spec = definitions.get(input.key);
		if (!spec || seen.has(input.key)) throw new Error('Unknown or repeated argument ' + input.key);
		checkValue(spec, input, refs);
		resolved.set(input.key, input);
		seen.add(input.key);
	}
	for (const spec of definitions.values()) {
		if (spec.required && !resolved.has(spec.key)) throw new Error('Missing argument ' + spec.key);
	}
	return resolved;
}
