import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveArguments } from '../sdk/arguments.ts';

const spec = (key, kind, fields) => ({ key, kind, label: key, required: true, ...fields });
const inputs = [
	spec('copies', 'integer', { unit: 'scalar', min: 1, max: 8, default: 3 }),
	spec('shadows', 'bool', { default: false }),
	spec('finish', 'enum', { choices: ['bare', 'painted'], default: 'bare' }),
	spec('paint', 'color', { default: [0.2, 0.3, 0.4, 1] }),
	spec('axis', 'vector', {
		unit: 'direction',
		min: [-1, -1, -1],
		max: [1, 1, 1],
		default: [0, 1, 0]
	}),
	spec('socket', 'reference', { target: 'socket' })
];
const approved = [{ handle: 'captured-socket', label: 'Socket', type: 'socket' }];
const selected = { key: 'socket', kind: 'reference', value: 'captured-socket' };

test('provider inputs preserve typed defaults and approved references', () => {
	const result = resolveArguments(
		inputs,
		[selected, { key: 'finish', kind: 'enum', value: 'painted' }],
		approved
	);
	assert.deepEqual(
		[...result.values()].map(({ value }) => value),
		[3, false, 'painted', [0.2, 0.3, 0.4, 1], [0, 1, 0], 'captured-socket']
	);
	assert.throws(() => resolveArguments(inputs, [selected]), /Invalid argument value for socket/);
	assert.throws(
		() => resolveArguments(inputs, [selected], [{ ...approved[0], type: 'entity' }]),
		/Invalid argument value for socket/
	);
});

test('provider inputs reject invalid lane values and ambiguous specifications', () => {
	for (const value of [
		{ key: 'copies', kind: 'integer', unit: 'scalar', value: 1.5 },
		{ key: 'axis', kind: 'vector', unit: 'direction', value: [0.1, 0, 0] },
		{ key: 'finish', kind: 'enum', value: 'glossy' },
		{ key: 'paint', kind: 'color', value: [0, 0, 0, 2] }
	])
		assert.throws(
			() => resolveArguments(inputs, [selected, value], approved),
			/Invalid argument value/
		);
	assert.throws(
		() => resolveArguments([...inputs, inputs[0]], [selected], approved),
		/repeated input key/
	);
	assert.throws(
		() => resolveArguments([spec('finish', 'enum', { choices: ['bare', 'bare'] })], []),
		/Invalid input choices/
	);
	assert.throws(
		() => resolveArguments([spec('copies', 'integer', { unit: 'scalar', min: 6, max: 3 })], []),
		/Invalid input range/
	);
});
