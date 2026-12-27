import type { Address, Change, Literal, Proposal } from './changes.ts';
import { appendMotionLayers, type MotionClip } from './diff.ts';
import { invocation, localId, logicalKey, type Handle } from './identity.ts';
import type { PlanningIntent } from './planning.ts';
import type { CapturedMember, Color, CompositionSnapshot, Vec3 } from './types.ts';

const paths = {
	position: ['position'],
	rotation: ['rotation'],
	pivot: ['pivot'],
	scale: ['scale'],
	'geometry-size': ['size'],
	'material-color': ['color'],
	'background-top': ['world', 'background', 'top'],
	'background-bottom': ['world', 'background', 'bottom'],
	'background-enabled': ['world', 'background', 'enabled'],
	'ground-height': ['world', 'ground', 'height'],
	'ground-enabled': ['world', 'ground', 'enabled'],
	'ground-color': ['world', 'ground', 'color'],
	'fog-density': ['world', 'fog', 'density'],
	'fog-enabled': ['world', 'fog', 'enabled'],
	'fog-color': ['world', 'fog', 'color'],
	'camera-eye': ['camera', 'eye'],
	'camera-aim': ['camera', 'target'],
	'camera-fov': ['camera', 'fov'],
	'rig-fov': ['fov_y_deg'],
	'shot-margin': ['margin'],
	'shot-framing': ['framing']
} as const;
export const shotFramings = ['fixed', 'focus', 'follow', 'orbit'] as const;
type Field = keyof typeof paths;
type Value =
	| { type: 'vector'; value: Vec3 }
	| { type: 'number'; value: number }
	| { type: 'color'; value: Color }
	| { type: 'enabled'; value: boolean }
	| { type: 'framing'; value: (typeof shotFramings)[number] };
type MotionEnd = { type: 'vector'; value: Vec3 } | { type: 'number'; value: number };
type Edit =
	| { action: 'set'; field: Field; value: Value }
	| { action: 'attach'; parent: string }
	| { action: 'detach' }
	| { action: 'remove' }
	| { action: 'track-endpoint'; end: 'from' | 'to'; value: MotionEnd }
	| {
			action: 'add-track';
			label: string;
			property: 'position' | 'rotation';
			startS: number;
			endS: number;
			from: Vec3;
			to: Vec3;
	  };

export type Revision = { kind: 'revision'; key: string; target: string; edit: Edit };
type ModelSet = {
	[Kind in Value['type']]: {
		action: `set-${Kind}`;
		field: Field;
		value: Extract<Value, { type: Kind }>['value'];
	};
}[Value['type']];
export type ModelRevision = Omit<Revision, 'edit'> & {
	edit: Exclude<Edit, { action: 'set' | 'track-endpoint' }> | ModelSet;
};
export type RevisionReference = { alias: string; row: CapturedMember; editable: boolean };
export type TrackFormat = { channel: 'rotation' | 'vector' | 'number'; unit: string };

const settingKind: Record<Field, [CapturedMember['kind'] | 'scene', Value['type']]> = {
	position: ['entity', 'vector'],
	rotation: ['entity', 'vector'],
	pivot: ['entity', 'vector'],
	scale: ['entity', 'number'],
	'geometry-size': ['geometry', 'vector'],
	'material-color': ['material', 'color'],
	'background-top': ['scene', 'color'],
	'background-bottom': ['scene', 'color'],
	'background-enabled': ['scene', 'enabled'],
	'ground-height': ['scene', 'number'],
	'ground-enabled': ['scene', 'enabled'],
	'ground-color': ['scene', 'color'],
	'fog-density': ['scene', 'number'],
	'fog-enabled': ['scene', 'enabled'],
	'fog-color': ['scene', 'color'],
	'camera-eye': ['scene', 'vector'],
	'camera-aim': ['scene', 'vector'],
	'camera-fov': ['scene', 'number'],
	'rig-fov': ['camera', 'number'],
	'shot-margin': ['shot', 'number'],
	'shot-framing': ['shot', 'framing']
};
const metres = new Set<Field>([
	'position',
	'pivot',
	'geometry-size',
	'ground-height',
	'camera-eye',
	'camera-aim'
]);
const outputCameraFields: Field[] = ['camera-eye', 'camera-aim', 'camera-fov'];
const shotFields = new Set<Field>([
	...outputCameraFields,
	'rig-fov',
	'shot-margin',
	'shot-framing'
]);

export function modelFields(kind: Value['type'], shotOnly: boolean): Field[] {
	return (Object.keys(settingKind) as Field[]).filter(
		(field) =>
			settingKind[field][1] === kind &&
			!outputCameraFields.includes(field) &&
			(!shotOnly || shotFields.has(field))
	);
}

