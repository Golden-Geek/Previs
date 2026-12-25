import assert from 'node:assert/strict';
import test from 'node:test';
import { compile, compileReviewed } from '../scene/compile.ts';
import { action } from '../scene/stage/actions.ts';
import { ship, creature, house, unnamed } from './fixtures/scene/assemblies.ts';
import { capture, limits } from './fixtures/scene/capture.ts';

const rows = (plan) => plan.placements[0].fragment.rows;
const find = (plan, id) => rows(plan).find((row) => row.id === id);
const build = (plan, context = capture(plan), budget = limits) => compile(plan, context, budget);
const edits = (plan) => build(plan).proposal.changes;
const address = (handle, ...fields) => ({ handle, fields });
const owner = (changes, key) =>
	changes.find((c) => c.kind === 'set' && c.at.fields[0] === 'key' && c.value.value === key).at
		.handle;
const assignments = (changes, id) =>
	Object.fromEntries(
		changes
			.filter((c) => c.kind === 'set' && c.at.handle === id)
			.map((c) => [c.at.fields.join('.'), c.value])
	);
const link = (changes, id, field) =>
	changes.find((c) => c.kind === 'reference' && c.at.handle === id && c.at.fields[0] === field)
		.target;
const freeze = (value) => {
	if (value && typeof value === 'object') {
		Object.freeze(value);
		for (const item of Object.values(value)) freeze(item);
	}
	return value;
};

test('reviewed compilation can pause between batches without changing the editable output', async () => {
	const plan = structuredClone(creature.plan);
	const context = capture(plan);
	let checkpoints = 0;
	const reviewed = await compileReviewed(plan, context, limits, async () => {
		checkpoints++;
		return null;
	});
	assert(checkpoints > 4);
	assert.deepEqual(reviewed, compile(plan, context, limits));
});

test('repeated builds and row permutations yield byte-identical proposals without providers', () => {
	for (const [fixture, count, links, depth] of [
		[ship, 156, 21, 2],
		[creature, 327, 49, 3],
		[house, 169, 26, 2],
		[unnamed, 136, 16, 3]
	]) {
		const plan = freeze(structuredClone(fixture.plan));
		const result = build(plan);
		assert.deepEqual(
			[result.cost.changes, result.cost.links, result.cost.depth],
			[count, links, depth]
		);
		assert.equal(result.cost.inputBytes, Buffer.byteLength(JSON.stringify(plan)));
		assert.equal(result.cost.outputBytes, Buffer.byteLength(JSON.stringify(result.proposal)));
		const copy = structuredClone(plan);
		rows(copy).reverse();
		assert.equal(JSON.stringify(build(copy)), JSON.stringify(result));
		assert.deepEqual(build(plan), result);
		const created = new Set();
		for (const change of result.proposal.changes) {
			if (change.kind === 'create') {
				assert(!created.has(change.handle));
				created.add(change.handle);
			}
			if (change.kind === 'reference')
				assert(
					created.has(change.target.handle) ||
						[...capture(plan).cues.values()].includes(change.target.handle)
				);
		}
		assert.equal(
			created.size + result.proposal.changes.filter((change) => change.kind === 'bind').length,
			result.cost.nodes
		);
	}
});

test('namespacing isolates identical labels, local IDs and references across placements', () => {
	const plan = structuredClone(house.plan);
	plan.placements.push({ ...structuredClone(plan.placements[0]), invocation: 'other' });
	const changes = edits(plan);
	for (const prefix of ['primary/', 'other/']) {
		const door = owner(changes, prefix + 'door');
		assert.deepEqual(link(changes, door, 'parent'), address(owner(changes, prefix + 'root')));
		for (const name of ['angle', 'door_turn'])
			assert.deepEqual(link(changes, owner(changes, prefix + name), 'target'), address(door));
		assert.deepEqual(link(changes, owner(changes, prefix + 'hinge'), 'child'), address(door));
	}
	plan.placements.reverse();
	assert.deepEqual(edits(plan), changes);
	rows(plan).splice(
		rows(plan).findIndex((r) => r.id === 'door'),
		1
	);
	assert.throws(() => build(plan), /expected local/);
});

