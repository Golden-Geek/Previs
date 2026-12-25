import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { childChoiceFields, resolveChildChoices } from '../scene/stage/reviewed-child-choices.ts';

const fingerprint = (text) => createHash('sha256').update(text).digest('hex');
const route = {
	contract: 'studio.previs.recipe@1',
	implementation: 'lab.mechanisms:hinged-panels',
	childInputs: ['section'],
	descriptor: { inputs: [{ key: 'child-choice-1' }] }
};
const input = { kind: 'number', key: 'child-choice-1', value: 2, unit: 'm' };
const option = (choice, revision, handle) => ({
	choice: choice.repeat(64),
	catalogRevision: revision.repeat(64),
	handle: handle.repeat(64),
	descriptor: { label: 'Tall sections' }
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

test('a picker carries stable choices and exact revisions into fresh child handles', () => {
	const [field] = childChoiceFields(route, catalog(first, second), fingerprint);
	assert.equal(field.key, 'child-choice-2');
	assert.notEqual(field.choices[0].label, field.choices[1].label);
	const selected = { kind: 'reference', key: field.key, value: field.choices[0].key };
	const fresh = { ...first, handle: '1'.repeat(64) };
	assert.deepEqual(
		resolveChildChoices(route, [input, selected], catalog(fresh, second), fingerprint),
		{
			args: [input],
			bindings: saved,
			children: [{ input: 'section', handle: fresh.handle }]
		}
	);
	const revised = { ...fresh, catalogRevision: '2'.repeat(64) };
	assert.throws(
		() => resolveChildChoices(route, [selected], catalog(revised), fingerprint),
		/changed or is unavailable/
	);
	assert.deepEqual(resolveChildChoices(route, [], catalog(revised), fingerprint, saved).children, [
		{ input: 'section', handle: revised.handle }
	]);
});

test('a missing saved child requires an explicit replacement or local baseline', () => {
	const features = catalog(second);
	const [field] = childChoiceFields(route, features, fingerprint, saved);
	assert.throws(
		() => resolveChildChoices(route, [], features, fingerprint, saved),
		/changed or is unavailable/
	);
	const selected = { kind: 'reference', key: field.key, value: field.choices[0].key };
	assert.deepEqual(resolveChildChoices(route, [input, selected], features, fingerprint, saved), {
		args: [input],
		bindings: [],
		children: []
	});
	assert.throws(
		() => resolveChildChoices(route, [selected, selected], features, fingerprint, saved),
		/Invalid child/
	);
});

test('a saved child stays selected when it falls beyond the ordinary picker limit', () => {
	const others = Array.from({ length: 70 }, (_, index) => ({
		...second,
		choice: fingerprint(`choice-${index}`),
		handle: fingerprint(`handle-${index}`)
	}));
	const features = catalog(...others, first);
	const [field] = childChoiceFields(route, features, fingerprint, saved);
	assert.equal(field.choices.length, 64);
	const current = field.choices.find(({ label }) => label.endsWith(' (saved)'));
	assert.match(current.label, /\(saved\)$/);
	assert.deepEqual(
		resolveChildChoices(
			route,
			[{ kind: 'reference', key: field.key, value: current.key }],
			features,
			fingerprint,
			saved
		).children,
		[{ input: 'section', handle: first.handle }]
	);
});
