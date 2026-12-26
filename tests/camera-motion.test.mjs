import assert from 'node:assert/strict';
import test from 'node:test';
import {
	bakeCamera,
	cameraMotionTools,
	nextCameraPlacement,
	shotKeys
} from '../scene/stage/camera-motion.ts';
import { FramingError, projectBounds } from '../scene/stage/framing.ts';

const [follow, orbit, cut] = cameraMotionTools;
const camera = { eye: [0, 0, -10], target: [0, 0, 0], fov: 60, roll: 0 };
const settings = { aspect: 0.5, margin: 0.1, metersPerUnit: 2, offset: [0.18, -0.2] };
const box = (x) => ({ min: [x - 1, -0.5, -0.5], max: [x + 1, 0.5, 0.5] });
const at = (keys, frame) => keys.find((key) => key.frame === frame);
const within = (value, expected, tolerance = 0.00001) =>
	assert(Math.abs(value - expected) < tolerance);

test('follow holds the same camera direction and focus across a moving assembly', () => {
	const samples = Array.from({ length: 25 }, (_, frame) => ({ frame, bounds: box(frame / 6) }));
	const keys = shotKeys(follow, camera, settings, samples, 24, 48);
	const first = keys[0];
	assert.equal(keys.length, 13);
	for (const { eye, target, focus, frame } of keys) {
		within(eye[0] - first.eye[0], frame / 6);
		within(eye[2], first.eye[2]);
		within(target[0] - first.target[0], frame / 6);
		within(focus, first.focus);
	}
	const placement = nextCameraPlacement(new Set(['camera-shot-1']));
	const authored = bakeCamera(follow, keys, 24, placement, []);
	assert.equal(authored.timelineAppend[0].clips.at(-1).endFrame, 24);
	const roles = authored.changes.filter(({ at }) => at?.fields[0] === 'role');
	assert.equal(roles.length, (keys.length - 1) * 4);
	assert(roles.every(({ value }) => value.value === 'camera'));
	assert(!authored.changes.some(({ kind }) => kind === 'reference'));
});

test('orbit makes a world-Y turn while keeping a moving assembly at a common focus distance', () => {
	const samples = Array.from({ length: 33 }, (_, i) => ({ frame: i * 3, bounds: box(i / 8) }));
	const settingsWide = { ...settings, aspect: 2 };
	const keys = shotKeys(orbit, camera, settingsWide, samples, 48, 96);
	const heading = ({ eye, target }) => [eye[0] - target[0], eye[2] - target[2]];
	const radius = -heading(at(keys, 0))[1];
	for (const [frame, x, z] of [
		[0, 0, -radius],
		[24, -radius, 0],
		[48, 0, radius],
		[72, radius, 0],
		[96, 0, -radius]
	]) {
		const key = at(keys, frame);
		within(heading(key)[0], x);
		within(heading(key)[1], z);
		within(key.focus, keys[0].focus);
	}
});

test('a cut writes one constant frame and a shortened follow ends exactly on the timeline boundary', () => {
	const shot = shotKeys(cut, camera, settings, [{ frame: 23, bounds: box(3) }], 24, 24);
	assert.deepEqual(shot[0], { ...shot[1], frame: 23 });
	const authored = bakeCamera(cut, shot, 24, nextCameraPlacement(new Set()), []);
	assert.deepEqual(
		authored.timelineAppend[0].clips.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
		[[23, 24]]
	);
	const short = shotKeys(
		follow,
		camera,
		settings,
		[
			{ frame: 23, bounds: box(0) },
			{ frame: 24, bounds: box(1) }
		],
		24,
		24
	);
	assert.deepEqual(
		short.map(({ frame }) => frame),
		[23, 24]
	);
	assert.throws(
		() => shotKeys(cut, camera, settings, [{ frame: 24, bounds: box(3) }], 24, 24),
		(error) => error instanceof FramingError && /no available frames/.test(error.message)
	);
});

test('a camera path can diagnose the world scale of the entire shot', () => {
	const samples = [
		{ frame: 0, bounds: box(0) },
		{ frame: 1, bounds: box(5) }
	];
	assert.throws(
		() => shotKeys(follow, camera, { ...settings, metersPerUnit: 1000 }, samples, 24, 32),
		(error) => error instanceof FramingError && /Set Metres per scene unit to 10/.test(error.remedy)
	);
});

test('the audited carrier fits a 10° follow or reports a precise far-clip conflict before encoding', () => {
	const carrier = { eye: [0, 40, -900], target: [0, 40, 0], fov: 10, roll: 0 };
	const output = { aspect: 16 / 9, margin: 0.1, metersPerUnit: 1, offset: [0, 0] };
	const samples = Array.from({ length: 25 }, (_, frame) => ({
		frame,
		bounds: { min: [-75 + frame, 15, -30], max: [75 + frame, 65, 30] }
	}));
	const keys = shotKeys(follow, carrier, output, samples, 24, 48);
	for (const { frame, ...key } of keys) {
		const result = projectBounds({ ...key, roll: 0 }, output, samples[frame].bounds);
		assert.deepEqual(result.issues, []);
		assert(result.maxDepth < 1000);
		assert.equal(key.fov, 10);
	}
	assert.throws(
		() => shotKeys(follow, carrier, { ...output, aspect: 0.8 }, samples, 24, 48),
		(error) =>
			error instanceof FramingError &&
			error.code === 'infeasible-camera-fit' &&
			/^Frame 0\. At 10° vertical field of view, the bounds need [0-9.]+ m/.test(error.message) &&
			/The far clip allows less than 970\.00 m/.test(error.message)
	);
});
