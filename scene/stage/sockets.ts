import type { Address, Change, Proposal } from '../changes.ts';
import { handle, localId, logicalKey, type Handle, type Invocation } from '../identity.ts';
import type { Vec3 } from '../types.ts';
import type { readScene } from './read-scene.ts';

export const socketTools = [
	{ id: 'add-socket', label: 'Add socket' },
	{ id: 'attach-to-socket', label: 'Attach to socket' }
] as const;

type Tool = (typeof socketTools)[number]['id'] | 'socket-from-record';
const zero: Vec3 = [0, 0, 0];
const at = (handle: Handle, ...fields: string[]): Address => ({
	handle,
	fields: fields.map(localId)
});
const vector = (row: Handle, field: string, value: Vec3): Change => ({
	kind: 'set',
	at: at(row, field),
	value: { kind: 'vec3', value }
});
const parent = (row: Handle, target: Handle): Change => ({
	kind: 'reference',
	at: at(row, 'parent'),
	target: at(target)
});

export function socketAction(
	tool: Tool,
	{ reader, records, occupied }: ReturnType<typeof readScene>,
	selection: readonly Handle[],
	placement: Invocation
): Proposal {
	const selected = [...new Set(selection)];
	const entities = new Set(records.get('entity'));
	if (tool === 'attach-to-socket') {
		const [socket, part] = selected;
		if (selected.length !== 2 || !socket || !part || !entities.has(socket) || !entities.has(part))
			throw Error('Select a socket frame first, then the part to attach.');
		const flag = reader
			.fields(socket)
			.find(({ at }) => at.fields.length === 1 && at.fields[0] === 'socket_frame');
		if (flag?.value.kind !== 'bool' || !flag.value.value)
			throw Error('Select a socket frame first, then the part to attach.');
		const visited = new Set<Handle>();
		for (let row: Handle | undefined = socket; row; row = reader.reference(row, 'parent')) {
			if (row === part || visited.has(row)) throw Error('This attachment would create a cycle.');
			visited.add(row);
		}
		return {
			changes: [
				parent(part, socket),
				vector(part, 'position', zero),
				vector(part, 'rotation', zero)
			]
		};
	}

	const [source] = selected;
	if (selected.length !== 1 || !source) throw Error('Select one transform or socket record.');
	let owner: Handle;
	let position: Vec3;
	let rotation = zero;
	let label = 'Socket';
	if (tool === 'socket-from-record' || records.get('socket')?.includes(source)) {
		if (!records.get('socket')?.includes(source)) throw Error('Select one socket record.');
		const linked = reader.reference(source, 'owner');
		if (!linked || !entities.has(linked)) throw Error('The socket needs an owner in this scene.');
		owner = linked;
		position = reader.value(source, 'vec3', 'position');
		rotation = reader.value(source, 'vec3', 'rotation');
		label = reader.item(source).label;
	} else {
		if (!entities.has(source)) throw Error('Select one transform.');
		owner = source;
		position = reader.value(source, 'vec3', 'pivot');
	}

	const taken = new Set(occupied);
	let index = 1;
	while (taken.has(handle('socket' + index))) index++;
	const socket = handle('socket' + index);
	return {
		changes: [
			{
				kind: 'create',
				handle: socket,
				parent: at(reader.settings, 'entities'),
				branch: 'row',
				label
			},
			{
				kind: 'set',
				at: at(socket, 'key'),
				value: { kind: 'str', value: logicalKey(placement, localId('socket')) }
			},
			{ kind: 'set', at: at(socket, 'socket_frame'), value: { kind: 'bool', value: true } },
			parent(socket, owner),
			vector(socket, 'position', position),
			vector(socket, 'rotation', rotation)
		]
	};
}