export function normalizeModelRevision(revision: ModelRevision): Revision {
	const { edit } = revision;
	let value: Value;
	switch (edit.action) {
		case 'set-number':
			value = { type: 'number', value: edit.value };
			break;
		case 'set-vector':
			value = { type: 'vector', value: edit.value };
			break;
		case 'set-color':
			value = { type: 'color', value: edit.value };
			break;
		case 'set-enabled':
			value = { type: 'enabled', value: edit.value };
			break;
		case 'set-framing':
			value = { type: 'framing', value: edit.value };
			break;
		default:
			return { ...revision, edit };
	}
	return { ...revision, edit: { action: 'set', field: edit.field, value } };
}

const bounded: Partial<Record<Field, readonly [number, number]>> = {
	scale: [0.001, 100],
	'geometry-size': [0.001, 1e6],
	'fog-density': [0, 1e6],
	'camera-fov': [1, 175],
	'rig-fov': [1, 175],
	'shot-margin': [0, 0.45]
};

function scaled(vector: Vec3, unit: number): Vec3 {
	return [vector[0] / unit, vector[1] / unit, vector[2] / unit];
}

function address(handle: Handle, ...fields: string[]): Address {
	return { handle, fields: fields.map(localId) };
}

function literal(value: Value, unit: number): Literal {
	switch (value.type) {
		case 'number':
			return { kind: 'float', value: value.value / unit };
		case 'vector':
			return { kind: 'vec3', value: scaled(value.value, unit) };
		case 'color':
			return { kind: 'color', value: value.value };
		case 'enabled':
			return { kind: 'bool', value: value.value };
		case 'framing':
			return { kind: 'enum', value: value.value };
	}
}

function fieldEdit(
	at: Handle,
	role: CapturedMember['kind'] | 'scene',
	field: Field,
	value: Value,
	unit: number
): Extract<Change, { kind: 'set' }> {
	const entry = settingKind[field];
	if (!entry || entry[0] !== role || entry[1] !== value.type)
		throw Error('Choose a declared field and matching value type for that revision target.');
	const range = bounded[field];
	const lanes =
		value.type === 'vector' ? value.value : value.type === 'number' ? [value.value] : [];
	if (range && lanes.some((lane) => lane < range[0] || lane > range[1]))
		throw Error('The requested field value is outside its authored range.');
	return {
		kind: 'set',
		at: address(at, ...paths[field]),
		value: literal(value, metres.has(field) ? unit : 1)
	};
}

type Capture = CompositionSnapshot & { settings: Handle };
type Options = {
	scope: PlanningIntent['scope'];
	still: boolean;
	refs: readonly RevisionReference[];
	trackFormats: readonly (TrackFormat & { alias: string })[];
	capture: Capture;
	occupied: readonly Handle[];
	metresPerUnit: number;
	prefix: string;
};

