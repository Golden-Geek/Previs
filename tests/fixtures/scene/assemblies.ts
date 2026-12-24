import { invocation, localId as id, subjectId } from '../../../scene/identity.ts';
import type {
	Constraint,
	Intent,
	LocalRow,
	Plan,
	RecordData,
	Vec3,
	World
} from '../../../scene/types.ts';
import type { LocalId } from '../../../scene/identity.ts';

const zero: Vec3 = [0, 0, 0];
const interval = { startS: 0, endS: 4 };
export const world: World = {
	ground: { enabled: false, height: 0, color: [0.35, 0.3, 0.2, 1] },
	grid: { enabled: false, spacing: 1 },
	background: { kind: 'gradient', top: [0.01, 0.03, 0.08, 1], bottom: [0.15, 0.2, 0.3, 1] },
	fog: { enabled: false, color: [0.8, 0.8, 0.8, 1], density: 0.1 },
	horizon: false,
	shadows: true,
	lighting: { enabled: true, ambient: [0.8, 0.9, 1, 1], intensity: 1 },
	gravityDirection: [0, -1, 0]
};

const row = (key: string, label: string, data: RecordData<LocalId>): LocalRow => ({
	...data,
	id: id(key),
	label,
	enabled: true
});

function entity(
	key: string,
	label: string,
	position: Vec3 = zero,
	parent?: string,
	pivot: Vec3 = zero
) {
	return row(key, label, {
		kind: 'entity',
		position,
		rotation: zero,
		scale: 1,
		pivot,
		...(parent ? { parent: id(parent) } : {})
	});
}

function surface(key: string, dimensions: Vec3, geometry = 'block') {
	return row(key + '_skin', 'Surface', {
		kind: 'surface',
		entity: id(key),
		geometry: id(geometry),
		material: id('paint'),
		dimensions,
		visible: true,
		castsShadow: true,
		receivesShadow: true
	});
}

function joint(key: string, owner: string, child: string, position: Vec3, axis: Vec3) {
	return row(key, 'Pin', {
		kind: 'joint',
		owner: id(owner),
		child: id(child),
		position,
		rotation: zero,
		axis,
		minDeg: -100,
		maxDeg: 100
	});
}

function turn(key: string, from: Vec3, to: Vec3, startS = 0, endS = 4) {
	return row(key + '_turn', 'Rotation', {
		kind: 'track',
		target: { role: 'row', entity: id(key) },
		property: id('rotation'),
		space: 'local',
		channel: 'rotation',
		unit: 'deg',
		interpolation: 'angular',
		blend: 'override',
		loop: false,
		interval: { startS, endS },
		keys: [
			{ timeS: startS, value: from },
			{ timeS: endS, value: to }
		]
	});
}

const resources = [
	row('paint', 'Finish', {
		kind: 'material',
		color: [0.5, 0.65, 0.75, 1],
		roughness: 0.6,
		emission: 0
	}),
	row('block', 'Box', {
		kind: 'geometry',
		shape: { kind: 'box' },
		bounds: { center: zero, size: [1, 1, 1] }
	})
];

function example(
	brief: string,
	name: string | undefined,
	constraints: Constraint[],
	rows: LocalRow[]
) {
	const intent: Intent = {
		brief,
		scope: 'create',
		seed: 42,
		durationS: 4,
		selected: [],
		subjects: [{ id: subject, description: brief, ...(name ? { name } : {}) }],
		constraints
	};
	const plan: Plan = {
		scope: 'create',
		seed: intent.seed,
		durationS: intent.durationS,
		fps: 24,
		world,
		placements: [
			{
				invocation: invocation('primary'),
				fragment: { kind: 'fragment', rows: [...resources, ...rows] }
			}
		]
	};
	return { intent, plan };
}

const subject = subjectId('subject');
export const ship = example(
	'Bank the ship and fold only the left landing gear.',
	'Ship',
	[
		{
			kind: 'motion',
			source: 'user',
			subject,
			description: 'Retract left gear',
			interval: { startS: 2, endS: 3 }
		},
		{
			kind: 'shot',
			source: 'interpretation',
			subjects: [subject],
			goal: 'Follow the bank',
			interval
		},
		{ kind: 'exclude', source: 'user', description: 'Keep the opposite landing gear extended' }
	],
	[
		entity('body', 'Hull'),
		surface('body', [4, 1, 7]),
		entity('left', 'Gear', [-1.4, -0.5, 0], 'body', [0, 0.75, 0]),
		surface('left', [0.25, 1.5, 0.3]),
		entity('right', 'Gear', [1.4, -0.5, 0], 'body', [0, 0.75, 0]),
		surface('right', [0.25, 1.5, 0.3]),
		joint('left_pin', 'body', 'left', [-1.4, -0.5, 0], [0, 0, 1]),
		joint('right_pin', 'body', 'right', [1.4, -0.5, 0], [0, 0, 1]),
		turn('body', zero, [0, 0, 30]),
		turn('left', zero, [0, 0, 90], 2, 3),
		entity('rig', 'Camera rig', [0, 2, -12]),
		row('camera', 'Lens', {
			kind: 'camera',
			rig: id('rig'),
			fovYDeg: 45,
			near: 0.1,
			far: 100,
			focus: 12
		}),
		row('entry', 'Entry', { kind: 'cue', atS: 0, cut: true }),
		row('follow', 'Follow', {
			kind: 'shot',
			camera: id('camera'),
			cue: id('entry'),
			targets: [id('body')],
			interval,
			framing: 'follow',
			margin: 0.1
		})
	]
);