test('only approved captured links can parent static insertions', () => {
	const root = { ...find(house.plan, 'root'), parent: 'assembly' };
	const plan = {
		scope: 'add',
		seed: house.plan.seed,
		durationS: house.plan.durationS,
		fps: house.plan.fps,
		placements: [{ invocation: 'manual', fragment: { kind: 'fragment', rows: [root] } }]
	};
	const context = {
		...capture(plan),
		occupied: ['captured'],
		staticInsertion: {
			seed: plan.seed,
			durationS: plan.durationS,
			fps: plan.fps,
			invocations: new Set(),
			links: new Map([['manual/assembly', { handle: 'captured', kind: 'entity' }]])
		}
	};
	const { changes } = build(plan, context).proposal;
	assert.deepEqual(link(changes, owner(changes, 'manual/root'), 'parent'), address('captured'));
	assert.throws(() => build(plan, { ...context, occupied: [] }), /approved static insertion/);
	const socket = {
		id: 'socket',
		kind: 'socket',
		label: 'Socket',
		enabled: true,
		owner: 'assembly',
		position: [0, 0, 0],
		rotation: [0, 0, 0]
	};
	plan.placements[0].fragment.rows = [socket];
	assert.throws(() => build(plan, context), /expected local entity/);
});

test('manual construction expands at most eight spans and eight repeated parts', () => {
	const settings = {
		handle: 'settings',
		branch: 'root',
		root: 'settings',
		schema: 'scene-settings',
		label: 'Scene',
		enabled: true
	};
	const entities = Array.from({ length: 10 }, (_, index) => ({
		handle: 'pivot-' + index,
		branch: 'row',
		label: 'Pivot ' + index,
		enabled: true,
		parent: address(settings.handle, 'entities')
	}));
	const field = (handle, kind, value, ...path) => ({
		at: address(handle, ...path),
		label: path.at(-1),
		value: { kind, value },
		readOnly: false
	});
	const prototype = entities[0].handle;
	const fields = [
		field(settings.handle, 'int', 17, 'seed'),
		...entities.flatMap(({ handle }, index) => [
			{
				at: address(handle, 'parent'),
				label: 'Parent',
				value: { kind: 'reference' },
				readOnly: false
			},
			field(handle, 'vec3', [index, index % 2, 0], 'position')
		]),
		field(prototype, 'bool', true, 'draw', 'enabled'),
		field(prototype, 'vec3', [0, 0, 0], 'draw', 'center'),
		field(prototype, 'vec3', [1, 1, 1], 'draw', 'size'),
		field(prototype, 'color', [1, 1, 1, 1], 'draw', 'color'),
		field(prototype, 'vec3', [0, 0, 0], 'pivot'),
		field(prototype, 'vec3', [0, 0, 0], 'rotation'),
		field(prototype, 'float', 1, 'scale')
	];
	const input = {
		items: [settings, ...entities],
		fields,
		selected: entities.map(({ handle }) => handle)
	};
	for (const [id, transforms, surfaces] of [
		['sweep-pivots', 16, 15],
		['repeat-surface', 9, 8]
	]) {
		assert.throws(() => action({ id, input }), /Select/);
		const { changes } = action({ id, input: { ...input, selected: input.selected.slice(0, 9) } });
		const created = (collection) =>
			changes.filter((c) => c.kind === 'create' && c.parent.fields[0] === collection).length;
		assert.equal(created('entities'), transforms);
		assert.equal(created('surfaces'), surfaces);
		assert.equal(created('tracks'), 0);
	}
});

