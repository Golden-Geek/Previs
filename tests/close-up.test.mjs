import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeScript, prepareScript, sampleScript } from '../custom.ts';

const ruby = {
	id: 'ruby',
	shape: 'sphere',
	position: [-2, 1, 0],
	rotation: [0, 0, 0],
	size: [1, 1, 1],
	color: [1, 0, 0]
};
const wide = { cue: 0, eye: [0, 1, -8], target: [0, 1, 0], fov: 50 };
const end = [2, 1, 0];
const far = { cue: 1, eye: [2, 1, -12], target: end, fov: 50 };
const plan = {
	objects: [ruby],
	cameras: [far, wide],
	script: '',
	actions: [{ target: 'ruby', channel: 'position', start: 0, end: 6, from: ruby.position, to: end }]
};
const first = { at: 0, camera: 'Wide shot', cut: false, motion: '', scene: '' };
const cut = { at: 6, camera: 'Close-up', cut: true, motion: '', scene: '' };
const request = { description: 'A ruby.', fps: 24, duration: 12, seed: 1, cues: [first, cut] };
const compose = (proposal = plan, extra = {}) =>
	composeScript({ request: { ...request, ...extra }, result: { proposal } });
const view = (proposal, frame) => sampleScript({ request, proposal, frame }).settings.camera.folder;

test('a wider close-up produces a frame-specific diagnostic for both review paths', async () => {
	const draft = await compose();
	assert.match(draft.warnings.join(' '), /ruby.*143.*144.*67%/);
	for (const extras of [{}, { reviewFrames: [0, 100, 170], visual_review: true }]) {
		const prompt = prepareScript({ ...request, previous: plan, ...extras });
		assert.match(JSON.parse(prompt.input).repair.diagnostics.join(' '), /ruby.*143.*144.*67%/);
	}
	const zoom = { ...plan, cameras: [wide, { ...far, fov: 20 }] };
	assert.deepEqual((await compose(zoom)).warnings, []);
	const widerLens = { ...plan, cameras: [wide, { ...far, eye: [2, 1, -5], fov: 100 }] };
	assert.match((await compose(widerLens)).warnings.join(' '), /ruby.*143.*144/);
});

test('a revision fits only the incoming view and keeps the motion, FOV and outgoing shot', async () => {
	const before = structuredClone(plan);
	const fixed = await compose(plan, { previous: plan });
	assert.deepEqual(fixed.issues, []);
	assert.deepEqual(fixed.warnings, []);
	assert.match(fixed.summary, /closer shot locally/);
	assert.deepEqual(plan, before);
	assert.deepEqual(fixed.proposal.actions, plan.actions);
	assert.deepEqual(fixed.proposal.cameras[1], wide);
	assert.deepEqual(view(fixed.proposal, 143), view(plan, 143));
	const incoming = view(fixed.proposal, 144);
	assert.deepEqual(incoming.target.parameter.Vec3, end);
	assert.equal(incoming.fov.parameter.Float, far.fov);
	assert(Math.abs(incoming.eye.parameter.Vec3[2]) < 5);
	assert.deepEqual((await compose(fixed.proposal, { previous: plan })).proposal, fixed.proposal);
});

test('an angled, full-size sphere can come closer without clipping the frame', async () => {
	const proposal = {
		...plan,
		objects: [{ ...ruby, size: [2, 2, 2] }],
		cameras: [
			{ ...wide, eye: [0, 2, -8], fov: 48 },
			{ ...far, eye: [0, 2, -12], target: [0, 1, 0], fov: 48 }
		]
	};
	const result = await compose(proposal, { previous: proposal });
	assert.deepEqual(result.warnings, []);
	const shot = result.proposal.cameras[1];
	const offset = shot.eye.map((v, k) => v - shot.target[k]);
	assert(Math.abs(offset[1] * 12 + offset[2]) < 1e-6);
	const distance = Math.hypot(...offset);
	const fraction = 1 / (Math.sqrt(distance * distance - 1) * Math.tan((24 * Math.PI) / 180));
	assert(Math.abs(fraction - 0.7) < 1e-6);
});

