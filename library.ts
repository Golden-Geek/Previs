import type { Proposal } from './generation.ts';

// The first four indices are part of the persisted 0.1 stage.
export const shapes = [
	'box',
	'sphere',
	'cylinder',
	'cone',
	'ring',
	'terrain',
	'pine',
	'rock',
	'cloud',
	'bird',
	'traveler'
];
type Subject = Proposal['objects'][number];
type Move = Proposal['actions'][number];
type Recipe = { shape: string; count: number; spread: number[] };
const sets = new Map<string, Recipe>([
	['grove', { shape: 'pine', count: 9, spread: [7, 0, 5] }],
	['flock', { shape: 'bird', count: 7, spread: [8, 3, 4] }],
	['cloudbank', { shape: 'cloud', count: 5, spread: [4, 0.65, 3] }],
	['ridge', { shape: 'terrain', count: 5, spread: [3, 0, 0.65] }]
]);
export const lamps = ['omni', 'spot', 'directional'];
export const shapeNames = [...shapes, 'mesh', ...lamps];
export const vocabulary = [...shapes, ...sets.keys(), ...lamps];
export const photometry = ['power', 'reach', 'cone', 'softness'] as const;
export function lightField(shape: string, field: string) {
	if (field === 'power') return lamps.includes(shape);
	if (field === 'reach') return shape === 'omni' || shape === 'spot';
	return (field === 'cone' || field === 'softness') && shape === 'spot';
}
export function acceptsField(shape: string, field: string) {
	if (photometry.some((k) => k === field)) return lightField(shape, field);
	if (!lamps.includes(shape)) return true;
	return (
		field === 'color' ||
		(field === 'position' && shape !== 'directional') ||
		(field === 'rotation' && shape !== 'omni')
	);
}
export const lightHelp =
	'Lights use object shapes omni, spot or directional. Supply position, rotation, size [0.35,0.35,0.35] and linear RGB color. Aim local +Z, rotation [-90,0,0] points down. Scalar controls: power 0..1000 (brightness at 1 m or constant for directional), reach 0.1..1000 m (omni/spot), cone 1..175 full degrees and softness 0..1 (spot only).';
export const surface = ['emission', 'roughness'];
export const environment = ['sky', 'horizon', 'floor', 'tint', 'sun', 'intensity', 'grid'];
export const channels = [
	'position',
	'passing',
	'rotation',
	'size',
	'color',
	...surface,
	...photometry,
	...environment,
	'roll'
];
export const worldField = (channel: string) => (channel === 'tint' ? 'sun_tint' : channel);
export const colorFields = ['sky', 'horizon', 'floor', 'tint'];
const scalarTracks = [
	'fov',
	'roll',
	'grid',
	'cycle',
	'intensity',
	'emission',
	'power',
	'reach',
	'cone',
	'softness',
	'roughness'
];
export function trackEndpointKind(property: string) {
	const key = property.toLowerCase();
	if (key === 'color' || colorFields.includes(key)) return 'color';
	return scalarTracks.includes(key) ? 'scalar' : 'vector';
}
export const scalarLimits = new Map<string, [number, number]>([
	['intensity', [0, 10]],
	['power', [0, 1000]],
	['reach', [0.1, 1000]],
	['cone', [1, 175]],
	['softness', [0, 1]],
	['grid', [0, 1]],
	['emission', [0, 10]],
	['roughness', [0.04, 1]],
	['roll', [-360, 360]]
]);

// Derive a stream for each id. Reordering objects and repairing unrelated
// shots must never change the placement of an existing group.
function stream(seed: number, id: string) {
	let state = seed | 0;
	for (const ch of id) state = Math.imul(state ^ ch.charCodeAt(0), 16777619);
	return () => {
		state = (state + 0x9e3779b9) | 0;
		let x = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
		x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
		return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
	};
}

export function instanceCount(shape: string) {
	return sets.get(shape)?.count ?? 1;
}
export function instanceId(id: string, i: number) {
	return i ? id.slice(0, 29) + '_' + (i + 1) : id;
}

