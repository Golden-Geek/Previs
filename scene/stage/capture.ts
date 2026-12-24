import type { Address, Literal } from '../changes.ts';
import { handle, type Handle } from '../identity.ts';

type CaptureValue =
	| Literal
	| {
			readonly kind: 'reference';
			readonly target?: Address;
			readonly unavailable?: boolean;
	  };
type Value<K extends Literal['kind']> = Extract<Literal, { kind: K }>['value'];
type Item = {
	readonly handle: string;
	readonly label: string;
	readonly enabled: boolean;
} & (
	| { readonly branch: 'root'; readonly root: string }
	| { readonly branch: 'row' | 'folder'; readonly parent: Address }
);

export interface SceneCapture {
	readonly items: readonly Item[];
	readonly fields: readonly { readonly at: Address; readonly value: CaptureValue }[];
	readonly timeline?: { readonly durationNs: string; readonly fps: number };
}

function key(row: string, fields: readonly string[]) {
	return [row, ...fields].join('/');
}

// Map request-scoped handles and authored paths once. Item labels are never
// used to look up a parameter or a collection.
export class CaptureReader {
	readonly settings: Handle;
	private readonly values = new Map<string, CaptureValue>();
	private readonly branches = new Map<string, Item[]>();

	constructor(input: SceneCapture) {
		const settings = input.items.find((item) => item.branch === 'root' && item.root === 'settings');
		if (!settings) throw Error('The scene settings are unavailable.');
		this.settings = handle(settings.handle);
		for (const { at, value } of input.fields) {
			const path = key(at.handle, at.fields);
			if (this.values.has(path)) throw Error('Duplicate captured field ' + path);
			this.values.set(path, value);
		}
		for (const item of input.items) {
			if (item.branch === 'root') continue;
			const path = key(item.parent.handle, item.parent.fields);
			const items = this.branches.get(path) ?? [];
			items.push(item);
			this.branches.set(path, items);
		}
	}

	rows(row: Handle, ...fields: string[]): readonly Handle[] {
		const rows: Handle[] = [];
		const pending = [...(this.branches.get(key(row, fields)) ?? [])].reverse();
		while (pending.length) {
			const item = pending.pop()!;
			const id = handle(item.handle);
			if (item.branch === 'row') rows.push(id);
			else for (const child of [...(this.branches.get(id) ?? [])].reverse()) pending.push(child);
		}
		return rows;
	}

	value<K extends Literal['kind']>(row: Handle, kind: K, ...fields: string[]): Value<K> {
		const path = key(row, fields);
		const value = this.values.get(path);
		if (value?.kind !== kind) throw Error('Expected ' + kind + ' at ' + path);
		return value.value as Value<K>;
	}

	reference(row: Handle, ...fields: string[]): Handle | undefined {
		const path = key(row, fields);
		const ref = this.values.get(path);
		if (ref?.kind !== 'reference' || ref.unavailable || ref.target?.fields.length)
			throw Error('Expected a captured row link at ' + path);
		return ref.target?.handle;
	}
}