test('honor authored constraints, negations, cut boundaries and named subjects', async () => {
	for (const extra of [
		{ references: [{ caption: 'exact composition' }] },
		{ description: 'Keep the camera locked.' },
		{ cues: [first, { ...cut, camera: 'Closer shot, FOV 50' }] },
		{ currentScene: { rows: [], added: [], disabled: [], removed: [] } },
		{ frameSize: { width: 160, height: 1920 } }
	]) {
		const result = await compose(plan, { previous: plan, ...extra });
		assert.deepEqual(result.proposal, extra.references ? { ...plan, referenceGuided: true } : plan);
		assert.match(result.warnings.join(' '), /ruby.*143.*144/);
	}
	for (const change of [{ cut: false }, { camera: 'Avoid a close-up' }, { camera: 'Wide shot' }]) {
		assert.doesNotMatch(
			(await compose(plan, { cues: [first, { ...cut, ...change }] })).warnings.join(' '),
			/143.*144/
		);
	}
	const pair = { ...plan, objects: [ruby, { ...ruby, id: 'other', position: [-4, 1, 4] }] };
	assert.doesNotMatch((await compose(pair)).warnings.join(' '), /143.*144/);
	const named = await compose(pair, {
		cues: [first, { ...cut, camera: 'Close-up of @ruby' }],
		previous: pair
	});
	assert.match(named.warnings.join(' '), /ruby.*143.*144/);
	assert.deepEqual(named.proposal, pair);
});

test('sample animated size at the cut even when the subject has no position block', async () => {
	const still = { ...ruby, position: end };
	const growing = {
		...plan,
		objects: [still],
		actions: [
			{ ...plan.actions[0], start: 6, end: 7, channel: 'size', from: [3, 3, 3], to: [3, 3, 3] }
		]
	};
	assert.deepEqual((await compose(growing)).warnings, []);
	assert.match((await compose({ ...growing, actions: [] })).warnings.join(' '), /143.*144/);
});

test('detect and refit loose and clipped shots even when the subject grew across the cut', async () => {
	for (const [eye, target, frameSize, issue] of [
		[[2, 1, -5.8], end, { width: 1920, height: 1080 }, /under 20%/],
		[[2, 1, -0.9], end, { width: 1920, height: 720 }, /cropped vertically/],
		[[2, 1, -1.6], end, { width: 880, height: 1280 }, /cropped horizontally/],
		[[2, 1.5, -2], [2, 1.5, 0], { width: 1920, height: 1080 }, /cropped vertically/]
	]) {
		const proposal = { ...plan, cameras: [wide, { ...far, eye, target }] };
		const before = await compose(proposal, { frameSize });
		assert.match(before.warnings.join(' '), issue);
		const after = await compose(proposal, { frameSize, previous: proposal });
		assert.deepEqual(after.warnings, []);
		assert.match(after.summary, /closer shot locally/);
		assert.deepEqual(after.proposal.actions, plan.actions);
		assert.deepEqual(after.proposal.cameras[0], wide);
		assert.deepEqual(after.proposal.cameras[1].target, end);
	}
});

test('frustum checks use the rotated primitive and respect constrained composition', async () => {
	const shape = { ...ruby, shape: 'box', size: [2, 0.4, 0.2] };
	const shot = { ...far, eye: [2, 1, -2] };
	const proposal = { ...plan, objects: [shape], cameras: [wide, shot] };
	const extra = { frameSize: { width: 1600, height: 900 } };
	assert.deepEqual((await compose(proposal, extra)).warnings, []);
	const rotated = { ...proposal, objects: [{ ...shape, rotation: [0, 0, 90] }] };
	const result = await compose(rotated, {
		...extra,
		previous: rotated,
		references: [{ caption: 'locked angle' }]
	});
	assert.match(result.warnings.join(' '), /cropped vertically/);
	assert.deepEqual(result.proposal, { ...rotated, referenceGuided: true });
	const loose = { ...plan, cameras: [wide, { ...far, eye: [2, 1, -5.8] }] };
	assert.deepEqual(
		(await compose(loose, { cues: [first, { ...cut, camera: 'Tighter shot' }] })).warnings,
		[]
	);
});
