import type { Change } from './changes.ts';
import { entityParentDepth } from './provider-limits.ts';

// These are per-proposal allowances remaining after a capture. The caller
// supplies the intersection of host, renderer and current scene capacity.
export interface Cost {
	inputBytes: number;
	transforms: number;
	drawables: number;
	components: number;
	depth: number;
	instances: number;
	geometryBytes: number;
	lights: number;
	tracks: number;
	keys: number;
	samples: number;
	nodes: number;
	links: number;
	changes: number;
	outputBytes: number;
}

export function bytes(text: string): number {
	let total = 0;
	for (const char of text) {
		const code = char.codePointAt(0)!;
		total += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
	}
	return total;
}

export function shortText(value: string, limit: number) {
	let used = 0;
	let end = 0;
	for (const character of value) {
		used += bytes(character);
		if (used > limit) break;
		end += character.length;
	}
	return value.slice(0, end);
}

export class Budget {
	readonly cost: Cost = {
		inputBytes: 0,
		transforms: 0,
		drawables: 0,
		components: 0,
		depth: 0,
		instances: 0,
		geometryBytes: 0,
		lights: 0,
		tracks: 0,
		keys: 0,
		samples: 0,
		nodes: 0,
		links: 0,
		changes: 0,
		outputBytes: 0
	};
	private readonly limits: Readonly<Cost>;
	constructor(limits: Readonly<Cost>) {
		this.limits = {
			...limits,
			changes: Math.min(4096, limits.changes),
			depth: Math.min(entityParentDepth + 1, limits.depth)
		};
		for (const key of Object.keys(this.cost) as (keyof Cost)[]) {
			if (!Number.isSafeInteger(limits[key]) || limits[key] < 0)
				throw new Error('Invalid allowance for ' + key);
		}
		this.charge('outputBytes', bytes('{"changes":[]}'));
	}
	charge(name: keyof Cost, n = 1) {
		if (!Number.isSafeInteger(n) || n < 0 || n > this.limits[name] - this.cost[name])
			throw new Error('Exceeded ' + name + ' budget');
		this.cost[name] += n;
	}
	// Copy only the data we charged, without invoking serialization hooks.
	// Valid plans have fixed nesting depth, independent of graph depth.
	copy(value: unknown, level = 0): unknown {
		if (level > 16) throw new Error('Excessive plan nesting');
		if (typeof value === 'string') {
			if (value.length > this.limits.inputBytes - this.cost.inputBytes)
				throw new Error('Exceeded inputBytes budget');
			this.charge('inputBytes', bytes(JSON.stringify(value)));
			return value;
		} else if (
			typeof value === 'boolean' ||
			(typeof value === 'number' && Number.isFinite(value))
		) {
			this.charge('inputBytes', JSON.stringify(value).length);
			return value === 0 ? 0 : value;
		} else if (Array.isArray(value)) {
			this.charge('inputBytes', 2 + Math.max(0, value.length - 1));
			const items: unknown[] = [];
			for (let i = 0; i < value.length; i++) items.push(this.copy(value[i], level + 1));
			return items;
		} else if (
			typeof value === 'object' &&
			value !== null &&
			Object.getPrototypeOf(value) === Object.prototype
		) {
			const fields = Object.entries(value);
			this.charge('inputBytes', 2 + fields.length + Math.max(0, fields.length - 1));
			return Object.fromEntries(
				fields.map(([name, item]) => [this.copy(name, level + 1), this.copy(item, level + 1)])
			);
		} else throw new Error('Expected finite JSON plan data');
	}
	edit(change: Change) {
		this.charge('changes');
		if (change.kind === 'create' || change.kind === 'bind') this.charge('nodes');
		if (change.kind === 'reference' || change.kind === 'bind') this.charge('links');
		this.charge('outputBytes', bytes(JSON.stringify(change)) + (this.cost.changes > 1 ? 1 : 0));
	}
}
