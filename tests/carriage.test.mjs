import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carriage, cues, description } from './carriage-scene.mjs';
import { composeGeneration, planRequest, sampleGeneration, stagePosition } from '../materialize.ts';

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

test('check staged yaw and lens against a timed camera turn and feed back both measurements', () => {
	const request = { seed: 42, cues, duration: 18, description, fps: 60 };
	const proposal = carriage();
	proposal.cameras[2].target = [-4, 1.58, -0.2];
	proposal.cameras[2].fov = 65;
	const result = composeGeneration({ request, result: { proposal } });
	assert.match(result.warnings[0], /10s to 12s needs a 90 degree right turn.*yaw -90/);
	assert.match(result.warnings[1], /FOV 41.*720/);
	for (const frames of [undefined, result.reviewFrames]) {
		const payload = JSON.parse(
			planRequest({ ...request, previous: proposal, reviewFrames: frames }).input
		);
		assert.deepEqual(payload.repair.diagnostics, result.warnings);
	}
	const cut = { ...request, cues: cues.map((c, i) => ({ ...c, cut: i === 2 })) };
	assert.match(
		composeGeneration({ request: cut, result: { proposal: carriage() } }).warnings[0],
		/incoming cut/
	);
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
		assert.equal(stagePosition(pine, 0)[0], 23);
		const distance = ((frame / 60) * 100) / 3.6;
		const wraps = (23 - stagePosition(pine, 100)[0] - distance) / 82;
		assert.ok(Math.abs(wraps - Math.round(wraps)) < 1e-8);
	}
});

test('passing scenery keeps physical speed through the turn and wraps outside the windows', () => {
	const request = { seed: 42, cues, duration: 18, description, fps: 60, background_speed: 100 };
	const proposal = carriage();
	const prompt = planRequest(request);
	assert.equal(JSON.parse(prompt.input).backgroundSpeedKmh, 100);
	assert.match(prompt.instructions, /channel "passing"/);
	const last = new Map();
	for (let frame = 0; frame < 1080; frame++) {
		const { objects } = sampleGeneration({ request, proposal, frame }).settings;
		const landmarks = objects.collection.filter((o) => o.passing);
		assert.equal(landmarks.length, 14);
		for (const speed of [0, 50, 100, 250, 500]) {
			for (const o of landmarks) {
				const key = o.key.parameter.Str + '/' + speed;
				const [x, , z] = stagePosition(o, speed);
				const period = Math.abs(o.passing.parameter.Vec3[2]);
				if (frame) {
					const distance = last.get(key) - x;
					if (distance < -period / 2) {
						const [width, , length] = o.size.parameter.Vec3;
						// At the wrap point both copies must be behind the end walls.
						assert.ok(
							Math.min(x, -last.get(key)) - width / 2 >
								(4.5 * (Math.abs(z) + length / 2 + 0.2)) / (z > 0 ? 1.96 : 1.56),
							key
						);
					}
					assert.ok(
						Math.abs(distance + (distance < -period / 2 ? period : 0) - speed / 3.6 / 60) < 1e-7,
						key
					);
				}
				last.set(key, x);
			}
		}
	}
});

test('repair prompts use the chosen speed and flag a missing passing track without moving static scenes', () => {
	const previous = carriage();
	const request = {
		seed: 42,
		cues,
		duration: 18,
		description,
		fps: 60,
		previous,
		reviewFrames: [0, 6]
	};
	const review = (background_speed) =>
		JSON.parse(planRequest({ ...request, background_speed }).input);
	const stopped = review(0);
	assert.equal(stopped.backgroundSpeedKmh, 0);
	assert.equal(stopped.screenX.pine2[0], stopped.screenX.pine2[1]);
	const moving = review(135);
	assert.equal(moving.backgroundSpeedKmh, 135);
	assert.ok(moving.screenX.pine2[0] > moving.screenX.pine2[1]);
	previous.actions = previous.actions.filter((a) => a.channel !== 'passing');
	assert.match(review(100).repair.diagnostics.join(' '), /Background speed/);
	const still = planRequest({
		...request,
		description: 'An empty train at a station.',
		cues: cues.map((cue) => ({ ...cue, motion: '' }))
	});
	assert.doesNotMatch(still.instructions, /channel "passing"/);
	assert.equal(JSON.parse(still.input).backgroundSpeedKmh, undefined);
});

test('passing actions can run in either direction and have a single well-defined repeat per landmark', () => {
	const request = { seed: 42, cues, duration: 18, description, fps: 60 };
	const proposal = carriage();
	const pole = proposal.actions.find((a) => a.target === 'pole0');
	pole.to[0] = 34;
	const { objects } = sampleGeneration({ request, proposal, frame: 6 }).settings;
	const row = objects.collection.find((o) => o.key.parameter.Str === 'pole0');
	assert.ok(Math.abs(stagePosition(row, 100)[0] - 5 - 100 / 36) < 1e-6);
	pole.to[0] = 0;
	assert.match(composeGeneration({ request, result: { proposal } }).issues[0], /signed repeat/);
	pole.to[0] = 34;
	pole.end = 9;
	proposal.actions.push({ ...pole, start: 9, end: 18 });
	assert.match(
		composeGeneration({ request, result: { proposal } }).issues[0],
		/continuous passing/
	);
});
