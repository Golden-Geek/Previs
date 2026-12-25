import {
	localId,
	logicalKey,
	memberSeed,
	type Handle,
	type Invocation,
	type LogicalKey
} from '../identity.ts';
import type { CapturedLink } from '../index.ts';
import type { LocalRow, Vec3 } from '../types.ts';
import { geometry, material, surface, transform } from './parts.ts';
import type { readScene } from './read-scene.ts';

export const constructionTools = [
	{ id: 'sweep-pivots', label: 'Sweep through pivots' },
	{ id: 'repeat-surface', label: 'Repeat surface at pivots' }
] as const;

type Tool = (typeof constructionTools)[number];
type Scene = ReturnType<typeof readScene>;
export const maxSpans = 8;
const thickness = 0.18;
const crossSection: Vec3 = [thickness, thickness, thickness];
const degrees = 180 / Math.PI;
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function sweep(points: readonly Vec3[]): LocalRow[] {
	const profile = localId('profile');
	const paint = localId('paint');
	const elbow = localId('elbow');
	const rows = [
		geometry(profile, 'Straight profile', { kind: 'box' }, crossSection),
		material(paint, 'Sweep material')
	];
	if (points.length > 2)
		rows.push(geometry(elbow, 'Elbow profile', { kind: 'sphere' }, crossSection));
	for (let i = 1; i < points.length; i++) {
		const start = points[i - 1]!;
		const end = points[i]!;
		const [x, y, z] = minus(end, start);
		const length = Math.hypot(x, y, z);
		if (!Number.isFinite(length) || length < 1e-6)
			throw Error('Consecutive sweep pivots must be distinct.');
		const id = localId('span-' + i);
		const label = 'Beam ' + i;
		rows.push(
			transform(id, label, {
				parent: localId('root'),
				position: [start[0] + x * 0.5, start[1] + y * 0.5, start[2] + z * 0.5],
				rotation: [-Math.atan2(y, Math.hypot(x, z)) * degrees, Math.atan2(x, z) * degrees, 0]
			}),
			surface('span-surface-' + i, label + ' surface', {
				entity: id,
				geometry: profile,
				material: paint,
				dimensions: [thickness, thickness, length]
			})
		);
		if (i < points.length - 1) {
			const joint = localId('elbow-' + i);
			rows.push(
				transform(joint, 'Elbow ' + i, { parent: localId('root'), position: end }),
				surface('elbow-surface-' + i, 'Elbow surface ' + i, {
					entity: joint,
					geometry: elbow,
					material: paint,
					dimensions: crossSection
				})
			);
		}
	}
	return rows;
}

function repeat(
	scene: Scene,
	owner: Handle,
	points: readonly Vec3[],
	placement: Invocation,
	links: Map<LogicalKey, CapturedLink>
): LocalRow[] {
	const { reader, records, basis } = scene;
	const owned = (records.get('surface') ?? []).filter((row) =>
		reader
			.fields(row)
			.some(
				({ at, value }) =>
					at.fields.length === 1 &&
					at.fields[0] === 'entity' &&
					value.kind === 'reference' &&
					!value.unavailable &&
					value.target?.handle === owner &&
					value.target.fields.length === 0
			)
	);
	if (owned.length > 1) throw Error('The prototype must own one surface.');
	const profile = localId('repeat-profile');
	const paint = localId('repeat-paint');
	const prototype = localId('repeat-prototype');
	links.set(logicalKey(placement, prototype), { kind: 'entity', handle: owner });
	const rows: LocalRow[] = [];
	let dimensions: Vec3;
	let flags = { visible: true, castsShadow: true, receivesShadow: true };
	let enabled = true;
	const original = owned[0];
	if (original) {
		const shape = reader.reference(original, 'geometry');
		const color = reader.reference(original, 'material');
		if (
			!shape ||
			!records.get('geometry')?.includes(shape) ||
			!color ||
			!records.get('material')?.includes(color)
		)
			throw Error('The prototype needs geometry and material in this scene.');
		links.set(logicalKey(placement, profile), { kind: 'geometry', handle: shape });
		links.set(logicalKey(placement, paint), { kind: 'material', handle: color });
		dimensions = reader.value(original, 'vec3', 'dimensions');
		flags = {
			visible: reader.value(original, 'bool', 'visible'),
			castsShadow: reader.value(original, 'bool', 'casts_shadow'),
			receivesShadow: reader.value(original, 'bool', 'receives_shadow')
		};
		enabled = reader.item(original).enabled;
	} else {
		if (!reader.value(owner, 'bool', 'draw', 'enabled'))
			throw Error('Select a drawable prototype first.');
		dimensions = reader.value(owner, 'vec3', 'draw', 'size');
		rows.push(
			geometry(
				profile,
				'Repeated box geometry',
				{ kind: 'box' },
				dimensions,
				reader.value(owner, 'vec3', 'draw', 'center')
			),
			material(paint, 'Repeated box material', reader.value(owner, 'color', 'draw', 'color'))
		);
	}
	const frame = {
		parent: localId('root'),
		pivot: reader.value(owner, 'vec3', 'pivot'),
		rotation: reader.value(owner, 'vec3', 'rotation'),
		scale: reader.value(owner, 'float', 'scale')
	};
	const members = points.map((position, index) => {
		const entity = localId('part-' + (index + 1));
		const label = 'Repeat ' + (index + 1);
		rows.push(
			transform(entity, label, { ...frame, position }, reader.item(owner).enabled),
			surface(
				'repeat-surface-' + (index + 1),
				label + ' surface',
				{ entity, geometry: profile, material: paint, dimensions },
				flags,
				enabled
			)
		);
		return { key: entity, entity, overrides: [] };
	});
	const id = localId('instances');
	rows.push({
		id,
		kind: 'group',
		label: 'Repeated surfaces',
		enabled: true,
		prototype,
		seed: memberSeed(basis.seed, logicalKey(placement, id)),
		layout: { kind: 'path', points },
		members
	});
	return rows;
}

export function construction(
	tool: Tool,
	scene: Scene,
	selection: readonly Handle[],
	placement: Invocation
) {
	const { reader, records } = scene;
	const selected = [...new Set(selection)];
	const repeating = tool.id === 'repeat-surface';
	const min = repeating ? 3 : 2;
	const entities = new Set(records.get('entity'));
	if (
		selected.length < min ||
		selected.length > maxSpans + 1 ||
		selected.some((row) => !entities.has(row))
	)
		throw Error(
			repeating
				? 'Select a prototype followed by two to eight pivots.'
				: 'Select two to nine pivots in path order.'
		);
	const parent = reader.reference(selected[0]!, 'parent');
	if (
		(parent && !entities.has(parent)) ||
		selected.some((row) => reader.reference(row, 'parent') !== parent)
	)
		throw Error('Select transforms with the same attachment parent.');
	const path = selected
		.slice(repeating ? 1 : 0)
		.map((row) => reader.value(row, 'vec3', 'position'));
	const origin = path[0]!;
	const points = path.map((point) => minus(point, origin));
	const links = new Map<LogicalKey, CapturedLink>();
	const parentAlias = localId('attachment-parent');
	if (parent) links.set(logicalKey(placement, parentAlias), { kind: 'entity', handle: parent });
	const label = repeating ? 'Repeat assembly' : points.length === 2 ? 'Beam' : 'Sweep assembly';
	const root = transform('root', label, {
		position: origin,
		...(parent ? { parent: parentAlias } : {})
	});
	const parts = repeating ? repeat(scene, selected[0]!, points, placement, links) : sweep(points);
	return { rows: [root, ...parts], links };
}
