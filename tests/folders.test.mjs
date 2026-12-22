import assert from 'node:assert/strict';
import { test } from 'node:test';
import { organize, presetPath, sceneFolders } from '../folders.ts';
import { materialize, sampleGeneration } from '../materialize.ts';
import { carriage, cues, description } from './carriage-scene.mjs';
import { traveler, brief } from './traveler.mjs';

test('folder membership follows scene parts, without rewriting track targets', () => {
	const proposal = carriage();
	const request = { description, duration: 18, fps: 60, seed: 1, cues };
	const draft = materialize(proposal, request, 60);
	const rows = draft.settings.objects.collection;
	const before = structuredClone(draft);
	const paths = (settings) =>
		Object.fromEntries(
			organize(settings).objects.grouped.map(({ path, fields }) => [fields.key.parameter.Str, path])
		);
	const byId = paths(draft.settings);
	assert.equal(rows.length, 64);
	assert.deepEqual(byId.left_rack, ['Set', 'Left']);
	assert.deepEqual(byId.right_rack, ['Set', 'Right']);
	assert.deepEqual(byId.case1, ['Props', 'Luggage']);
	assert.deepEqual(byId.grip2, byId.case1);
	assert.deepEqual(byId.pole0, ['Environment', 'Passing scenery']);
	assert.deepEqual(byId.door, ['Set', 'Doors']);
	for (const frame of [0, 660, 1079])
		assert.deepEqual(paths(sampleGeneration({ proposal, request, frame }).settings), byId);
	assert.deepEqual(draft, before);
});
test('procedural sets retain a common branch, manual presets and generated lighting share a folder', () => {
	const rows = materialize(traveler, brief, 60).settings.objects.collection;
	const folders = sceneFolders(rows);
	const groups = rows
		.map((r, i) => [r.group?.parameter.Str, folders[i]])
		.filter(([g]) => g === 'swifts');
	assert.equal(groups.length, 7);
	for (const [, path] of groups) assert.deepEqual(path, ['Actors', 'Swifts']);
	for (const [i, name] of ['omni', 'spot', 'directional'].entries()) {
		const key = { parameter: { Str: 'windowLight' } },
			shape = { parameter: { Int: i + 12 } };
		assert.deepEqual(sceneFolders([{ key, shape }])[0], presetPath(name));
	}
	assert.deepEqual(presetPath('cube'), ['Props', 'Primitives']);
});
