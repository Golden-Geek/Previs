import {
	invocation,
	localId,
	parseLogicalKey,
	type Handle,
	type Invocation,
	type LogicalKey
} from '../identity.ts';
import { checkInputValue } from '../origins.ts';
import { readCapturedInput } from '../read.ts';
import type { ChildBinding, Origin } from '../types.ts';
import type { CaptureReader } from './capture.ts';

export function readInput(reader: CaptureReader, row: Handle) {
	const kind = reader.value(row, 'enum', 'type');
	const unit = () => reader.value(row, 'enum', 'unit');
	let data: unknown;
	switch (kind) {
		case 'number':
			data = {
				kind,
				unit: unit(),
				min: reader.value(row, 'float', 'minimum'),
				max: reader.value(row, 'float', 'maximum'),
				value: reader.value(row, 'float', 'number_value')
			};
			break;
		case 'integer':
			data = {
				kind,
				unit: unit(),
				min: reader.value(row, 'int', 'minimum_int'),
				max: reader.value(row, 'int', 'maximum_int'),
				value: reader.value(row, 'int', 'integer_value')
			};
			break;
		case 'bool':
			data = { kind, value: reader.value(row, 'bool', 'bool_value') };
			break;
		case 'enum':
			data = {
				kind,
				choices: reader.rows(row, 'choices').map((option) => reader.value(option, 'str', 'key')),
				value: reader.value(row, 'str', 'selected')
			};
			break;
		case 'color':
			data = { kind, value: reader.value(row, 'color', 'color_value') };
			break;
		case 'vector':
			data = {
				kind,
				unit: unit(),
				min: reader.value(row, 'vec3', 'minimum_vector'),
				max: reader.value(row, 'vec3', 'maximum_vector'),
				value: reader.value(row, 'vec3', 'vector_value')
			};
			break;
		case 'reference':
			data = { kind, value: reader.reference(row, 'reference_value') };
			break;
		default:
			throw Error('Unknown captured input type ' + kind);
	}
	return readCapturedInput(data);
}

export interface CapturedOrigin extends Origin<Handle> {
	readonly handle: Handle;
	readonly members: ReadonlyMap<LogicalKey, readonly Handle[]>;
}

export interface OriginMembership {
	readonly handle: Handle;
	readonly invocation: Invocation;
	readonly parent?: Handle;
	readonly outputs: readonly {
		readonly handle: Handle;
		readonly key: LogicalKey;
		readonly member?: Handle;
	}[];
}

export function readOriginMembership(reader: CaptureReader): readonly OriginMembership[] {
	const rows = reader.rows(reader.settings, 'origins');
	const keys = new Map(rows.map((row) => [row, invocation(reader.value(row, 'str', 'key'))]));
	if (new Set(keys.values()).size !== rows.length) throw Error('Duplicate authored origin key');
	const members = new Set<Handle>();
	return rows.map((row) => {
		const key = keys.get(row)!;
		const parent = reader.reference(row, 'parent');
		if (parent && !keys.has(parent)) throw Error('Origin parent is outside the scene');
		const outputs = reader.rows(row, 'outputs').map((output) => {
			const logical = parseLogicalKey(reader.value(output, 'str', 'key'));
			if (logical.split('/')[0] !== key)
				throw Error('Output belongs to a different origin ' + logical);
			const link = reader
				.fields(output)
				.find(({ at }) => at.fields.length === 1 && at.fields[0] === 'member');
			// A deleted row can leave an empty or unavailable reference. Keep its
			// receipt so the same logical member can be excluded from a rebuild.
			const member =
				link?.value.kind === 'reference' && link.value.unavailable
					? undefined
					: reader.reference(output, 'member');
			if (member) {
				if (members.has(member) || reader.value(member, 'str', 'key') !== logical)
					throw Error('Invalid authored output ' + logical);
				members.add(member);
			}
			return { handle: output, key: logical, ...(member ? { member } : {}) };
		});
		return { handle: row, invocation: key, ...(parent ? { parent } : {}), outputs };
	});
}

