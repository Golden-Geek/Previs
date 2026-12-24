import { invocation, localId, parseLogicalKey, type Handle, type LogicalKey } from '../identity.ts';
import { checkInputValue } from '../origins.ts';
import { readCapturedInput } from '../read.ts';
import type { Origin } from '../types.ts';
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

export function readOrigins(reader: CaptureReader): readonly CapturedOrigin[] {
	const rows = reader.rows(reader.settings, 'origins');
	const keys = new Map(rows.map((row) => [row, invocation(reader.value(row, 'str', 'key'))]));
	if (new Set(keys.values()).size !== rows.length) throw Error('Duplicate authored origin key');
	return rows.map((row) => {
		const parentHandle = reader.reference(row, 'parent');
		const parent = parentHandle && keys.get(parentHandle);
		if (parentHandle && !parent) throw Error('Origin parent is outside the scene');
		const members = new Map<LogicalKey, Handle[]>();
		const handles = new Set<Handle>();
		for (const output of reader.rows(row, 'outputs')) {
			const key = parseLogicalKey(reader.value(output, 'str', 'key'));
			const member = reader.reference(output, 'member');
			if (!member || handles.has(member) || reader.value(member, 'str', 'key') !== key)
				throw Error('Invalid authored output ' + key);
			handles.add(member);
			const group = members.get(key) ?? [];
			group.push(member);
			members.set(key, group);
		}
		const argumentsByKey = new Set<string>();
		const args = reader.rows(row, 'arguments').map((item) => {
			const key = localId(reader.value(item, 'str', 'key'));
			if (argumentsByKey.has(key)) throw Error('Duplicate authored argument ' + key);
			argumentsByKey.add(key);
			const input = readInput(reader, item);
			checkInputValue(input, key, 'argument');
			return { key, input };
		});
		return {
			handle: row,
			invocation: keys.get(row)!,
			...(parent ? { parent } : {}),
			provider: {
				implementation: reader.value(row, 'str', 'implementation'),
				version: reader.value(row, 'str', 'version'),
				contract: reader.value(row, 'str', 'contract'),
				minor: reader.value(row, 'int', 'minor'),
				revision: reader.value(row, 'str', 'revision')
			},
			seed: reader.value(row, 'int', 'seed') >>> 0,
			buildRevision: reader.value(row, 'int', 'build_revision'),
			arguments: args,
			outputs: [...members.keys()],
			members,
			removed: reader
				.rows(row, 'removed')
				.map((item) => parseLogicalKey(reader.value(item, 'str', 'key')))
		};
	});
}
