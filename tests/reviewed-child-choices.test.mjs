import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { resolveSavedChildren } from '../scene/stage/reviewed-child-choices.ts';

const fingerprint = (text) => createHash('sha256').update(text).digest('hex');
const route = {
	contract: 'studio.previs.recipe@1',
	implementation: 'lab.mechanisms:hinged-panels',
	childInputs: ['section']
};
const option = (choice, revision, handle) => ({
	choice: choice.repeat(64),
	catalogRevision: revision.repeat(64),
	handle: handle.repeat(64)
});
const first = option('a', 'b', 'c');
const second = option('d', 'e', 'f');
const catalog = (...options) => ({
	childOptions(contract, implementation, slot) {
		assert.deepEqual(
			[contract, implementation, slot],
			[route.contract, route.implementation, 'section']
		);
		return options;
	}
});
const saved = [{ input: 'section', choice: first.choice }];

test('a saved choice binds a fresh scoped handle from the current catalog', () => {
	const fresh = { ...first, handle: '1'.repeat(64), catalogRevision: '2'.repeat(64) };
	assert.deepEqual(resolveSavedChildren(route, catalog(fresh, second), saved), [
		{ input: 'section', handle: fresh.handle }
	]);
});

test('a missing choice or slot is never replaced implicitly', () => {
	assert.deepEqual(resolveSavedChildren(route, catalog(second)), []);
	assert.throws(
		() => resolveSavedChildren(route, catalog(second), saved),
		/changed or is unavailable/
	);
	assert.throws(
		() => resolveSavedChildren({ ...route, childInputs: [] }, catalog(first), saved),
		/slot is unavailable/
	);
});

test('a saved choice remains resolvable in a large catalog', () => {
	const others = Array.from({ length: 70 }, (_, index) => ({
		...second,
		choice: fingerprint(`choice-${index}`)
	}));
	assert.deepEqual(resolveSavedChildren(route, catalog(...others, first), saved), [
		{ input: 'section', handle: first.handle }
	]);
});
