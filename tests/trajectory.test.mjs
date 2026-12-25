import assert from 'node:assert/strict';
import test from 'node:test';
import { forwardAngles } from '../scene/stage/frames.ts';
import { orbitPoints, pathPoints, timeSpans } from '../scene/stage/trajectory.ts';

test('ordered path spans preserve the authored pivots at frame-aligned times', () => {
	const start = [0, 0, 0];
	const corner = [0, 0, 1];
	const end = [3, 0, 1];
	const route = pathPoints(start, [start, corner, end]);
	assert.deepEqual(timeSpans(route, 7, 47), [
		{ startFrame: 7, endFrame: 17, from: start, to: corner },
		{ startFrame: 17, endFrame: 47, from: corner, to: end }
	]);
	assert.deepEqual(
		timeSpans(route, 7, 9).map(({ endFrame }) => endFrame),
		[8, 9]
	);
	assert.throws(() => timeSpans(route, 7, 8), /at least one frame/);
	assert.throws(() => timeSpans([start, corner, corner], 0, 10), /distinct/);
	assert.deepEqual(forwardAngles([0, 1, 0]), [-90, 0, 0]);
	assert.equal(forwardAngles([-1, 0, 0])[1], -90);
});

test('every orbit axis preserves height and meets the chord tolerance', () => {
	const center = [7, -3, 1];
	const start = [10, 1, 6];
	for (const axis of [0, 1, 2]) {
		const points = orbitPoints(start, center, axis);
		assert.equal(points.length, 17);
		assert.deepEqual(points.at(-1), start);
		const u = (axis + 1) % 3;
		const v = (axis + 2) % 3;
		const radius = Math.hypot(start[u] - center[u], start[v] - center[v]);
		for (const [index, to] of points.slice(1).entries()) {
			const from = points[index];
			const midpoint = from.map((value, i) => (value + to[i]) / 2);
			assert.equal(midpoint[axis], start[axis]);
			const error = radius - Math.hypot(midpoint[u] - center[u], midpoint[v] - center[v]);
			assert(error < 0.02 * radius);
		}
		assert.deepEqual(
			timeSpans(points, 0, 16).map(({ endFrame }) => endFrame),
			Array.from({ length: 16 }, (_, i) => i + 1)
		);
	}
	assert.throws(() => orbitPoints([7, 0, 1], center, 1), /away from the selected axis/);
});