test('an environment-only scene preserves independent settings and unsigned seeds', () => {
	const plan = structuredClone(ship.plan);
	plan.seed = 4294967295;
	plan.placements = [];
	plan.world.background = { kind: 'clear' };
	const { cost, proposal } = build(plan);
	assert.equal(cost.transforms + cost.nodes + cost.links + cost.drawables, 0);
	const values = assignments(proposal.changes, 'settings');
	assert.deepEqual(values.seed, { kind: 'int', value: -1 });
	assert.deepEqual(values['world.background.kind'], { kind: 'enum', value: 'clear' });
	assert.equal(values['world.background.enabled'].value, false);
	assert.equal(values['world.ground.enabled'].value, false);
	assert.equal(values['world.shadows'].value, true);
	assert.equal(values['world.background.top'], undefined);
	plan.world.background = structuredClone(ship.plan.world.background);
	assert.equal(assignments(edits(plan), 'settings')['world.background.enabled'].value, true);
	plan.world.background = { kind: 'texture', resource: 'sky' };
	assert.throws(() => build(plan), /Unapproved texture/);
});

test('ordered keys become editable clip segments with signed full turns and independent endpoints', () => {
	const plan = structuredClone(unnamed.plan);
	const turn = find(plan, 'pivot_turn');
	turn.keys.splice(1, 0, { timeS: 1, value: [0, 180, 0] });
	const result = build(plan);
	assert.deepEqual([result.cost.keys, result.cost.tracks], [3, 2]);
	const changes = result.proposal.changes;
	const segments = changes.filter((c) => c.parent?.fields[0] === 'tracks');
	assert.equal(segments.length, 2);
	for (const [i, { handle, parent }] of segments.entries()) {
		assert.deepEqual(parent, address('clip' + i, 'tracks'));
		const v = assignments(changes, handle);
		assert.deepEqual(v.segment, { kind: 'int', value: i });
		assert.equal(v.interpolation.value, 'angular');
		assert.equal(v.start_s.value, turn.keys[i].timeS);
		assert.equal(v.end_s.value, turn.keys[i + 1].timeS);
		assert.deepEqual(v.from_vector.value, turn.keys[i].value);
		assert.deepEqual(v.to_vector.value, turn.keys[i + 1].value);
		assert.deepEqual(link(changes, handle, 'target'), address(owner(changes, 'primary/pivot')));
	}
	turn.keys[2].value[1] = 0;
	assert.equal(assignments(changes, segments[1].handle).to_vector.value[1], 720);
});

test('global and camera tracks leave the spatial reference empty', () => {
	const plan = structuredClone(ship.plan);
	Object.assign(find(plan, 'body_turn'), {
		target: { role: 'camera', camera: 'camera' },
		space: 'world',
		property: 'eye',
		channel: 'vector',
		unit: 'm',
		interpolation: 'linear'
	});
	Object.assign(find(plan, 'left_turn'), {
		target: { role: 'global' },
		space: 'world',
		property: 'intensity',
		channel: 'number',
		unit: 'scalar',
		interpolation: 'step',
		keys: [{ timeS: 2, value: 2 }]
	});
	const changes = edits(plan);
	const body = owner(changes, 'primary/body_turn'),
		left = owner(changes, 'primary/left_turn');
	assert.deepEqual(link(changes, body, 'camera'), address(owner(changes, 'primary/camera')));
	assert(
		!changes.some(
			(c) =>
				c.kind === 'reference' && [body, left].includes(c.at.handle) && c.at.fields[0] === 'target'
		)
	);
	assert.deepEqual(assignments(changes, left).to_number, { kind: 'float', value: 2 });
	assert.deepEqual(
		link(changes, owner(changes, 'primary/follow'), 'cue'),
		address(capture(plan).cues.get('primary/entry'))
	);
});