export function compileRevisions(operations: readonly Revision[], options: Options): Proposal {
	const {
		capture,
		refs,
		trackFormats,
		scope,
		still,
		prefix,
		occupied,
		metresPerUnit: unit
	} = options;
	const { rows, settings, fps, durationS } = capture;
	const byAlias = new Map(refs.map((ref) => [ref.alias, ref]));
	const formats = new Map(trackFormats.map((format) => [format.alias, format]));
	const changes: Change[] = [];
	const clips: MotionClip[] = [];
	const added: { target: Handle; property: string; startS: number; endS: number }[] = [];
	const moved = new Map<Handle, Handle | undefined>();
	const originalParents = new Map(
		rows.flatMap((row) => (row.kind === 'entity' ? [[row.handle, row.parent] as const] : []))
	);
	const parents = new Map(originalParents);
	const writes = new Set<string>();
	const removed = new Set<Handle>();
	const touched = new Set<Handle>();
	const push = (change: Extract<Change, { kind: 'set' | 'reference' }>) => {
		const key = [change.at.handle, ...change.at.fields].join('/');
		if (writes.has(key)) throw Error('A revision assigns the same authored field twice.');
		writes.add(key);
		touched.add(change.at.handle);
		changes.push(change);
	};
	for (const { key, target, edit } of operations) {
		if (scope === 'revise-shot' && (edit.action !== 'set' || !shotFields.has(edit.field)))
			throw Error('The revise-shot scope only changes shot or camera fields.');
		const ref = byAlias.get(target);
		if (target !== 'scene' && !ref?.editable)
			throw Error('Choose an editable alias from this scene capture.');
		const row = ref?.row;
		if (edit.action === 'set') {
			push(fieldEdit(row?.handle ?? settings, row?.kind ?? 'scene', edit.field, edit.value, unit));
		} else if (!row) {
			throw Error('Choose a captured row for that revision.');
		} else if (edit.action === 'remove') {
			if (removed.has(row.handle)) throw Error('A revision removes the same authored row twice.');
			removed.add(row.handle);
		} else if (edit.action === 'attach' || edit.action === 'detach') {
			if (row.kind !== 'entity') throw Error('Only entity parents can be attached or detached.');
			const parent = edit.action === 'attach' ? byAlias.get(edit.parent)?.row : undefined;
			if (edit.action === 'attach' && parent?.kind !== 'entity')
				throw Error('Choose a captured entity as the attachment parent.');
			if (moved.has(row.handle)) throw Error('A revision changes the same parent twice.');
			if (parent) touched.add(parent.handle);
			touched.add(row.handle);
			moved.set(row.handle, parent?.handle);
			parents.set(row.handle, parent?.handle);
		} else if (edit.action === 'track-endpoint') {
			const format = formats.get(target);
			if (
				still ||
				row.kind !== 'track' ||
				!format ||
				edit.value.type !== (format.channel === 'number' ? 'number' : 'vector')
			)
				throw Error('Choose a captured motion track and match its endpoint value type.');
			push({
				kind: 'set',
				at: address(row.handle, edit.end + (format.channel === 'number' ? '_number' : '_vector')),
				value: literal(edit.value, format.unit === 'm' ? unit : 1)
			});
		} else {
			if (still || row.kind !== 'entity')
				throw Error('Add motion to a captured entity in a moving scene.');
			const startFrame = Math.round(edit.startS * fps);
			const endFrame = Math.round(edit.endS * fps);
			const startS = startFrame / fps;
			const endS = endFrame / fps;
			const interval = { startS, endS };
			if (startFrame < 0 || endFrame <= startFrame || endS > durationS)
				throw Error('The motion must span at least a frame inside the scene timeline.');
			const overlaps = (other: { startS: number; endS: number }) =>
				other.startS < endS && other.endS > startS;
			if (
				rows.some(
					(other) =>
						other.kind === 'track' &&
						other.target.role === 'row' &&
						other.target.entity === row.handle &&
						other.property === edit.property &&
						overlaps(other.interval)
				) ||
				added.some(
					(other) =>
						other.target === row.handle && other.property === edit.property && overlaps(other)
				)
			)
				throw Error(
					'The new track overlaps existing motion. Revise the existing track endpoint instead.'
				);
			added.push({ target: row.handle, property: edit.property, ...interval });
			touched.add(row.handle);
			const linear = edit.property === 'position';
			const label = edit.label.trim();
			if (!label) throw Error('Name the new motion track.');
			clips.push({
				label,
				startFrame,
				endFrame,
				tracks: [
					{
						kind: 'track',
						key: logicalKey(invocation(prefix + 'motion'), localId(key)),
						label,
						interval,
						target: { role: 'row', entity: row.handle },
						property: localId(edit.property),
						space: 'local',
						blend: 'override',
						loop: false,
						...(linear
							? ({ channel: 'vector', unit: 'm', interpolation: 'linear' } as const)
							: ({ channel: 'rotation', unit: 'deg', interpolation: 'angular' } as const)),
						keys: [
							{ timeS: startS, value: linear ? scaled(edit.from, unit) : edit.from },
							{ timeS: endS, value: linear ? scaled(edit.to, unit) : edit.to }
						]
					}
				]
			});
		}
	}
	if ([...removed].some((row) => touched.has(row)))
		throw Error(
			'A revision both removes and modifies a row or uses it as an attachment or motion target.'
		);
	function depth(row: Handle, tree: ReadonlyMap<Handle, Handle | undefined>) {
		const visited = new Set<Handle>([row]);
		for (let next = tree.get(row); next; next = tree.get(next)) {
			if (visited.has(next)) throw Error('The requested attachment creates a parent cycle.');
			visited.add(next);
		}
		return visited.size;
	}
	const orderedMoves = [...moved]
		.map(([row, parent]) => ({ row, parent, depth: depth(row, parents) }))
		.sort((a, b) => a.depth - b.depth);
	const currentParents = new Map(originalParents);
	for (const { row, parent } of orderedMoves) {
		if (currentParents.get(row) === parent) continue;
		let after: Handle | undefined;
		for (const [sibling, owner] of currentParents) {
			if (sibling !== row && owner === parent) after = sibling;
		}
		changes.push({
			kind: 'move',
			handle: row,
			parent: parent ? address(parent) : address(settings, 'entities'),
			...(after ? { after } : {})
		});
		currentParents.delete(row);
		currentParents.set(row, parent);
	}
	for (const [row, parent] of parents) {
		if (parent && removed.has(parent) && !removed.has(row))
			throw Error('Move the remaining children before removing their parent.');
	}
	const orderedRemovals = [...removed]
		.map((row) => ({ row, depth: depth(row, parents) }))
		.sort((a, b) => b.depth - a.depth);
	for (const { row } of orderedRemovals) changes.push({ kind: 'delete', handle: row });
	const motion = clips.length
		? appendMotionLayers([{ label: 'Revised motion', clips }], occupied)
		: undefined;
	return { ...motion, changes: [...changes, ...(motion?.changes ?? [])] };
}
