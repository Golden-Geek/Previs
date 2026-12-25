import type { Change, Proposal } from '../changes.ts';
import { localId, type Handle } from '../identity.ts';
import type { readScene } from './read-scene.ts';

const axes = [
	[0, 'X'],
	[1, 'Y'],
	[2, 'Z']
] as const;
const modes = [
	{ id: 'align', label: 'Align' },
	{ id: 'distribute', label: 'Distribute' },
	{ id: 'mirror', label: 'Mirror positions on' }
] as const;

export const arrangementTools = modes.flatMap(({ id, label }) =>
	axes.map(([axis, name]) => ({
		id: id + '-' + name.toLowerCase(),
		label: label + ' ' + name,
		mode: id,
		axis
	}))
);

type Tool = (typeof arrangementTools)[number];
const position = [localId('position')];

export function arrange(
	tool: Tool,
	{ reader, records }: ReturnType<typeof readScene>,
	selection: readonly Handle[]
): Proposal {
	const selected = [...new Set(selection)];
	const required = tool.mode === 'distribute' ? 3 : 2;
	const entities = new Set(records.get('entity'));
	if (selected.length < required || selected.some((row) => !entities.has(row)))
		throw Error(`Select at least ${required} transforms.`);
	const parent = reader.reference(selected[0]!, 'parent');
	if (selected.some((row) => reader.reference(row, 'parent') !== parent))
		throw Error('Select transforms with the same attachment parent.');

	const { axis, mode } = tool;
	const rows = selected.map((row) => ({
		row,
		position: reader.value(row, 'vec3', 'position')
	}));
	const anchor = rows[0]!.position[axis];
	if (mode === 'distribute') rows.sort((a, b) => a.position[axis] - b.position[axis]);
	const minimum = rows[0]!.position[axis];
	const maximum = rows[rows.length - 1]!.position[axis];
	const changes: Change[] = [];
	rows.forEach(({ row, position: previous }, index) => {
		const coordinate = previous[axis];
		let next: number;
		switch (mode) {
			case 'align':
				next = anchor;
				break;
			case 'mirror':
				next = anchor + (anchor - coordinate);
				break;
			case 'distribute': {
				const t = index / (rows.length - 1);
				next = minimum === maximum ? minimum : (1 - t) * minimum + t * maximum;
				break;
			}
		}
		if (!Number.isFinite(next)) throw Error('The resulting position is out of range.');
		if (next === coordinate) return;
		const value: [number, number, number] = [...previous];
		value[axis] = next;
		changes.push({
			kind: 'set',
			at: { handle: row, fields: position },
			value: { kind: 'vec3', value }
		});
	});
	if (!changes.length) throw Error('The selected positions would stay the same.');
	return { changes };
}
