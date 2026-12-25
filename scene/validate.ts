import type { Budget } from './cost.ts';
import { indexPlan, indexSnapshot, type CapturedLink, type Member } from './index.ts';
import type { Handle, LogicalKey, ResourceHandle } from './identity.ts';
import { checkInputValue } from './origins.ts';
import type { ApprovedOrigin, CompositionSnapshot, Control, Interval, Plan, Snapshot, Track, Vec3 } from './types.ts';

export interface Capture {
	readonly settings: Handle;
	readonly occupied?: readonly Handle[];
	readonly snapshot?: CompositionSnapshot;
	readonly approvedOrigins?: readonly ApprovedOrigin[];
	// An authorized motion result may target one entity outside its fragment.
	// The publisher supplies this mapping by the new track's logical key.
	readonly approvedMotionTargets?: ReadonlyMap<LogicalKey, LogicalKey>;
	// Static tools supply timing and occupied invocations. They may also
	// approve captured parents, prototype transforms and surface resources.
	readonly staticInsertion?: Pick<Snapshot, 'seed' | 'durationS' | 'fps'> & {
		readonly invocations: ReadonlySet<string>;
		readonly links?: ReadonlyMap<LogicalKey, CapturedLink>;
	};
	readonly resources?: ReadonlyMap<ResourceHandle, { kind: 'geometry' | 'texture'; bytes: number }>;
	// Approved timeline slots in this media. Each segment uses its own clip.
	readonly cues: ReadonlyMap<LogicalKey, Handle>;
	readonly clips: ReadonlyMap<LogicalKey, readonly Handle[]>;
	// Desktop reviewed actions can declare new clips alongside their changes.
	readonly appendTimeline?: boolean;
}
type Graph = ReadonlyMap<LogicalKey, Member>;
function requireValid(value: unknown, reason: string): asserts value {
	if (!value) throw new Error(reason);
}
function claim<T>(set: Set<T>, key: T, field: string) {
	requireValid(!set.has(key), 'Duplicate ' + field + ' ' + key);
	set.add(key);
}
function unique(values: readonly string[], field: string) {
	requireValid(new Set(values).size === values.length, 'Duplicate ' + field);
}
function direction(v: Vec3) {
	requireValid(Math.abs(Math.hypot(...v) - 1) < 1e-6, 'Expected unit direction');
}

// Resolve each chain once. A disabled ancestor may be re-enabled later.
function hierarchy(graph: Graph, budget: Budget) {
	const depth = new Map<LogicalKey, number>();
	for (const member of graph.values()) {
		if (member.kind !== 'entity' || depth.has(member.key)) continue;
		const path: LogicalKey[] = [];
		const visiting = new Set<LogicalKey>();
		let current: Member | undefined = member;
		while (current && current.kind === 'entity' && !depth.has(current.key)) {
			requireValid(!visiting.has(current.key), 'Parent cycle at ' + current.key);
			visiting.add(current.key);
			path.push(current.key);
			current = current.parent ? graph.get(current.parent) : undefined;
		}
		let n = current ? depth.get(current.key)! : 0;
		while (path.length) depth.set(path.pop()!, ++n);
		if (n > budget.cost.depth) budget.charge('depth', n - budget.cost.depth);
	}
}

const live = new Map([
	['entity.position', 'vector.m'],
	['entity.rotation', 'vector.deg'],
	['entity.pivot', 'vector.m'],
	['entity.scale', 'number.scalar'],
	['surface.visible', 'bool'],
	['surface.dimensions', 'vector.m'],
	['surface.material', 'reference.material'],
	['surface.geometry', 'reference.geometry'],
	['material.color', 'color'],
	['material.roughness', 'number.scalar'],
	['material.emission', 'number.scalar'],
	['light.color', 'color'],
	['light.intensity', 'number.scalar'],
	['light.range', 'number.m'],
	['light.visible', 'bool'],
	['camera.focus', 'number.m'],
	['camera.fov_y_deg', 'number.deg']
]);
function control(row: Control<LogicalKey> & Member, graph: Graph, bindings: Set<string>) {
	const { input, binding } = row;
	checkInputValue(input, row.key, 'control');
	if (input.kind === 'reference')
		requireValid(graph.get(input.value)!.kind !== 'control', 'Invalid control reference');
	if (binding.mode === 'rebuild') {
		claim(bindings, row.invocation + ':' + binding.argument, 'rebuild argument');
		return;
	}
	const subject = graph.get(binding.target)!;
	const name = subject.kind + '.' + binding.property;
	const type =
		input.kind === 'reference'
			? 'reference.' + graph.get(input.value)!.kind
			: 'unit' in input
				? input.kind + '.' + input.unit
				: input.kind;
	requireValid(live.get(name) === type, 'Unsupported live binding ' + name + ' for ' + type);
	if (input.kind === 'number') {
		if (['entity.scale', 'camera.focus', 'light.range', 'camera.fov_y_deg'].includes(name))
			requireValid(input.min > 0, 'Expected positive control range');
		if (name === 'camera.fov_y_deg') requireValid(input.max < 180, 'Invalid lens range');
		if (name === 'material.roughness')
			requireValid(input.min >= 0 && input.max <= 1, 'Invalid roughness range');
		if (name === 'light.intensity' || name === 'material.emission')
			requireValid(input.min >= 0, 'Negative control range');
	}
	if (input.kind === 'vector' && name === 'surface.dimensions')
		requireValid(
			input.min.every((n) => n > 0),
			'Invalid dimensions range'
		);
	claim(bindings, binding.target + '.' + binding.property, 'live binding');
}

