import assert from 'node:assert/strict';
import test from 'node:test';
import { handle, invocation, localId, logicalKey, memberSeed } from '../scene/identity.ts';
import { indexPlan, indexSnapshot } from '../scene/index.ts';
import { ship, creature, house, unnamed, world } from './fixtures/scene/assemblies.ts';

const primary = invocation('primary');
const key = (id) => logicalKey(primary, localId(id));
const records = (index, kind) => [...index.values()].filter((row) => row.kind === kind);
const lookup = (index) => (id) => {
	const row = index.get(key(id));
	assert(row, 'missing ' + id);
	return row;
};
const withRows = (rows, owner = primary) => ({
	invocation: owner,
	fragment: { kind: 'fragment', rows }
});

test('one vocabulary represents four subjects without storing a brief in the plan', () => {
	for (const [example, expected] of [
		[ship, [16, 4, 3, 2]],
		[creature, [31, 10, 10, 8]],
		[house, [17, 6, 5, 2]],
		[unnamed, [14, 5, 2, 1]]
	]) {
		const { intent, plan } = example;
		const encoded = JSON.stringify(plan);
		const index = indexPlan(plan);
		assert.deepEqual(
			[index.size, ...['entity', 'surface', 'track'].map((kind) => records(index, kind).length)],
			expected
		);
		assert.equal(JSON.stringify(plan), encoded);
		assert(!encoded.includes(intent.brief));
		assert.deepEqual(indexPlan(JSON.parse(encoded)), index);
		assert(!('index' in plan));
		for (const surface of records(index, 'surface')) {
			assert.equal(index.get(surface.entity).kind, 'entity');
			assert.equal(index.get(surface.geometry).kind, 'geometry');
			assert.equal(index.get(surface.material).kind, 'material');
		}
	}
	assert.equal(creature.intent.subjects[0].name, 'Nûva');
	assert(!('name' in unnamed.intent.subjects[0]));
	assert.equal(creature.intent.constraints[0].of, 'parts');
	assert.equal(unnamed.intent.constraints[0].of, 'instances');
	assert.deepEqual(house.intent.constraints[1].amount, { value: 200, unit: 'cm' });
	assert.equal(house.intent.constraints[1].source, 'interpretation');
	assert.equal(house.intent.constraints[0].source, 'user');
});

test('one banking track carries both sides and only the selected side folds', () => {
	const index = indexPlan(ship.plan);
	const get = lookup(index);
	assert.equal(get('left').label, get('right').label);
	assert.equal(get('left').parent, key('body'));
	assert.equal(get('right').parent, key('body'));
	assert.deepEqual(
		records(index, 'track').map((track) => track.target.entity),
		[key('body'), key('left')]
	);
	assert.deepEqual(get('left_turn').interval, { startS: 2, endS: 3 });
	assert.equal(get('left_pin').child, key('left'));
	assert.equal(get('right_pin').child, key('right'));
	assert.equal(get('follow').camera, key('camera'));
	assert.equal(get('camera').rig, key('rig'));
	assert.equal(get('follow').cue, key('entry'));
	assert.deepEqual(get('follow').targets, [key('body')]);
	assert.equal(ship.plan.world.ground.enabled, false);
	assert.equal(ship.plan.world.fog.enabled, false);
});

test('six separately editable limbs alternate while the eye and jaw inherit head motion', () => {
	const index = indexPlan(creature.plan);
	const get = lookup(index);
	const legs = records(index, 'entity').filter((row) => row.label === 'Leg');
	assert.equal(legs.length, 6);
	assert.equal(new Set(legs.map((r) => r.key)).size, 6);
	assert(legs.every((row) => row.parent === key('body')));
	assert.deepEqual(
		legs.map((leg) => get(leg.id + '_turn').keys[0].timeS),
		[0, 0.5, 0.5, 0, 0, 0.5]
	);
	assert.equal(get('eye').parent, key('head'));
	assert.equal(get('jaw').parent, key('head'));
	assert.equal(get('head').parent, key('body'));
	assert.deepEqual(get('jaw').position, get('jaw_pin').position);
	assert.equal(get('jaw_turn').keys[1].value[0], 28);
	assert.equal(get('head_turn').keys[1].value[1], 35);
});

test('a hinge and roof panel move independently of the fixed walls', () => {
	const index = indexPlan(house.plan);
	const get = lookup(index);
	assert(!records(index, 'surface').some((row) => row.entity === key('root')));
	assert.deepEqual(get('door').pivot, [-0.5, 0, 0]);
	assert.deepEqual(get('door').position, get('hinge').position);
	assert.deepEqual(get('hinge').axis, [0, 1, 0]);
	assert.deepEqual(
		records(index, 'track').map((track) => [track.space, track.target.entity, track.keys[1].value]),
		[
			['local', key('door'), [0, -90, 0]],
			['local', key('panel'), [-25, 0, 0]]
		]
	);
	assert.deepEqual(get('angle').binding, {
		mode: 'live',
		target: key('door'),
		property: 'rotation'
	});
	assert.equal(get('angle').input.unit, 'deg');
});