test('all seven control types use distinct typed fields and references', () => {
	const plan = structuredClone(unnamed.plan);
	const cases = [
		[{ kind: 'integer', unit: 'scalar', min: 0, max: 10, value: 2 }, 'integer_value', 'int'],
		[{ kind: 'bool', value: true }, 'bool_value', 'bool'],
		[{ kind: 'color', value: [1, 0, 0, 1] }, 'color_value', 'color'],
		[{ kind: 'enum', choices: ['a', 'b'], value: 'b' }, 'selected', 'str'],
		[
			{ kind: 'vector', unit: 'm', min: [0, 0, 0], max: [1, 1, 1], value: [0, 1, 0] },
			'vector_value',
			'vec3'
		],
		[{ kind: 'reference', value: 'paint' }, 'reference_value', 'reference']
	];
	for (const [input] of cases) {
		const id = 'control_' + input.kind;
		const binding =
			input.kind === 'reference'
				? { mode: 'live', target: 'first_skin', property: 'material' }
				: { mode: 'rebuild', argument: id };
		rows(plan).push({ ...find(plan, 'pitch'), id, input, binding });
	}
	const changes = edits(plan);
	assert.deepEqual(assignments(changes, owner(changes, 'primary/pitch')).number_value, {
		kind: 'float',
		value: 2
	});
	for (const [input, name, kind] of cases) {
		const id = owner(changes, 'primary/control_' + input.kind);
		if (kind === 'reference')
			assert.deepEqual(link(changes, id, name), address(owner(changes, 'primary/paint')));
		else assert.deepEqual(assignments(changes, id)[name], { kind, value: input.value });
	}
	const bindings = changes.filter((change) => change.kind === 'bind');
	assert.deepEqual(bindings, [
		{
			kind: 'bind',
			anchor: address(owner(changes, 'primary/first_skin'), 'material'),
			member: address(owner(changes, 'primary/control_reference'), 'reference_value')
		}
	]);
	assert.deepEqual(
		link(changes, bindings[0].anchor.handle, 'material'),
		address(owner(changes, 'primary/paint'))
	);
});

test('live control defaults initialize one authored target field and retain its local binding', () => {
	const plan = structuredClone(house.plan);
	find(plan, 'angle').input.value = [0, -30, 0];
	const changes = edits(plan);
	const door = owner(changes, 'primary/door');
	assert.deepEqual(
		changes.filter((change) => change.kind === 'bind'),
		[
			{
				kind: 'bind',
				anchor: address(door, 'rotation'),
				member: address(owner(changes, 'primary/angle'), 'vector_value')
			}
		]
	);
	const rotation = changes.filter(({ at }) => at?.handle === door && at.fields[0] === 'rotation');
	assert.deepEqual(rotation, [
		{
			kind: 'set',
			at: address(door, 'rotation'),
			value: { kind: 'vec3', value: [0, -30, 0] }
		}
	]);

	find(plan, 'angle').enabled = false;
	const disabled = edits(plan);
	assert(!disabled.some((change) => change.kind === 'bind'));
	assert.deepEqual(
		assignments(disabled, owner(disabled, 'primary/door')).rotation.value,
		[0, 0, 0]
	);
	assert.deepEqual(
		assignments(disabled, owner(disabled, 'primary/angle')).vector_value.value,
		[0, -30, 0]
	);
});

test('insertion respects captured identities, avoids handle collisions and emits no global writes', () => {
	const { world, ...plan } = structuredClone(unnamed.plan);
	plan.scope = 'add';
	const snapshot = {
		world,
		seed: plan.seed,
		durationS: plan.durationS,
		fps: plan.fps,
		origins: [],
		rows: [{ ...find(plan, 'root'), key: 'prior/root', handle: 'new0', overrides: [] }]
	};
	const context = { ...capture(plan), snapshot };
	const changes = build(plan, context).proposal.changes;
	assert(!changes.some((c) => c.handle === 'new0' || ['new0', 'settings'].includes(c.at?.handle)));
	assert.throws(() => build({ ...plan, world }, context), /known field/);
	assert.throws(() => build(plan), /matching snapshot/);
	snapshot.rows[0].key = 'primary/another_member';
	assert.throws(() => build(plan, context), /Captured member conflict/);
	for (const scope of ['edit', 'revise-shot', 'replace'])
		assert.throws(() => build({ ...plan, scope }, context), /variant/);
});

