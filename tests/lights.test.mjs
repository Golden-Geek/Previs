import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare, problems, stageWarnings } from '../generation.ts';
import { sampleGeneration } from '../materialize.ts';
import { focusPrompt, validateFocus } from '../focus.ts';
import { additions } from '../custom.ts';
import { scene, input } from './kite.mjs';

const request = { ...input, description: 'A warm spotlight fades in.' };
const obj = {
	id: 'key',
	shape: 'spot',
	color: [1, 0.8, 0.5],
	size: [0.35, 0.35, 0.35],
	rotation: [-90, 0, 0],
	position: [0, 3, 0]
};
const actions = Object.entries({
	power: [0, 20],
	reach: [1, 9],
	cone: [30, 90],
	softness: [0, 1]
}).map(([channel, [from, to]]) => ({
	target: 'key',
	channel,
	start: 6,
	end: 18,
	from: [from, 0, 0],
	to: [to, 0, 0]
}));
const proposal = { objects: [obj], actions, cameras: scene.cameras };
test('named lights and scalar tracks survive composition and sample at review time', () => {
	assert.match(prepare(request).instructions, /omni, spot or directional/);
	assert.deepEqual(problems(proposal, request), []);
	assert.deepEqual(stageWarnings(request, proposal), []);
	assert.match(
		stageWarnings(request, { ...proposal, objects: [] }).join(' '),
		/Missing requested spot/
	);
	for (const [frame, expected] of [
		[0, [0, 1, 30, 0]],
		[720, [10, 5, 60, 0.5]],
		[1080, [20, 9, 90, 1]]
	]) {
		const row = sampleGeneration({ request, proposal, frame }).settings.objects.collection[0];
		assert.equal(row.shape.parameter.Int, 13);
		assert.equal(row.group.parameter.Str, 'lights');
		assert.deepEqual(
			actions.map((a) => row[a.channel].parameter.Float),
			expected
		);
	}
});
test('scripted light settings and actions respect type and range', () => {
	const bake = (fields) =>
		additions({ objects: [{ ...obj, ...fields }], actions: [] }, scene, 24).objects[0];
	assert.equal(bake({ power: 0, cone: 42 }).cone, 42);
	assert.throws(() => bake({ shape: 'directional', reach: 4 }), /compatible light/);
	assert.throws(() => bake({ softness: 1.1 }), /compatible light/);
	assert.throws(() => bake({ shape: 'box', power: 1 }), /compatible light/);
	assert.match(
		problems({ ...proposal, objects: [{ ...obj, shape: 'omni' }] }).join(' '),
		/cannot animate cone/
	);
});
test('focused edits expose only relevant light properties and validate writes', () => {
	const values = {
		power: [10],
		cone: [40],
		reach: [8],
		softness: [0.1],
		rotation: [0, 0, 0],
		position: [1, 2, 3],
		size: [1, 1, 1],
		roughness: [0.3]
	};
	const request = {
		prompt: 'Dim the fill',
		rows: [12, 13, 14, 1].map((n) => ({ context: { shape: [n] }, values }))
	};
	const rows = JSON.parse(focusPrompt(request).input).rows;
	assert.deepEqual(
		rows.map((row) => Object.keys(row.values)),
		[
			['power', 'reach', 'position'],
			['power', 'cone', 'reach', 'softness', 'rotation', 'position'],
			['power', 'rotation'],
			['rotation', 'position', 'size', 'roughness']
		]
	);
	const edit = (slot, field, value) =>
		validateFocus({ request, result: { changes: [{ slot, field, value: [value] }] } });
	assert.equal(edit(0, 'cone', 50).issue, 'Unknown or repeated selection field.');
	assert.equal(edit(1, 'cone', 180).issue, 'Invalid scalar edit for cone.');
	assert.equal(edit(2, 'reach', 20).issue, 'Unknown or repeated selection field.');
	assert.equal(edit(3, 'power', 20).issue, 'Unknown or repeated selection field.');
	assert.equal(edit(0, 'power', 4).changes[0].value[0], 4);
});