test('unnamed assembly retains member overrides, sockets, lights and a signed multi-turn track', () => {
	const get = lookup(indexPlan(unnamed.plan));
	assert.equal(get('tip').owner, key('pivot'));
	assert.equal(get('lamp').entity, key('bulb'));
	assert.equal(get('pair').prototype, key('first'));
	assert.deepEqual(get('pair').members, [
		{ key: 'a', entity: key('first'), overrides: [] },
		{ key: 'b', entity: key('second'), overrides: ['position'] }
	]);
	assert.deepEqual(get('pitch').binding, { mode: 'rebuild', argument: 'spacing' });
	assert.equal(get('pivot_turn').interpolation, 'angular');
	assert.deepEqual(get('pivot_turn').keys[1].value, [0, 720, 0]);
});

test('invocations isolate repeated local IDs and adding or reordering siblings leaves variation stable', () => {
	const plan = ship.plan;
	const rows = plan.placements[0].fragment.rows;
	const index = indexPlan(plan);
	const added = { ...rows.find((r) => r.id === 'body'), id: 'extra' };
	const renamed = rows.map((row) => ({ ...row, label: 'Repeated' })).reverse();
	const after = indexPlan({
		...plan,
		placements: [withRows(rows, invocation('secondary')), withRows([added, ...renamed])]
	});
	assert.equal(index.get(key('body')).seedForVariation, 3609843692);
	for (const [id, row] of index) assert.deepEqual(after.get(id), { ...row, label: 'Repeated' });
	assert.equal(after.get('secondary/left').parent, 'secondary/body');
	assert.equal(after.get('secondary/left_turn').target.entity, 'secondary/left');
	assert.notEqual(
		after.get('secondary/body').seedForVariation,
		after.get('primary/body').seedForVariation
	);
	assert.notEqual(memberSeed(43, key('body')), index.get(key('body')).seedForVariation);
	assert.equal(indexPlan({ ...plan, placements: [] }).size, 0);
});

test('local IDs are unique across kinds and can never escape to another fragment', () => {
	const rows = ship.plan.placements[0].fragment.rows;
	const plan = (...placements) => ({ ...ship.plan, placements });
	assert.throws(() => indexPlan(plan(withRows(rows), withRows(rows))), /Duplicate invocation/);
	assert.throws(
		() => indexPlan(plan(withRows([...rows, { ...rows[0], id: 'body' }]))),
		/Duplicate member primary\/body/
	);
	const missing = rows.filter((row) => row.id !== 'paint');
	assert.throws(
		() => indexPlan(plan(withRows(rows, invocation('secondary')), withRows(missing))),
		/material/
	);
	const wrong = rows.map((row) => (row.id === 'left' ? { ...row, parent: 'paint' } : row));
	assert.throws(() => indexPlan(plan(withRows(wrong))), /left.parent expected local entity/);
	assert.throws(
		() => indexPlan(plan(withRows([{ ...rows[0], kind: 'subject' }]))),
		/Unknown scene record/
	);
	for (const invalid of [
		'',
		'../../part',
		'foreign/arm',
		'two words',
		'a'.repeat(65),
		'abbacdef-1111-2222-3333-0123456789ab'
	]) {
		for (const make of [localId, invocation, handle])
			assert.throws(() => make(invalid), /local key/);
	}
	for (const seed of [-1, 0.1, 2 ** 32, NaN])
		assert.throws(() => memberSeed(seed, key('body')), /scene seed/);
});

test('a new capture changes handles without changing logical ownership or retained overrides', () => {
	const entity = {
		kind: 'entity',
		label: 'Unit',
		position: [0, 0, 0],
		rotation: [0, 0, 0],
		scale: 1,
		pivot: [0, 0, 0],
		enabled: false,
		key: key('body'),
		origin: primary,
		overrides: ['scale']
	};
	const origin = {
		invocation: primary,
		provider: {
			implementation: 'lab.maker:form',
			version: '1.0.0',
			contract: 'studio.previs.recipe@1',
			minor: 0,
			revision: 'r1'
		},
		seed: 42,
		arguments: [
			{ key: 'width', input: { kind: 'number', unit: 'm', min: 0.1, max: 10, value: 1 } }
		],
		outputs: [entity.key],
		buildRevision: 1,
		removed: [key('tail')]
	};
	const capture = (...rows) => ({
		world,
		seed: 42,
		durationS: 4,
		fps: 24,
		rows,
		origins: [origin]
	});
	const first = { ...entity, handle: handle('e1') };
	const next = { ...entity, handle: handle('e2'), label: 'New name' };
	const index = indexSnapshot(capture(first));
	const refreshed = indexSnapshot(capture(next));
	assert.equal(index.byKey.get(entity.key), first);
	assert.equal(refreshed.byKey.get(entity.key), next);
	assert(!refreshed.byHandle.has(first.handle));
	assert.deepEqual(refreshed.byHandle.get(next.handle).overrides, ['scale']);
	assert.equal(refreshed.origins.get(primary), origin);
	assert.deepEqual(refreshed.origins.get(primary).removed, [key('tail')]);
	assert.throws(
		() => indexSnapshot({ ...capture(first), origins: [origin, origin] }),
		/Duplicate captured origin/
	);
	assert.throws(() => indexSnapshot(capture(first, next)), /Duplicate captured member/);
	assert.throws(
		() => indexSnapshot(capture(first, { ...first, key: key('other') })),
		/Duplicate captured handle/
	);
});