test('approved origins bind composite calls, typed arguments and all physical track outputs', () => {
	const plan = structuredClone(unnamed.plan);
	find(plan, 'pivot_turn').keys.splice(1, 0, { timeS: 1, value: [0, 180, 0] });
	const provider = {
		implementation: 'fixture.pack:model',
		version: '1.2.0',
		contract: 'studio.previs.recipe@1',
		minor: 2,
		revision: 'captured-revision'
	};
	const parent = {
		invocation: 'entry',
		provider,
		seed: 1,
		buildRevision: 1,
		arguments: []
	};
	const child = {
		...parent,
		invocation: 'primary',
		parent: 'entry',
		seed: 4294967295,
		arguments: [
			{ key: 'width', input: { kind: 'number', unit: 'm', min: 1, max: 3, value: 2 } },
			{ key: 'finish', input: { kind: 'enum', choices: ['warm', 'plain'], value: 'warm' } }
		]
	};
	const approvedOrigins = [parent, child];
	const context = { ...capture(plan), approvedOrigins };
	const result = build(plan, context);
	const changes = result.proposal.changes;
	const origin = owner(changes, 'primary');
	assert.deepEqual(link(changes, origin, 'parent'), address(owner(changes, 'entry')));
	assert.deepEqual(link(changes, owner(changes, 'primary/root'), 'origin'), address(origin));
	assert.equal(assignments(changes, origin).seed.value, -1);
	const outputs = changes.filter(
		(c) => c.kind === 'create' && c.parent.handle === origin && c.parent.fields[0] === 'outputs'
	);
	const turns = outputs.filter(
		({ handle }) => assignments(changes, handle).key.value === 'primary/pivot_turn'
	);
	assert.deepEqual(
		turns.map(
			({ handle }) => assignments(changes, link(changes, handle, 'member').handle).segment.value
		),
		[0, 1]
	);
	const width = owner(changes, 'width');
	assert.deepEqual(assignments(changes, width).number_value, { kind: 'float', value: 2 });
	assert.equal(assignments(changes, width).unit.value, 'm');
	assert.equal(result.cost.outputBytes, Buffer.byteLength(JSON.stringify(result.proposal)));
	rows(plan).reverse();
	approvedOrigins.reverse();
	child.arguments.reverse();
	assert.deepEqual(build(plan, context), result);
	assert.throws(() => build({ ...plan, approvedOrigins }, context), /known field/);
	assert.throws(
		() => build(plan, { ...context, approvedOrigins: [{ ...child, parent: 'missing' }] }),
		/Unapproved parent/
	);
	assert.throws(
		() => build(plan, { ...context, approvedOrigins: [child, { ...parent, parent: 'primary' }] }),
		/cycle/
	);
	assert.throws(
		() => build(plan, { ...context, approvedOrigins: [child, parent, parent] }),
		/Duplicate recipe origin/
	);
	assert.throws(
		() =>
			build(plan, {
				...context,
				approvedOrigins: [
					parent,
					{
						...child,
						arguments: [{ key: 'anchor', input: { kind: 'reference', value: 'primary/root' } }]
					}
				]
			}),
		/Unapproved recipe argument reference/
	);
});

test('insertion checks captured uniform tracks as well as local conflicts', () => {
	const { world, ...plan } = structuredClone(unnamed.plan);
	plan.scope = 'add';
	const track = find(plan, 'pivot_turn');
	Object.assign(track, {
		target: { role: 'global' },
		space: 'world',
		property: 'intensity',
		channel: 'number',
		unit: 'scalar',
		interpolation: 'linear',
		keys: [{ timeS: 0, value: 1 }]
	});
	const existing = {
		...track,
		key: 'prior/lights',
		handle: 'old',
		overrides: [],
		interval: { startS: 1, endS: 4 }
	};
	const snapshot = {
		world,
		seed: plan.seed,
		durationS: plan.durationS,
		fps: plan.fps,
		origins: [],
		rows: [existing]
	};
	const context = { ...capture(plan), snapshot };
	assert.throws(() => build(plan, context), /Overlapping override/);
	track.interval.endS = 1;
	assert.equal(build(plan, context).cost.tracks, 1);
});