export function readOrigins(reader: CaptureReader, only?: Handle): readonly CapturedOrigin[] {
	const origins = readOriginMembership(reader);
	const keys = new Map(origins.map(({ handle, invocation }) => [handle, invocation]));
	return origins
		.filter(({ handle }) => !only || handle === only)
		.map(({ handle: row, invocation, parent: parentHandle, outputs }) => {
			const parent = parentHandle && keys.get(parentHandle);
			const members = new Map<LogicalKey, Handle[]>();
			for (const { key, member } of outputs) {
				if (!member) continue;
				const group = members.get(key) ?? [];
				group.push(member);
				members.set(key, group);
			}
			const argumentsByKey = new Set<string>();
			const children: ChildBinding[] = [];
			const childInputs = new Set<string>();
			const args = reader.rows(row, 'arguments').flatMap((item) => {
				const authored = reader.value(item, 'str', 'key');
				if (authored.startsWith('child:')) {
					const input = localId(reader.value(item, 'str', 'child_input'));
					const choice = reader.value(item, 'str', 'child_choice');
					if (
						authored !== 'child:' + input ||
						childInputs.has(input) ||
						!/^[0-9a-f]{64}$/.test(choice)
					)
						throw Error('Invalid authored child provider choice');
					childInputs.add(input);
					children.push({ input, choice });
					return [];
				}
				const key = localId(authored);
				if (argumentsByKey.has(key)) throw Error('Duplicate authored argument ' + key);
				argumentsByKey.add(key);
				const input = readInput(reader, item);
				checkInputValue(input, key, 'argument');
				return [{ key, input }];
			});
			const removed = new Set<LogicalKey>();
			for (const item of reader.rows(row, 'removed')) {
				const key = parseLogicalKey(reader.value(item, 'str', 'key'));
				if (key.split('/')[0] !== invocation)
					throw Error('Removed member belongs to a different origin ' + key);
				removed.add(key);
			}
			for (const { key } of outputs) {
				if (!members.has(key)) removed.add(key);
			}
			const hasPlacement = reader
				.fields(row)
				.some(
					({ at, value }) =>
						at.fields.length === 1 &&
						at.fields[0] === 'has_placement' &&
						value.kind === 'bool' &&
						value.value
				);
			const detail = hasPlacement ? reader.value(row, 'enum', 'detail') : undefined;
			const placement: CapturedOrigin['placement'] =
				detail === 'draft' || detail === 'standard' || detail === 'fine'
					? {
							detail,
							attachment: {
								position: reader.value(row, 'vec3', 'attachment_position'),
								rotation: reader.value(row, 'vec3', 'attachment_rotation')
							}
						}
					: undefined;
			const fingerprint = reader
				.fields(row)
				.find(
					({ at }) => at.fields.length === 1 && at.fields[0] === 'generated_fingerprint'
				)?.value;
			const generatedFingerprint =
				fingerprint?.kind === 'str' && /^[0-9a-f]{64}$/.test(fingerprint.value)
					? fingerprint.value
					: undefined;
			return {
				handle: row,
				invocation,
				...(parent ? { parent } : {}),
				provider: {
					implementation: reader.value(row, 'str', 'implementation'),
					version: reader.value(row, 'str', 'version'),
					contract: reader.value(row, 'str', 'contract'),
					minor: reader.value(row, 'int', 'minor'),
					revision: reader.value(row, 'str', 'revision')
				},
				seed: reader.value(row, 'int', 'seed') >>> 0,
				...(generatedFingerprint ? { generatedFingerprint } : {}),
				...(placement ? { placement } : {}),
				...(children.length ? { children } : {}),
				buildRevision: reader.value(row, 'int', 'build_revision'),
				arguments: args,
				outputs: [...members.keys()],
				members,
				removed: [...removed]
			};
		});
}