const channels = new Map([
	['row.position', 'vector.m'],
	['row.pivot', 'vector.m'],
	['row.rotation', 'rotation.deg'],
	['row.scale', 'number.scalar'],
	['camera.eye', 'vector.m'],
	['camera.target', 'vector.m'],
	['camera.fov_y_deg', 'number.deg'],
	['camera.roll', 'number.deg'],
	['global.fog_density', 'number.scalar'],
	['global.intensity', 'number.scalar'],
	['global.ground_height', 'number.m']
]);
type Motion = Track<LogicalKey>;
function track(row: Motion, overrides: Map<string, Interval[]>) {
	const { target, interval, keys, property } = row;
	const name = target.role + '.' + property;
	requireValid(channels.get(name) === row.channel + '.' + row.unit, 'Unsupported track ' + name);
	requireValid(row.space === (target.role === 'row' ? 'local' : 'world'), 'Invalid track space');
	requireValid(
		keys[0]!.timeS === interval.startS &&
			(keys.length === 1 || keys[keys.length - 1]!.timeS === interval.endS),
		'Keys must span track'
	);
	let previous = -1;
	for (const { timeS, value } of keys) {
		requireValid(timeS > previous && timeS <= interval.endS, 'Unordered or out-of-range keys');
		previous = timeS;
		if (typeof value === 'number' && row.blend === 'override') {
			if (name === 'row.scale') requireValid(value > 0, 'Invalid scale key');
			if (name === 'camera.fov_y_deg') requireValid(value > 0 && value < 180, 'Invalid lens key');
			if (name === 'global.fog_density' || name === 'global.intensity')
				requireValid(value >= 0, 'Invalid global key');
		}
	}
	if (row.blend === 'override') {
		const field = (target.role === 'row' ? target.entity : target.role) + '.' + property;
		const list = overrides.get(field) ?? [];
		list.push(row.interval);
		overrides.set(field, list);
	}
}

function estimate(plan: Plan, capture: Capture, budget: Budget) {
	if (plan.scope === 'create') {
		requireValid(!capture.snapshot, 'Creation expects an empty destination');
		direction(plan.world.gravityDirection);
		const bg = plan.world.background;
		if (bg.kind === 'texture')
			requireValid(capture.resources?.get(bg.resource)?.kind === 'texture', 'Unapproved texture');
	} else {
		const basis = capture.snapshot ?? capture.staticInsertion;
		requireValid(
			basis &&
				basis.seed === plan.seed &&
				basis.durationS === plan.durationS &&
				basis.fps === plan.fps,
			'Insertion requires matching snapshot'
		);
		if (!capture.snapshot)
			requireValid(
				plan.scope === 'add' &&
					plan.world === undefined &&
					plan.placements.every(({ fragment }) =>
						fragment.rows.every(({ kind }) => kind !== 'track' && kind !== 'cue' && kind !== 'shot')
					),
				'Static insertion requires a self-contained fragment'
			);
	}
	for (const placement of plan.placements) {
		for (const row of placement.fragment.rows) {
			budget.charge(row.kind === 'entity' ? 'transforms' : 'components');
			if (row.kind === 'light') budget.charge('lights');
			if (row.kind === 'surface') budget.charge('drawables');
			if (row.kind === 'geometry' && row.shape.kind === 'resource') {
				const resource = capture.resources?.get(row.shape.resource);
				requireValid(
					resource?.kind === 'geometry' && resource.bytes === row.shape.bytes,
					'Unapproved geometry or byte count'
				);
				budget.charge('geometryBytes', resource.bytes);
			}
			if (row.kind === 'group') {
				budget.charge('instances', row.members.length);
				if (row.layout.kind === 'path') budget.charge('samples', row.layout.points.length);
			}
			if (row.kind === 'track') {
				budget.charge('keys', row.keys.length);
				budget.charge('tracks', Math.max(1, row.keys.length - 1));
			}
		}
	}
}

