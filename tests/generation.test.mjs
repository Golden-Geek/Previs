import assert from 'node:assert/strict';
import test from 'node:test';
import { prepare, problems } from '../generation.ts';
import { initialPose } from '../pose.ts';
import { materialize, composeGeneration } from '../materialize.ts';

const first = { at: 0, scene: '  sunrise ', motion: '', camera: 'wide', cut: false };
const brief = {
	description: '  ',
	duration: 12,
	seed: 1,
	cues: [first, { ...first, at: 6, cut: true, camera: 'close-up' }]
};
const ball = {
	id: 'ball',
	shape: 'sphere',
	position: [0, 1, 0],
	rotation: [0, 0, 0],
	size: [2, 2, 2],
	color: [1, 0, 0]
};
const shot = { cue: 0, eye: [0, 1, -6], target: ball.position, fov: 30 };
const action = {
	target: 'ball',
	start: 0,
	end: 6,
	channel: 'position',
	from: ball.position,
	to: [1, 1, 1]
};
const plan = {
	objects: [ball],
	cameras: [{ ...shot, cue: 1, eye: [0, 1, -3] }, shot],
	actions: [action]
};

test('directions use only anonymous indices and omit unused fields', () => {
	const input = JSON.parse(
		prepare({ ...brief, cues: [{ ...first, uuid: 'private' }, brief.cues[1]], path: 'private' })
			.input
	);
	assert.deepEqual(input.cues, [
		{ index: 0, at: 0, scene: 'sunrise', camera: 'wide' },
		{ index: 1, at: 6, scene: 'sunrise', camera: 'close-up', cut: true }
	]);
	assert(!JSON.stringify(input).includes('private'));
	assert.deepEqual(JSON.parse(prepare({ ...brief, description: 'desert', cues: [] }).input).cues, [
		{ index: 0, at: 0 }
	]);
});
test('refuse empty directions and invalid cue ordering before inference', () => {
	assert.throws(() => prepare({ ...brief, cues: [] }), /description/);
	for (const at of [0, -1, 13, NaN, Infinity])
		assert.throws(() => prepare({ ...brief, cues: [first, { ...first, at }] }), /timeline/);
	for (const duration of [0, NaN, Infinity])
		assert.throws(() => prepare({ ...brief, duration }), /timeline/);
});
test('use the opening cue independent of response order and preserve the source', () => {
	const copy = structuredClone(plan);
	assert.deepEqual(problems(plan, brief), []);
	const pose = initialPose(plan, brief);
	assert.deepEqual(pose.camera.eye, { Vec3: shot.eye });
	assert.deepEqual(pose.objects[0].color, { Color: [1, 0, 0, 1] });
	assert.deepEqual(pose.objects[0].shape, { Int: 1 });
	assert.deepEqual(plan, copy);
});
test('allow adjoining clips and simultaneous channels, reject ambiguous actions', () => {
	assert.deepEqual(
		problems(
			{
				...plan,
				actions: [action, { ...action, start: 6, end: 12 }, { ...action, channel: 'rotation' }]
			},
			brief
		),
		[]
	);
	for (const [changes, pattern] of [
		[{ start: 5, end: 7 }, /overlap/],
		[{ target: 'ghost' }, /declared/],
		[{ channel: 'size' }, /size/],
		[{ channel: 'color', to: [1, 4, 0] }, /color/],
		[{ end: 0 }, /duration/],
		[{ end: 13 }, /outside/]
	])
		assert.throws(
			() => initialPose({ ...plan, actions: [action, { ...action, ...changes }] }, brief),
			pattern
		);
});
test('validate camera and object references before any pose is produced', () => {
	for (const [changes, pattern] of [
		[{ cameras: [shot] }, /Missing camera/],
		[{ cameras: [shot, shot] }, /duplicate/],
		[{ cameras: [shot, { ...shot, cue: 4 }] }, /timeline/],
		[{ cameras: [{ ...shot, eye: shot.target }] }, /distinct/],
		[{ objects: [ball, ball] }, /unique/],
		[{ objects: [{ ...ball, id: 'camera' }] }, /avoid camera/],
		[{ objects: [{ ...ball, color: [2, 0, 1] }] }, /linear RGB/],
		[{ objects: [{ ...ball, size: [1, 0, 1] }] }, /size/]
	])
		assert.throws(() => initialPose({ ...plan, ...changes }, brief), pattern);
});
test('repair reports missing movement or bad references and only describes requested images', () => {
	const cues = [{ ...first, motion: 'walk' }, brief.cues[1]];
	const previous = { ...plan, actions: [] };
	const text = prepare({ ...brief, cues, previous });
	assert.match(JSON.parse(text.input).repair.diagnostics[0], /No actions/);
	assert.doesNotMatch(text.instructions, /image/);
	const visual = prepare({
		...brief,
		cues,
		previous: { ...plan, actions: [{ ...action, target: 'ghost' }] },
		openingFrame: true
	});
	assert.match(JSON.parse(visual.input).repair.diagnostics[0], /not a declared object/);
	assert.match(visual.instructions, /opening shot/);
	assert.deepEqual(problems(previous, brief), []);
});
test('flag buried objects without overriding deliberate placement, including rotated solids', () => {
	const warnings = (changes) =>
		initialPose({ ...plan, objects: [{ ...ball, ...changes }] }, brief).warnings;
	assert.deepEqual(warnings({}), []);
	assert.match(warnings({ position: [-5, 0, 0], size: [1, 1, 1] })[0], /0.500 m/);
	for (const shape of ['box', 'cylinder', 'cone', 'sphere']) {
		assert.deepEqual(warnings({ shape, size: [4, 2, 2] }), []);
		assert.match(warnings({ shape, size: [4, 2, 2], rotation: [0, 0, 90] })[0], /1.000 m/);
	}
});
test('repair diagnostics are bounded and omit untrusted values', () => {
	const issues = problems(
		{ ...plan, actions: Array(96).fill({ ...action, target: 'untrusted', end: -1 }) },
		brief
	);
	assert.equal(issues.length, 12);
	assert(!issues.join('').includes('untrusted'));
});