test('cyclic and sparse inputs are bounded and serialization hooks cannot replace a plan', () => {
	const plan = structuredClone(ship.plan);
	const context = capture(plan);
	Object.defineProperty(plan, 'toJSON', {
		value: () => {
			throw new Error('serialization hook');
		}
	});
	assert.deepEqual(build(plan, context), build(ship.plan));
	plan.placements.push(plan);
	assert.throws(() => build(plan, context), /nesting/);
	plan.placements = new Array(limits.inputBytes + 2);
	assert.throws(() => build(plan, context), /inputBytes budget/);
});

test('invalid slots fail closed before any fields can escape', () => {
	const plan = ship.plan;
	assert.throws(() => build(plan, { ...capture(plan), cues: new Map() }), /Missing cue/);
	assert.throws(() => build(plan, { ...capture(plan), clips: new Map() }), /Missing clip/);
	const context = capture(plan);
	assert.throws(
		() => build(plan, { ...context, settings: context.cues.get('primary/entry') }),
		/Duplicate captured/
	);
});

test('malformed fragments, corrupt graphs and unsupported bindings fail without mutations', () => {
	const reject = (fixture, change, error) => {
		const plan = structuredClone(fixture.plan);
		const context = capture(plan);
		change(plan, (id) => find(plan, id));
		const before = structuredClone(plan);
		assert.throws(() => build(freeze(plan), context), error);
		assert.deepEqual(plan, before);
	};
	reject(ship, (p) => p.placements.push(p.placements[0]), /Duplicate invocation/);
	reject(ship, (p) => rows(p).push(rows(p)[0]), /Duplicate member/);
	reject(ship, (p) => (p.seed = -1), /unsigned seed/);
	reject(ship, (p) => (p.world.fog.density = Infinity), /finite JSON/);
	reject(ship, (p) => (p.world.background.kind = 'constructor'), /variant/);
	reject(ship, (p) => (p.world.ground.enabled = 1), /boolean/);
	reject(ship, (p) => (p.world.gravityDirection = [0, 0, 0]), /direction/);
	reject(ship, (p, r) => (r('body').parent = 'primary/left'), /local key/);
	reject(ship, (p, r) => (r('body').id = 'aaaaaabb-1111-2222-3333-444444444444'), /local key/);
	reject(ship, (p, r) => (r('body').label = '🚀'.repeat(33)), /label/);
	reject(ship, (p, r) => (r('body').code = 'void 0'), /known field/);
	reject(ship, (p, r) => (r('body').kind = 'script'), /variant/);
	reject(ship, (p, r) => (r('body').scale = 0), /positive/);
	reject(ship, (p, r) => (r('body').pivot = [0, 0]), /list/);
	reject(ship, (p, r) => (r('body').parent = 'body'), /cycle/);
	reject(ship, (p, r) => Object.assign(r('body'), { parent: 'right', enabled: false }), /cycle/);
	reject(ship, (p, r) => (r('body_skin').material = 'body'), /expected local material/);
	reject(ship, (p, r) => (r('body_skin').geometry = 'absent'), /expected local geometry/);
	reject(ship, (p, r) => (r('right_skin').entity = 'left'), /Duplicate drawable/);
	reject(ship, (p, r) => (r('paint').color[1] = 1.1), /fraction/);
	reject(ship, (p, r) => (r('left_pin').axis = [0, 0, 0]), /direction/);
	reject(ship, (p, r) => (r('left_pin').minDeg = 120), /joint limits/);
	reject(ship, (p, r) => (r('left_pin').child = 'body'), /direct child/);
	reject(ship, (p, r) => (r('left_pin').child = 'right'), /Duplicate joint/);
	reject(ship, (p, r) => (r('camera').near = 100), /clipping/);
	reject(ship, (p, r) => (r('follow').targets = []), /framing target/);
	reject(ship, (p, r) => (r('follow').interval.endS = 6), /interval/);
	reject(ship, (p, r) => (r('entry').atS = 5), /Cue/);
	reject(ship, (p, r) => r('body_turn').keys.reverse(), /span/);
	reject(ship, (p, r) => r('body_turn').keys.splice(1, 0, r('body_turn').keys[0]), /Unordered/);
	reject(ship, (p, r) => (r('body_turn').property = 'enabled'), /Unsupported track/);
	reject(ship, (p, r) => (r('body_turn').interpolation = 'linear'), /angular/);
	reject(ship, (p, r) => (r('body_turn').target.role = 'foreign'), /variant/);
	reject(ship, (p, r) => (r('left_turn').target.entity = 'body'), /Overlapping/);
	reject(unnamed, (p, r) => (r('pair').members[1].key = 'a'), /Duplicate instance key/);
	reject(unnamed, (p, r) => (r('pair').members[1].entity = 'first'), /Duplicate instance/);
	reject(unnamed, (p, r) => (r('pitch').input.value = 5), /range/);
	reject(unnamed, (p, r) => (r('pitch').input.kind = 'integer'), /integer/);
	reject(
		unnamed,
		(p, r) => (r('pitch').input = { kind: 'enum', value: 'a', choices: ['b'] }),
		/control choice/
	);
	reject(
		unnamed,
		(p, r) => (r('pitch').input = { kind: 'enum', value: 'a', choices: ['a', 'a'] }),
		/Duplicate control choice/
	);
	reject(
		unnamed,
		(p, r) => (r('pitch').input = { kind: 'reference', value: 'pitch' }),
		/control reference/
	);
	reject(house, (p, r) => (r('angle').input.unit = 'm'), /Unsupported live/);
	reject(house, (p, r) => (r('angle').input.value = [0, 1, 0]), /control range/);
	reject(house, (p, r) => (r('angle').binding.property = 'parent'), /Unsupported live/);
	reject(house, (p, r) => rows(p).push({ ...r('angle'), id: 'other' }), /Duplicate live/);
});

