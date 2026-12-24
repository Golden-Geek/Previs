import { Budget, bytes } from './cost.ts';
import { handle, localId, parseLogicalKey, type Handle, type LogicalKey } from './identity.ts';
import type { Input, Plan } from './types.ts';

// Structural checks run before reference qualification so that an unfamiliar
// tag, property or optional field can never turn into a different operation.
type Check = (value: unknown, path: string) => void;
type Fields = Record<string, Check>;
const own = (data: object, key: string) => Object.prototype.hasOwnProperty.call(data, key);
function invalid(path: string, reason: string): never {
	throw new Error(path + ' expected ' + reason);
}
function object(value: unknown, path: string) {
	if (typeof value !== 'object' || !value || Array.isArray(value)) invalid(path, 'record');
	return value as Record<string, unknown>;
}
function record(required: Fields, optional: Fields = {}): Check {
	return (value, path) => {
		const data = object(value, path);
		for (const name of Object.keys(data))
			if (!own(required, name) && !own(optional, name)) invalid(path + '.' + name, 'known field');
		for (const [name, check] of Object.entries(required)) check(data[name], path + '.' + name);
		for (const [name, check] of Object.entries(optional))
			if (own(data, name)) check(data[name], path + '.' + name);
	};
}
function variant(tag: string, options: Fields): Check {
	return (value, path) => {
		const name = object(value, path)[tag];
		if (typeof name !== 'string' || !own(options, name)) invalid(path + '.' + tag, 'known variant');
		options[name]!(value, path);
	};
}
function list(check: Check, min = 0, max = Number.MAX_SAFE_INTEGER): Check {
	return (value, path) => {
		if (!Array.isArray(value) || value.length < min || value.length > max)
			invalid(path, 'list of valid length');
		value.forEach((element, i) => check(element, path + '[' + i + ']'));
	};
}
function one(...choices: string[]): Check {
	return (value, path) => {
		if (typeof value !== 'string' || !choices.includes(value)) invalid(path, choices.join(' or '));
	};
}
function number(test: (v: number) => boolean, description: string): Check {
	return (value, path) => {
		if (typeof value !== 'number' || !Number.isFinite(value) || !test(value))
			invalid(path, description);
	};
}
const bool: Check = (v, p) => {
	if (typeof v !== 'boolean') invalid(p, 'boolean');
};
const id: Check = (v, p) => {
	if (typeof v !== 'string') invalid(p, 'key');
	localId(v);
};
const label: Check = (v, p) => {
	if (
		typeof v !== 'string' ||
		!v.trim() ||
		bytes(v) > 128 ||
		/[\u0000-\u001f\ud800-\udfff]/u.test(v)
	)
		invalid(p, 'label');
};
const finite = number(() => true, 'finite number');
const positive = number((v) => v > 0, 'positive number');
const natural = number((v) => v >= 0, 'nonnegative number');
const fraction = number((v) => v >= 0 && v <= 1, 'fraction');
const seed = number((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff, 'unsigned seed');
const int = number(
	(v) => Number.isInteger(v) && v >= -2147483648 && v <= 2147483647,
	'signed integer'
);
const vector = list(finite, 3, 3);
const color = list(fraction, 4, 4);
const frame = { position: vector, rotation: vector };
const interval = record({ startS: natural, endS: positive });
const kind = id;
const simple = record({ kind });
const shape = variant('kind', {
	box: simple,
	sphere: simple,
	cylinder: simple,
	cone: simple,
	capsule: simple,
	plane: simple,
	rounded: record({ kind, radius: positive }),
	ring: record({ kind, thickness: positive }),
	beam: record({ kind, start: vector, end: vector }),
	resource: record({
		kind,
		resource: id,
		bytes: number((v) => v > 0 && Number.isSafeInteger(v), 'byte count')
	})
});
const layout = variant('kind', {
	spacing: record({ kind, step: vector }),
	path: record({ kind, points: list(vector, 2) })
});
const role = id;
const target = variant('role', {
	row: record({ role, entity: id }),
	camera: record({ role, camera: id }),
	global: record({ role })
});
const unit = one('m', 'deg', 's', 'scalar');
const typedInput = (reference: Check) =>
	variant('kind', {
		number: record({ kind, unit, min: finite, max: finite, value: finite }),
		integer: record({ kind, unit, min: int, max: int, value: int }),
		bool: record({ kind, value: bool }),
		enum: record({ kind, choices: list(id, 1), value: id }),
		color: record({ kind, value: color }),
		vector: record({
			kind,
			unit: one('m', 'deg', 'direction'),
			min: vector,
			max: vector,
			value: vector
		}),
		reference: record({ kind, value: reference })
	});
const input = typedInput(id);
const qualifiedInput = typedInput((value, path) => {
	if (typeof value !== 'string') invalid(path, 'logical key');
	parseLogicalKey(value);
});

export function readOriginInput(value: unknown): Input<LogicalKey> {
	qualifiedInput(value, 'argument');
	return value as Input<LogicalKey>;
}
const capturedInput = typedInput((value, path) => {
	if (typeof value !== 'string') invalid(path, 'captured handle');
	handle(value);
});

export function readCapturedInput(value: unknown): Input<Handle> {
	capturedInput(value, 'argument');
	return value as Input<Handle>;
}
const mode = id;
const binding = variant('mode', {
	live: record({ mode, target: id, property: id }),
	rebuild: record({ mode, argument: id })
});
const row = (fields: Fields, optional?: Fields) =>
	record({ kind, id, label, enabled: bool, ...fields }, optional);
const track = (unit: Check, interpolation: Check, value: Check) =>
	row(
		{
			target,
			property: id,
			space: one('local', 'world'),
			interval,
			blend: one('add', 'override'),
			loop: bool,
			channel: id,
			unit,
			interpolation,
			keys: list(record({ timeS: natural, value }), 1)
		},
		{ cue: id }
	);
const linear = one('linear', 'step');
const member = variant('kind', {
	entity: row({ ...frame, scale: positive, pivot: vector }, { parent: id }),
	geometry: row({ shape, bounds: record({ center: vector, size: list(natural, 3, 3) }) }),
	material: row({ color, roughness: fraction, emission: natural }),
	surface: row({
		entity: id,
		geometry: id,
		material: id,
		dimensions: list(positive, 3, 3),
		visible: bool,
		castsShadow: bool,
		receivesShadow: bool
	}),
	light: row({
		entity: id,
		source: one('point', 'directional', 'spot'),
		color,
		intensity: natural,
		range: positive,
		visible: bool,
		castsShadow: bool
	}),
	socket: row({ owner: id, ...frame }),
	joint: row({ owner: id, ...frame, axis: vector, minDeg: finite, maxDeg: finite }, { child: id }),
	group: row({
		prototype: id,
		seed,
		layout,
		members: list(record({ key: id, entity: id, overrides: list(id) }), 1)
	}),
	track: variant('channel', {
		rotation: track(one('deg'), one('angular', 'rotation', 'step'), vector),
		vector: track(one('m', 'direction'), linear, vector),
		number: track(one('scalar', 'deg', 'm'), linear, finite)
	}),
	cue: row({ atS: natural, cut: bool }),
	camera: row({
		rig: id,
		fovYDeg: number((v) => v > 0 && v < 180, 'field of view'),
		near: positive,
		far: positive,
		focus: positive
	}),
	shot: row(
		{
			camera: id,
			targets: list(id),
			interval,
			framing: one('fixed', 'focus', 'follow', 'orbit'),
			margin: number((v) => v >= 0 && v < 0.5, 'safe margin')
		},
		{ cue: id }
	),
	control: row({ input, binding })
});
const world = record({
	ground: record({ enabled: bool, height: finite, color }),
	grid: record({ enabled: bool, spacing: positive }),
	background: variant('kind', {
		clear: simple,
		gradient: record({ kind, top: color, bottom: color }),
		texture: record({ kind, resource: id })
	}),
	fog: record({ enabled: bool, density: natural, color }),
	horizon: bool,
	shadows: bool,
	lighting: record({ enabled: bool, ambient: color, intensity: natural }),
	gravityDirection: vector
});
const common = {
	scope: id,
	seed,
	durationS: positive,
	fps: positive,
	placements: list(
		record({
			invocation: id,
			fragment: record({ kind: one('fragment'), rows: list(member) })
		})
	)
};
// Insertion may add local members but must never overwrite global settings.
// Changes to captured members require a separate override/conflict policy.
const check = variant('scope', { create: record({ ...common, world }), add: record(common) });

export function readPlan(value: unknown, budget: Budget): Plan {
	const data = budget.copy(value);
	check(data, 'plan');
	return data as Plan;
}