test('build frame-aligned action blocks and hold the outgoing camera through a cut', () => {
	const output = materialize(plan, brief, 24);
	const [camera, motion] = output.layers;
	assert.deepEqual(
		camera.clips.map((c) => [c.startFrame, c.endFrame]),
		[
			[0, 144],
			[144, 288]
		]
	);
	const eye = (c) => c.fields.tracks.collection[0];
	assert.deepEqual(eye(camera.clips[0]).to.parameter.Vec3, shot.eye);
	assert.deepEqual(eye(camera.clips[1]).from.parameter.Vec3, plan.cameras[0].eye);
	assert.deepEqual(motion.clips[0].fields.tracks.collection[0].target.parameter, { Str: 'ball' });
	assert.equal(motion.clips[0].endFrame, 144);
	assert(!('directions' in output.settings));
	const smooth = materialize(
		plan,
		{ ...brief, cues: brief.cues.map((c) => ({ ...c, cut: false })) },
		24
	);
	assert.deepEqual(eye(smooth.layers[0].clips[0]).to.parameter.Vec3, plan.cameras[0].eye);
});

test('an empty cue bar still has a camera, and zero-frame actions fail before writing', () => {
	const draft = materialize(
		{ ...plan, cameras: [shot] },
		{ ...brief, cues: [], description: 'ball' },
		60
	);
	assert.equal(draft.layers[0].clips.length, 1);
	assert.equal(draft.layers[0].clips[0].endFrame, 720);
	assert.throws(
		() => materialize({ ...plan, actions: [{ ...action, end: 0.001 }] }, brief, 24),
		/one frame/
	);
});

test('sandbox composition keeps warnings repairable and separates invalid results from edits', () => {
	const request = { ...brief, fps: 24, review_rounds: 1 };
	const proposal = { ...plan, objects: [{ ...ball, position: [0, 0, 0] }] };
	const draft = composeGeneration({ request, result: { proposal } });
	assert.equal(draft.repairLimit, 1);
	assert.deepEqual(draft.issues, []);
	assert.match(draft.warnings[0], /below the ground/);
	assert.deepEqual(
		JSON.parse(prepare({ ...request, previous: proposal }).input).repair.diagnostics,
		draft.warnings
	);
	assert.equal(draft.settings.objects.collection[0].key.parameter.Str, 'ball');
	assert.equal(draft.clips[0].endFrame, 144);
	assert.match(draft.summary, /^1 object,/);
	const invalid = composeGeneration({ request, result: { proposal: { ...plan, cameras: [] } } });
	assert(invalid.issues.length);
	assert(!('settings' in invalid || 'layers' in invalid));
});
