import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carriage, cues, description } from './carriage-scene.mjs';
import { composeGeneration, planRequest, sampleGeneration } from '../materialize.ts';

test('reviewing a large shot out of order matches independent frame samples', () => {
	const previous = carriage();
	previous.actions.find((action) => action.target === 'pine2').start = 4;
	const request = { seed: 42, cues, duration: 18, description, fps: 60, previous };
	const project = (reviewFrames) =>
		JSON.parse(planRequest({ ...request, reviewFrames }).input).screenX;
	const frames = [720, 0, 600, 0, 360, 1079];
	const initial = project([0]);
	assert.ok(initial.pine2);
	const batch = project(frames);
	for (const [i, frame] of frames.entries()) {
		const single = project([frame]);
		for (const id of Object.keys(single)) assert.equal(batch[id][i], single[id][0]);
	}
	assert.deepEqual(project([0]), initial);
});

test('a seated observer turns exactly right at ten seconds while the countryside passes', () => {
	const request = { seed: 42, cues, duration: 18, description, fps: 60 };
	const proposal = carriage();
	const draft = composeGeneration({ request, result: { proposal } });
	assert.deepEqual(draft.issues, []);
	assert.deepEqual(draft.warnings, []);
	assert.equal(draft.settings.objects.collection.length, 64);
	assert.ok(!draft.settings.objects.collection.some((o) => o.shape.parameter.Int === 10));
	assert.deepEqual(draft.reviewFrames, [0, 300, 540, 600, 660, 720, 900, 1079]);
	let x = Infinity;
	for (const frame of [0, 20, 240, 599, 600, 601, 660, 719, 720, 721, 865, 1079]) {
		const { camera, objects } = sampleGeneration({ request, proposal, frame }).settings;
		const { eye, target, shake_clock } = camera.folder;
		const v = target.parameter.Vec3.map((n, k) => n - eye.parameter.Vec3[k]);
		assert.deepEqual(eye.parameter.Vec3, [0, 1.58, -0.2]);
		const angle = (Math.atan2(v[0], v[2]) * 180) / Math.PI;
		if (frame <= 600) assert.equal(angle, 0);
		else if (frame >= 720) assert.equal(angle, 90);
		else if (frame === 660) assert.ok(Math.abs(angle - 45) < 1e-6);
		else assert(angle > 0 && angle < 90);
		const [p, start, length] = shake_clock.parameter.Vec3;
		const time = start + length * (0.5 - Math.sin(Math.asin(1 - 2 * p) / 3));
		assert(Math.abs(time - frame / 60) < 1e-6, 'Continuous shake time through both cues');
		const pine = objects.collection.find((o) => o.key.parameter.Str === 'pine2');
		const current = pine.position.parameter.Vec3[0];
		assert(current < x);
		x = current;
	}
});