export function validate(plan: Plan, capture: Capture, budget: Budget): Graph {
	estimate(plan, capture, budget);
	const links = capture.staticInsertion?.links;
	if (links?.size) {
		const occupied = new Set(capture.occupied);
		requireValid(
			plan.scope === 'add' &&
				!capture.snapshot &&
				[...links.values()].every(({ handle }) => occupied.has(handle)),
			'Captured links require an approved static insertion'
		);
	}
	const graph = indexPlan(plan, links, capture.approvedMotionTargets);
	const previous = capture.snapshot ? indexSnapshot(capture.snapshot) : undefined;
	for (const [track, target] of capture.approvedMotionTargets ?? []) {
		const row = graph.get(track);
		requireValid(
			row?.kind === 'track' && row.target.role === 'row' && row.target.entity === target &&
				(graph.get(target) ?? previous?.byKey.get(target))?.kind === 'entity',
			'Unapproved entity for motion track ' + track
		);
	}
	hierarchy(graph, budget);
	const draw = new Set<LogicalKey>(),
		joints = new Set<LogicalKey>(),
		instances = new Set<LogicalKey>();
	const bindings = new Set<string>();
	const overrides = new Map<string, Interval[]>();
	const occupied = new Set<string>(capture.staticInsertion?.invocations);
	for (const row of previous?.byKey.values() ?? []) occupied.add(row.key.split('/')[0]!);
	for (const row of graph.values()) {
		requireValid(
			!occupied.has(row.invocation) && !previous?.origins.has(row.invocation),
			'Captured member conflict ' + row.key
		);
		if (row.kind === 'track' || row.kind === 'shot') {
			const { startS, endS } = row.interval;
			requireValid(startS < endS && endS <= plan.durationS, 'Invalid interval ' + row.key);
		}
		switch (row.kind) {
			case 'surface':
			case 'light':
				claim(draw, row.entity, 'drawable');
				break;
			case 'geometry':
				if (row.shape.kind === 'beam') {
					const end = row.shape.end;
					requireValid(
						row.shape.start.some((v, i) => v !== end[i]),
						'Zero length beam'
					);
				}
				break;
			case 'joint': {
				direction(row.axis);
				requireValid(row.minDeg <= row.maxDeg, 'Invalid joint limits');
				if (row.child) {
					const child = graph.get(row.child)!;
					requireValid(
						child.kind === 'entity' && child.parent === row.owner,
						'Joint requires direct child'
					);
					claim(joints, row.child, 'joint child');
				}
				break;
			}
			case 'group':
				unique(
					row.members.map((m) => m.key),
					'instance key'
				);
				for (const member of row.members) {
					claim(instances, member.entity, 'instance');
					unique(member.overrides, 'override');
					requireValid(
						member.overrides.every((id) =>
							['position', 'rotation', 'scale', 'pivot', 'enabled', 'label'].includes(id)
						),
						'Unknown override'
					);
				}
				break;
			case 'cue':
				requireValid(row.atS <= plan.durationS, 'Cue after end');
				break;
			case 'camera':
				requireValid(row.near < row.far, 'Invalid clipping planes');
				break;
			case 'shot':
				unique(row.targets, 'shot target');
				requireValid(row.targets.length || row.framing === 'fixed', 'Missing framing target');
				break;
			case 'track':
				track(row, overrides);
				break;
			case 'control':
				control(row, graph, bindings);
				break;
		}
	}
	// Existing tracks may compete with a new override on an approved entity,
	// or with a global or camera output on the same captured media.
	for (const row of previous?.byKey.values() ?? []) {
		if (row.kind === 'track' && row.blend === 'override') {
			const target = row.target.role === 'row' ? previous?.byHandle.get(row.target.entity)?.key : row.target.role;
			if (target) overrides.get(target + '.' + row.property)?.push(row.interval);
		}
	}
	for (const list of overrides.values()) {
		list.sort((a, b) => a.startS - b.startS);
		for (let i = 1; i < list.length; i++)
			requireValid(list[i - 1]!.endS <= list[i]!.startS, 'Overlapping override tracks');
	}
	return graph;
}
