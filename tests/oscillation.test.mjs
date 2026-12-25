import assert from 'node:assert/strict';
import test from 'node:test';
import { action } from '../scene/stage/animate.ts';
import { oscillations } from '../scene/stage/oscillation.ts';

test('a cycle has two extrema and returns to its starting value', () => {
	assert.deepEqual(oscillations(4, 4, [0]), [
		[
			{ frame: 0, value: 0 },
			{ frame: 1, value: 1 },
			{ frame: 2, value: 0 },
			{ frame: 3, value: -1 },
			{ frame: 4, value: 0 }
		]
	]);
});

test('a trimmed lane uses the same periodic knots after its phase shift', () => {
	const period = 23;
	const length = 39;
	const phases = [0, 8, 15];
	const lanes = oscillations(period, length, phases);
	const reference = new Map(lanes[0].map(({ frame, value }) => [frame % period, value]));
	for (const [index, points] of lanes.entries()) {
		assert.equal(points[0].frame, 0);
		assert.equal(points.at(-1).frame, length);
		assert(points.every((point, i) => i === 0 || point.frame > points[i - 1].frame));
		for (const point of points)
			assert.equal(point.value, reference.get((point.frame + phases[index]) % period));
	}
});

test('four phased transforms fit the reviewed timeline and package action limits', () => {
	const selected = ['part-a', 'part-b', 'part-c', 'part-d'];
	const enabled = true;
	const field = (handle, name, value) => ({
		at: { handle, fields: [name] },
		label: name,
		readOnly: false,
		value
	});
	const result = action({
		id: 'repeat-y',
		input: {
			selected,
			timeline: { fps: 24, atNs: '0', durationNs: '1875000000' },
			items: [
				{
					handle: 'settings',
					label: 'Scene',
					branch: 'root',
					root: 'settings',
					schema: 'studio.previs:scene-settings',
					enabled
				},
				...selected.map((handle) => ({
					handle,
					label: handle,
					branch: 'row',
					parent: { handle: 'settings', fields: ['entities'] },
					enabled
				}))
			],
			fields: [
				field('settings', 'seed', { kind: 'int', value: 0 }),
				...selected.flatMap((handle) => [
					field(handle, 'rotation', { kind: 'vec3', value: [0, 0, 0] }),
					field(handle, 'parent', { kind: 'reference' })
				])
			]
		}
	});
	assert.equal(result.timelineAppend.length, selected.length);
	assert(result.timelineAppend.flatMap(({ clips }) => clips).length <= 192);
	assert(result.changes.length <= 4096);
	assert(JSON.stringify(result).length <= 262144);
	for (const [index, layer] of result.timelineAppend.entries()) {
		assert.equal(layer.clips[0].startFrame, 0);
		assert.equal(layer.clips.at(-1).endFrame, 45);
		const handles = new Set(layer.clips.map(({ handle }) => handle));
		const tracks = new Set(
			result.changes
				.filter((change) => change.kind === 'create' && handles.has(change.parent.handle))
				.map(({ handle }) => handle)
		);
		const links = result.changes.filter(
			(change) => change.kind === 'reference' && tracks.has(change.at.handle)
		);
		assert.equal(links.length, layer.clips.length);
		assert(links.every(({ target }) => target.handle === selected[index]));
	}
});
