import type { Address, Literal } from '../changes.ts';
import { handle, type Handle } from '../identity.ts';
import type { Bounds, FrameCamera } from './framing.ts';

export type CaptureValue =
	| Literal
	| {
			readonly kind: 'reference';
			readonly target?: Address;
			readonly unavailable?: boolean;
	  };
type Values = { [Value in Literal as Value['kind']]: Value['value'] };
type CaptureItem = {
	readonly handle: Handle;
	readonly label: string;
	readonly enabled: boolean;
	readonly effectiveEnabled?: boolean;
};
type CaptureRoot = CaptureItem & { readonly branch: 'root'; readonly schema: string } & (
		| { readonly root: 'settings' | 'layer' }
		| { readonly root: 'cue'; readonly ownerLabel: string; readonly timeNs: string }
		| {
				readonly root: 'clip';
				readonly ownerLabel: string;
				readonly startNs: string;
				readonly lengthNs: string;
		  }
	);
type CaptureBranch = CaptureItem & { readonly branch: 'row' | 'folder'; readonly parent: Address };
type Item = CaptureRoot | CaptureBranch;
type Field = {
	readonly at: Address;
	readonly label?: string;
	readonly value: CaptureValue;
	readonly readOnly: boolean;
};

export interface SceneCapture {
	readonly items: readonly Item[];
	readonly fields: readonly Field[];
	readonly selected?: readonly Handle[];
	readonly extent?: { readonly width: number; readonly height: number };
	readonly poseSamples?: readonly {
		readonly frame: number | null;
		readonly atNs: string;
		readonly selection: readonly { readonly handle: Handle; readonly bounds: Bounds | null }[];
		readonly camera?: FrameCamera;
	}[];
	readonly timeline?: {
		readonly durationNs: string;
		readonly fps: number;
		readonly atNs?: string;
	};
}

function key(row: string, fields: readonly string[]) {
	return fields.length ? row + '/' + fields.join('/') : row;
}

// Map request-scoped handles and authored paths once. Item labels are never
// used to look up a parameter or a collection.
export class CaptureReader {
	readonly settings: Handle;
	readonly roots: readonly CaptureRoot[];
	private readonly items = new Map<Handle, Item>();
	private readonly fieldsByItem = new Map<Handle, Field[]>();
	private readonly values = new Map<string, CaptureValue>();
	private readonly branches = new Map<string, CaptureBranch[]>();

	constructor(input: SceneCapture) {
		this.roots = input.items.filter((item) => item.branch === 'root');
		const settings = this.roots.find((item) => item.root === 'settings');
		if (!settings) throw Error('The scene settings are unavailable.');
		this.settings = settings.handle;
		for (const field of input.fields) {
			const path = key(field.at.handle, field.at.fields);
			if (this.values.has(path)) throw Error('Duplicate captured field ' + path);
			this.values.set(path, field.value);
			const fields = this.fieldsByItem.get(field.at.handle);
			if (fields) fields.push(field);
			else this.fieldsByItem.set(field.at.handle, [field]);
		}
		for (const item of input.items) {
			const id = handle(item.handle);
			if (this.items.has(id)) throw Error('Duplicate captured item ' + id);
			this.items.set(id, item);
			if (item.branch === 'root') continue;
			const path = key(item.parent.handle, item.parent.fields);
			const items = this.branches.get(path);
			if (items) items.push(item);
			else this.branches.set(path, [item]);
		}
	}

	item(row: Handle): Item {
		const item = this.items.get(row);
		if (!item) throw Error('Missing captured item ' + row);
		return item;
	}

	isEnabled(row: Handle): boolean {
		const item = this.item(row);
		if (item.effectiveEnabled !== undefined) return item.effectiveEnabled;
		return item.enabled && (item.branch === 'root' || this.isEnabled(item.parent.handle));
	}

	fields(row: Handle): readonly Field[] {
		return this.fieldsByItem.get(row) ?? [];
	}

	parentRow(row: Handle): Handle | undefined {
		const item = this.item(row);
		if (item.branch === 'row' && !item.parent.fields.length) {
			const parent = this.item(item.parent.handle);
			if (parent.branch === 'row') return parent.handle;
		}
	}

	// Enumerate collection rows in authored order. Only branches at a row's
	// root address belong to the same collection.
	rows(row: Handle, ...fields: string[]): readonly Handle[] {
		const rows: Handle[] = [];
		const pending = [...(this.branches.get(key(row, fields)) ?? [])].reverse();
		while (pending.length) {
			const item = pending.pop()!;
			const id = item.handle;
			if (item.branch === 'row') rows.push(id);
			for (const child of [...(this.branches.get(id) ?? [])].reverse()) pending.push(child);
		}
		return rows;
	}

	value<K extends keyof Values>(row: Handle, kind: K, ...fields: string[]): Values[K] {
		const path = key(row, fields);
		const value = this.values.get(path);
		if (value?.kind !== kind) throw Error('Expected ' + kind + ' at ' + path);
		return value.value as Values[K];
	}

	reference(row: Handle, ...fields: string[]): Handle | undefined {
		const path = key(row, fields);
		const ref = this.values.get(path);
		if (ref?.kind !== 'reference' || ref.unavailable || ref.target?.fields.length)
			throw Error('Expected a captured row link at ' + path);
		return ref.target?.handle;
	}
}