function leg(key: string, x: number, z: number, phase: number) {
	return [
		entity(key, 'Leg', [x, -0.25, z], 'body', [0, 0.6, 0]),
		surface(key, [0.25, 1.2, 0.25]),
		turn(key, [-15, 0, 0], [15, 0, 0], phase, phase + 1)
	];
}

export const creature = example(
	'Turn the head and open the jaw of the six-legged Nûva.',
	'Nûva',
	[
		{ kind: 'count', source: 'user', subject, of: 'parts', description: 'Legs', count: 6 },
		{
			kind: 'motion',
			source: 'user',
			subject,
			description: 'Open jaw',
			interval: { startS: 1, endS: 2 }
		}
	],
	[
		entity('body', 'Body'),
		surface('body', [2, 1, 3]),
		entity('head', 'Head', [0, 0.5, 1.8], 'body'),
		surface('head', [1, 1, 1]),
		entity('eye', 'Eye', [0.2, 0.1, 0.5], 'head'),
		surface('eye', [0.12, 0.12, 0.1]),
		entity('jaw', 'Jaw', [0, -0.5, 0], 'head', [0, 0, -0.4]),
		surface('jaw', [0.9, 0.2, 0.8]),
		joint('jaw_pin', 'head', 'jaw', [0, -0.5, 0], [1, 0, 0]),
		turn('head', zero, [0, 35, 0]),
		turn('jaw', zero, [28, 0, 0], 1, 2),
		...leg('fore_left', -1, 1, 0),
		...leg('fore_right', 1, 1, 0.5),
		...leg('mid_left', -1, 0, 0.5),
		...leg('mid_right', 1, 0, 0),
		...leg('hind_left', -1, -1, 0),
		...leg('hind_right', 1, -1, 0.5)
	]
);

export const house = example(
	'Swing the door while lifting the roof panel.',
	'House',
	[
		{ kind: 'editable', source: 'user', subject, property: 'Door angle' },
		{
			kind: 'measure',
			source: 'interpretation',
			subject,
			property: 'Door height',
			amount: { value: 200, unit: 'cm' }
		}
	],
	[
		entity('root', 'Structure'),
		entity('west', 'Wall', [-1.75, 1.5, 0], 'root'),
		surface('west', [2.5, 3, 0.25]),
		entity('east', 'Wall', [1.75, 1.5, 0], 'root'),
		surface('east', [2.5, 3, 0.25]),
		entity('lintel', 'Lintel', [0, 2.5, 0], 'root'),
		surface('lintel', [1, 1, 0.25]),
		entity('door', 'Door', [-0.5, 1, 0.2], 'root', [-0.5, 0, 0]),
		surface('door', [1, 2, 0.06]),
		joint('hinge', 'root', 'door', [-0.5, 1, 0.2], [0, 1, 0]),
		entity('panel', 'Panel', [0, 3, -1.5], 'root', [0, 0, -1.5]),
		surface('panel', [6, 0.1, 3]),
		turn('door', zero, [0, -90, 0]),
		turn('panel', zero, [-25, 0, 0]),
		row('angle', 'Door angle', {
			kind: 'control',
			input: { kind: 'vector', unit: 'deg', min: [0, -100, 0], max: zero, value: zero },
			binding: { mode: 'live', target: id('door'), property: id('rotation') }
		})
	]
);

export const unnamed = example(
	'Attach two identical elements to a pivot.',
	undefined,
	[{ kind: 'count', source: 'user', subject, of: 'instances', description: 'Elements', count: 2 }],
	[
		entity('root', 'Assembly'),
		entity('pivot', 'Mount', zero, 'root'),
		row('tip', 'Socket', {
			kind: 'socket',
			owner: id('pivot'),
			position: [1, 0, 0],
			rotation: zero
		}),
		entity('first', 'Element', [-1, 0, 0], 'pivot'),
		surface('first', [0.2, 0.4, 0.1]),
		entity('second', 'Element', [1, 0, 0], 'pivot'),
		surface('second', [0.2, 0.4, 0.1]),
		row('pair', 'Pair', {
			kind: 'group',
			prototype: id('first'),
			seed: 24,
			layout: { kind: 'spacing', step: [2, 0, 0] },
			members: [
				{ key: id('a'), entity: id('first'), overrides: [] },
				{ key: id('b'), entity: id('second'), overrides: [id('position')] }
			]
		}),
		row('pitch', 'Spacing', {
			kind: 'control',
			input: { kind: 'number', unit: 'm', min: 0.1, max: 4, value: 2 },
			binding: { mode: 'rebuild', argument: id('spacing') }
		}),
		entity('bulb', 'Emitter', [0, 1, 0], 'pivot'),
		row('lamp', 'Light', {
			kind: 'light',
			entity: id('bulb'),
			source: 'point',
			color: [1, 0.9, 0.7, 1],
			intensity: 3,
			range: 5,
			visible: true,
			castsShadow: false
		}),
		turn('pivot', zero, [0, 720, 0])
	]
);