test('each allowance accepts exact capacity and rejects one over including UTF-8 and expansion', () => {
	const plan = structuredClone(unnamed.plan);
	find(plan, 'root').label = 'Élément "🚀"';
	find(plan, 'block').shape = { kind: 'resource', resource: 'mesh', bytes: 4097 };
	find(plan, 'pair').layout = {
		kind: 'path',
		points: [
			[0, 0, 0],
			[1, 0, 0],
			[2, 0, 0]
		]
	};
	const context = {
		...capture(plan),
		resources: new Map([['mesh', { kind: 'geometry', bytes: 4097 }]])
	};
	const result = build(plan, context);
	const { cost } = result;
	assert.equal(cost.inputBytes, Buffer.byteLength(JSON.stringify(plan)));
	assert.equal(cost.outputBytes, Buffer.byteLength(JSON.stringify(result.proposal)));
	assert.deepEqual(
		[
			cost.transforms,
			cost.components,
			cost.drawables,
			cost.lights,
			cost.instances,
			cost.samples,
			cost.geometryBytes
		],
		[5, 9, 2, 1, 2, 3, 4097]
	);
	assert.deepEqual(build(plan, context, cost), result);
	for (const [name, value] of Object.entries(cost)) {
		assert(value > 0, name);
		assert.throws(
			() => build(plan, context, { ...cost, [name]: value - 1 }),
			new RegExp(name + ' budget')
		);
		assert.throws(() => build(plan, context, { ...cost, [name]: NaN }), /Invalid allowance/);
	}
	find(plan, 'block').shape.bytes = 1;
	assert.throws(() => build(plan, context), /Unapproved geometry/);
});

test('the wire cap applies even with loose caller limits and deep chains are iterative', () => {
	const plan = structuredClone(ship.plan);
	const root = find(plan, 'body');
	plan.placements[0].fragment.rows = Array.from({ length: 2000 }, (_, i) => ({
		...root,
		id: 'e' + i,
		...(i === 1999 ? {} : { parent: 'e' + (i + 1) })
	}));
	const high = Object.fromEntries(Object.keys(limits).map((key) => [key, 10000000]));
	assert.throws(() => build(plan, capture(plan), { ...high, depth: 1999 }), /depth budget/);
	assert.throws(() => build(plan, capture(plan), high), /changes budget/);
});