export function distribute(obj: Subject, seed: number) {
	const spec = sets.get(obj.shape);
	const random = stream(seed, obj.id);
	const shape = spec?.shape ?? obj.shape;
	return Array.from({ length: spec?.count ?? 1 }, (_, i) => {
		const scatter = (n: number) => n * (random() - 0.5);
		const offset = [0, 0, 0];
		let scale = 1;
		if (spec && i) {
			// Stratify the horizontal extent, leaving the named object at its center.
			const side = i % 2 ? -1 : 1;
			const rank = Math.ceil(i / 2);
			const [sx, sy, sz] = spec.spread;
			offset[0] = (obj.size[0] * sx * side * (rank + scatter(0.55))) / spec.count;
			offset[1] = obj.size[1] * scatter(sy);
			offset[2] = obj.size[2] * (scatter(sz) + (shape === 'bird' ? rank * 0.45 : 0));
			scale = 1 + scatter(shape === 'bird' ? 0.24 : 0.56);
			if (shape === 'pine' || shape === 'terrain') offset[1] += ((scale - 1) * obj.size[1]) / 2;
		}
		const transform = (values: readonly number[], channel: string) =>
			values.map((n, k) => {
				if (channel === 'position') return n + offset[k];
				if (channel === 'size') return n * scale;
				return n;
			});
		const position = transform(obj.position, 'position');
		const size = transform(obj.size, 'size');
		const phase = shape === 'bird' ? random() : 0;
		return {
			id: instanceId(obj.id, i),
			shape,
			position,
			size,
			phase,
			group: spec ? obj.id : undefined,
			variant: Math.floor(random() * 65536),
			move: (a: Move) => ({
				...a,
				from: transform(a.from, a.channel),
				to: transform(a.to, a.channel)
			})
		};
	});
}

export type Distribution = ReturnType<typeof distribute>[];
export function expansionIssues(plan: Proposal, seed: number, output?: Distribution) {
	const ids = new Set<string>();
	let count = plan.actions.filter((a) => a.target === 'world' || a.target === 'camera').length;
	for (const [index, obj] of plan.objects.entries()) {
		const actions = plan.actions.filter((a) => a.target === obj.id);
		if (!vocabulary.includes(obj.shape) && !(obj.shape === 'mesh' && obj.vertices && obj.faces))
			return ['objects[' + index + '] has an unsupported shape.'];
		const copies = instanceCount(obj.shape);
		count += copies * actions.length;
		if (ids.size + copies > 64 || count > 96)
			return ['Reduce the number of groups. The expanded scene allows 64 objects and 96 actions.'];
		const instances = distribute(obj, seed);
		output?.push(instances);
		for (const instance of instances) {
			if (ids.has(instance.id))
				return ['Expanded object IDs collide. Rename objects[' + index + '] or its group.'];
			ids.add(instance.id);
			if (!instance.group) continue;
			const outside = (values: readonly number[], channel: string) =>
				values.some((n) => (channel === 'size' ? n < 0.01 || n > 500 : Math.abs(n) > 1000));
			if (
				outside(instance.position, 'position') ||
				outside(instance.size, 'size') ||
				actions.some((a) => {
					const { from, to } = instance.move(a);
					return outside(from, a.channel) || outside(to, a.channel);
				})
			)
				return [
					'objects[' + index + '] spreads outside the stage bounds. Reduce size or move the group.'
				];
		}
	}
	return [];
}

// Distance and phase use the same Golden Progress curve. Stretching a
// walk changes its speed while retaining the length of a planted step.
export function locomotion(shape: string, size: number[], from: number[], to: number[]) {
	const dx = to[0] - from[0],
		dz = to[2] - from[2];
	const distance = Math.hypot(dx, dz);
	const length = shape === 'bird' ? size[2] * 1.6 : size[1] * 0.72;
	return { heading: (Math.atan2(dz, dx) * 180) / Math.PI, cycles: distance / length };
}
