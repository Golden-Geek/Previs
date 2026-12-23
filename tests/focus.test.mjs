import test from 'node:test';
import assert from 'node:assert/strict';
import {
	focusedChanges,
	focusedInput,
	focusHierarchy,
	resolveFocus,
	selection
} from '../../../apps/mapgyver/ui/src/lib/media/focus.ts';
import { focusPrompt, validateFocus } from '../focus.ts';

const object = {
	id: 'a',
	name: 'ball',
	label: 'Row',
	group: 'test pair',
	values: { size: { Vec3: [1, 1, 1] }, emission: { Float: 0 } }
};
const track = {
	id: 'c',
	name: 'ball',
	property: 'Position',
	clip: 'clip1',
	start: 1,
	duration: 4,
	values: { from: { Vec3: [0, 1, 2] }, to: { Vec3: [3, 2, 1] } }
};
const rows = [
	object,
	{ ...object, id: 'b', name: 'other' },
	track,
	{ ...track, id: 'd', clip: 'clip2' }
];

test('mentions combine checked rows, quoted groups, punctuation and explicit track choices', () => {
	const resolve = (prompt, ids = []) => resolveFocus(rows, ids, prompt);
	assert.deepEqual(
		resolve('@BALL,@other', ['d']).targets.map((t) => t.id),
		['a', 'b', 'd']
	);
	assert.deepEqual(resolve('move @group:"test pair"').targets, rows.slice(0, 2));
	assert.deepEqual(resolve('@track:ball.position', ['c']).targets, [track]);
	for (const prompt of ['@track:ball.Position', '@track:ball', '@missing', '@group:ball'])
		assert.equal(resolve(prompt).errors.length, 1);
	assert.equal(resolveFocus([object, { ...object, id: 'copy' }], [], '@ball').errors.length, 1);
});
test('selection follows parameter parents and clips, skipping unrelated rows', () => {
	const graph = new Map([
		[1, { node_id: 1, uuid: 'a' }],
		[2, { node_id: 2, uuid: 'size' }],
		[3, { node_id: 3, uuid: 'clip1' }]
	]);
	const session = {
		selectedNodesIds: [1, 2, 3, 7],
		getNodeData: (id) => graph.get(id),
		graph: { state: { parentById: new Map([[2, 1]]) } }
	};
	assert.deepEqual(selection(session, rows), ['a', 'c']);
});
test('a scene revision without targets shares the objects and keeps motion tracks opt-in', () => {
	const scope = resolveFocus(rows, [], 'Brighten the scene');
	assert.equal(scope.wholeScene, true);
	assert.deepEqual(scope.targets, rows.slice(0, 2));
	assert.equal(focusedInput('Brighten the scene', scope.targets).rows.length, 2);
	assert.deepEqual(resolveFocus(rows, [], 'Brighten @missing').targets, []);
	assert.equal(resolveFocus(rows, [], 'Brighten @missing').wholeScene, false);
});
test('the revision picker keeps authored folders, selection and filtering in scene order', () => {
	const carriage = { id: 'carriage', label: 'Carriage' };
	const seats = { id: 'seats', label: 'Seats' };
	const other = { id: 'other', label: 'Seats' };
	const nested = [
		{ ...object, id: 'front', name: 'frontSeat', folders: [carriage, seats] },
		{ ...object, id: 'rear', name: 'rearSeat', folders: [carriage, seats] },
		{ ...object, id: 'spare', name: 'spareSeat', folders: [other] },
		track
	];
	const nodes = [
		[1, 'media', 'media', 'Media'],
		[2, 'carriage', 'folder', 'Carriage'],
		[3, 'seats', 'folder', 'Seats'],
		[4, 'front', 'folder', 'Front seat'],
		[5, 'rear', 'folder', 'Rear seat'],
		[6, 'other', 'folder', 'Seats'],
		[7, 'spare', 'folder', 'Spare seat'],
		[8, 'timeline', 'golden.timeline.sequence', 'Timeline'],
		[9, 'c', 'folder', 'Position']
	];
	const graph = {
		nodesById: new Map(
			nodes.map(([node_id, uuid, node_type, label]) => [
				node_id,
				{ node_id, uuid, node_type, meta: { label } }
			])
		),
		parentById: new Map([[2, 1], [3, 2], [4, 3], [5, 3], [6, 1], [7, 6], [8, 1], [9, 8]])
	};
	const { root, branches, paths } = focusHierarchy(graph, 'media', nested);
	assert.equal(root, 1);
	assert.deepEqual([...branches.keys()], [2, 3, 4, 5, 6, 7, 8, 9]);
	assert(paths.has(3));
	assert.deepEqual(branches.get(3).targets, ['front', 'rear']);
	assert.deepEqual(branches.get(6).targets, ['spare']);
	assert(branches.get(4).search.includes('carriage seats front seat'));
	assert.equal(branches.get(8).selectable, false);
	const session = {
		selectedNodesIds: [3],
		getNodeData: (id) => graph.nodesById.get(id),
		graph: { state: graph }
	};
	assert.deepEqual(selection(session, nested), ['front', 'rear']);
	assert.deepEqual(
		resolveFocus(nested, [], 'Recolor @group:"Carriage/Seats"').targets.map((row) => row.id),
		['front', 'rear']
	);
});
test('provider sees only selected values, while local patch retains UUID, kind and before value', () => {
	const request = focusedInput('  adjust  ', [track]);
	const outgoing = JSON.parse(focusPrompt(request).input);
	assert.deepEqual(outgoing, {
		prompt: 'adjust',
		rows: [
			{
				slot: 0,
				name: 'ball',
				property: 'Position',
				start: 1,
				duration: 4,
				values: { from: [0, 1, 2], to: [3, 2, 1] }
			}
		]
	});
	const good = { slot: 0, field: 'to', value: [5, 4, 3] };
	const result = { changes: [good] };
	assert.deepEqual(focusedChanges(validateFocus({ request, result }), [track]), {
		scope: ['c'],
		changes: [{ slot: 0, field: 'to', before: track.values.to, value: { Vec3: good.value } }]
	});
	for (const changes of [
		[good, good],
		[{ ...good, slot: 1 }],
		[{ ...good, field: 'size' }],
		[{ ...good, value: [2] }],
		[{ ...good, value: [NaN, 2, 3] }]
	]) {
		const rejected = validateFocus({ request, result: { changes } });
		assert.deepEqual(rejected.changes, []);
		assert.throws(() => focusedChanges(rejected, [track]), { message: rejected.issue });
		assert.throws(() => focusedChanges({ changes }, [track]));
	}
	assert.throws(
		() => focusedChanges({ changes: [{ ...good, value: [3, 2, 1] }] }, [track]),
		/already match/
	);
});
test('stage bounds apply to individual endpoints as well as static object properties', () => {
	for (const [property, value] of [
		['Fov', [150, 0, 0]],
		['Emission', [5, 1, 0]],
		['Color', [5, 1, 0]],
		['Size', [1, 0, 1]],
		['Sun', [0, 0, 0]],
		['Clock', [1, 0, 0]],
		['Position', [2000, 0, 0]]
	]) {
		const request = focusedInput('test', [
			{ ...track, property, values: { to: { Vec3: [1, 0, 0] } } }
		]);
		const rejected = validateFocus({
			request,
			result: { changes: [{ slot: 0, field: 'to', value }] }
		});
		assert.deepEqual(rejected.changes, [], property);
		assert(rejected.issue, property);
	}
});
