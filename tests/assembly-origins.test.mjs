import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerKeys } from '../scene/provider-limits.ts';
import { detachGenerators, selectedOrigins } from '../scene/stage/assembly-origins.ts';
import { readOrigins } from '../scene/stage/read-origins.ts';
import { readScene } from '../scene/stage/read-scene.ts';

function fixture() {
	const items = [
		{ handle: 'settings', label: 'Settings', enabled: true, branch: 'root', root: 'settings' },
		{ handle: 'clip', label: 'Clip', enabled: true, branch: 'root', root: 'clip' }
	];
	const fields = [];
	const field = (handle, name, value) =>
		fields.push({
			at: { handle, fields: [name] },
			label: name,
			readOnly: false,
			value
		});
	const link = (handle, name, to) =>
		field(
			handle,
			name,
			to ? { kind: 'reference', target: { handle: to, fields: [] } } : { kind: 'reference' }
		);
	const row = (handle, owner, collection, key) => {
		items.push({
			handle,
			label: handle,
			enabled: true,
			branch: 'row',
			parent: { handle: owner, fields: [collection] }
		});
		field(handle, 'key', { kind: 'str', value: key });
	};
	const origin = (name, parent, contract = providerKeys.recipe) => {
		row(name, 'settings', 'origins', name);
		link(name, 'parent', parent);
		field(name, 'contract', { kind: 'str', value: contract });
		field(name, 'implementation', { kind: 'str', value: 'lab.recipe:part' });
		field(name, 'version', { kind: 'str', value: '1.0.0' });
		field(name, 'revision', { kind: 'str', value: 'a'.repeat(64) });
		field(name, 'minor', { kind: 'int', value: 0 });
		field(name, 'seed', { kind: 'int', value: 31 });
		field(name, 'build_revision', { kind: 'int', value: 1 });
	};
	const output = (member, owner, collection, target) => {
		const key = `${owner}/${member}`;
		row(member, collection === 'tracks' ? 'clip' : 'settings', collection, key);
		row(member + '-receipt', owner, 'outputs', key);
		link(member + '-receipt', 'member', member);
		link(member, collection === 'tracks' ? 'target' : 'origin', target ?? owner);
	};
	field('settings', 'seed', { kind: 'int', value: 31 });
	origin('assembly');
	origin('nested', 'assembly');
	origin('unrelated');
	origin('swing', undefined, providerKeys.motion);
	origin('shared', undefined, providerKeys.motion);
	output('base', 'assembly', 'entities');
	output('hinge', 'nested', 'entities');
	output('other', 'unrelated', 'entities');
	output('arm', 'swing', 'tracks', 'hinge');
	output('shared-arm', 'shared', 'tracks', 'hinge');
	output('shared-other', 'shared', 'tracks', 'other');
	row('lost-receipt', 'nested', 'outputs', 'nested/lost');
	field('lost-receipt', 'member', { kind: 'reference', unavailable: true });
	row('saved-tombstone', 'nested', 'removed', 'nested/earlier');
	return { items, fields };
}

test('selecting a nested member detaches its assembly and dedicated motion in place', () => {
	const scene = readScene(fixture());
	const { origins } = selectedOrigins(scene, ['hinge']);
	assert.deepEqual(
		origins.map(({ invocation }) => invocation),
		['assembly', 'nested']
	);
	assert.deepEqual(
		origins[1].outputs.find(({ handle }) => handle === 'lost-receipt'),
		{
			handle: 'lost-receipt',
			key: 'nested/lost'
		}
	);
	assert.deepEqual(detachGenerators(scene, ['hinge']), {
		changes: [
			{ kind: 'reference', at: { handle: 'base', fields: ['origin'] } },
			{ kind: 'reference', at: { handle: 'hinge', fields: ['origin'] } },
			{ kind: 'delete', handle: 'assembly' },
			{ kind: 'delete', handle: 'nested' },
			{ kind: 'delete', handle: 'swing' }
		]
	});
});

test('deleted logical members combine with saved tombstones while live segments stay indexed', () => {
	const capture = fixture();
	capture.items.push({
		handle: 'missing-segment',
		label: 'Missing segment',
		enabled: true,
		branch: 'row',
		parent: { handle: 'swing', fields: ['outputs'] }
	});
	capture.fields.push(
		{
			at: { handle: 'missing-segment', fields: ['key'] },
			value: { kind: 'str', value: 'swing/arm' }
		},
		{ at: { handle: 'missing-segment', fields: ['member'] }, value: { kind: 'reference' } }
	);
	const origins = readOrigins(readScene(capture).reader);
	const nested = origins.find(({ invocation }) => invocation === 'nested');
	assert.deepEqual(nested.removed, ['nested/earlier', 'nested/lost']);
	const swing = origins.find(({ invocation }) => invocation === 'swing');
	assert.deepEqual(swing.removed, []);
	assert.deepEqual(swing.members.get('swing/arm'), ['arm']);
});

test('empty selection produces a blocked review and foreign membership is rejected', () => {
	const blocked = detachGenerators(readScene(fixture()), []);
	assert.deepEqual(blocked.changes, []);
	assert.equal(blocked.review.diagnostics[0].code, 'select-generator');
	const invalid = fixture();
	invalid.fields.find(
		({ at }) => at.handle === 'base-receipt' && at.fields[0] === 'member'
	).value.target.handle = 'other';
	assert.throws(() => detachGenerators(readScene(invalid), ['base']), /Invalid authored output/);
});
