import assert from 'node:assert/strict';
import test from 'node:test';
import { prepare, problems } from '../generation.ts';
import { initialPose } from '../pose.ts';
import { composeScript } from '../custom.ts';
import { materialize, composeGeneration, sampleGeneration, planRequest } from '../materialize.ts';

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

test('scene context shares compact base poses and repeats omissions in repair feedback', () => {
	const request = {
		...brief,
		currentScene: {
			rows: [
				{
					name: 'orb',
					group: 'props',
					context: { shape: [1] },
					values: {
						position: [1 / 3, 1, 1],
						color: [1, 0, 0, 1],
						power: [3],
						vertices: [2],
						from: [0]
					}
				}
			],
			added: ['orb', 'hidden'],
			removed: ['ball'],
			disabled: ['hidden']
		}
	};
	const prompt = JSON.parse(prepare(request).input);
	assert.deepEqual(prompt.currentScene.objects, [
		{ id: 'orb', shape: 'sphere', group: 'props', position: [0.33333, 1, 1], color: [1, 0, 0] }
	]);
	assert(!('currentScene' in JSON.parse(prepare(brief).input)));
	const draft = composeGeneration({ request, result: { proposal: plan } });
	assert.deepEqual(
		draft.warnings.filter((w) => /IDs/.test(w)),
		[
			'Keep manually added IDs unless directed to replace them: orb',
			'Omit disabled or removed IDs unless explicitly requested: ball'
		]
	);
	const retry = JSON.parse(planRequest({ ...request, previous: plan }).input);
	assert.deepEqual(retry.currentScene, prompt.currentScene);
	assert.deepEqual(retry.repair.diagnostics, draft.warnings);
});

test('a single explicitly named object has a stable requested ID through repair', () => {
	const request = { ...brief, description: 'A red sphere named ball.' };
	assert.equal(JSON.parse(prepare(request).input).requestedObjectId, 'ball');
	const proposal = {
		...plan,
		objects: [{ ...ball, id: 'b1' }],
		actions: [{ ...action, target: 'b1' }]
	};
	const result = composeGeneration({ request, result: { proposal } });
	assert.match(result.warnings[0], /requested object id "ball"/);
	assert.deepEqual(
		JSON.parse(planRequest({ ...request, previous: proposal }).input).repair.diagnostics,
		result.warnings
	);
	assert.deepEqual(composeGeneration({ request, result: { proposal: plan } }).warnings, []);
});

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
test('requested controls stay optional, non-exclusive and present during repairs', () => {
	const empty = prepare({ ...brief, adjustable: '  ' });
	assert(!('adjustable' in JSON.parse(empty.input)));
	for (const previous of [undefined, plan]) {
		const request = prepare({
			...brief,
			previous,
			adjustable: '  background speed and wheel color  ',
			fps: 24,
			frameSize: { width: 1080, height: 1920 }
		});
		const input = JSON.parse(request.input);
		assert.equal(input.fps, 24);
		assert.equal(input.frameRatio, '9:16');
		assert.equal(input.adjustable, 'background speed and wheel color');
		assert.equal(input.backgroundSpeedKmh, 100);
		assert.match(request.instructions, /at least the requested controls/);
	}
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

test('sample actual clip endpoints, holds and both sides of a camera cut without editing the proposal', () => {
	const request = { ...brief, fps: 24 };
	const proposal = structuredClone(plan);
	const sample = (frame) => sampleGeneration({ request, proposal, frame }).settings;
	const { reviewFrames: frames } = composeGeneration({ request, result: { proposal } });
	assert(frames.includes(143) && frames.includes(144) && frames.includes(72));
	assert.deepEqual(sample(36).objects.collection[0].position.parameter.Vec3, [0.15625, 1, 0.15625]);
	assert.deepEqual(sample(72).objects.collection[0].position.parameter.Vec3, [0.5, 1, 0.5]);
	assert.deepEqual(sample(143).camera.folder.eye.parameter.Vec3, shot.eye);
	assert.deepEqual(sample(144).camera.folder.eye.parameter.Vec3, [0, 1, -3]);
	assert.deepEqual(sample(287).objects.collection[0].position.parameter.Vec3, action.to);
	assert.throws(() => sample(288), /outside/);
	assert.deepEqual(proposal, plan);
	const review = prepare({ ...request, previous: proposal, reviewFrames: frames });
	assert.match(review.instructions, /contact sheet/);
	assert.deepEqual(JSON.parse(review.input).frames, frames);
	assert(!prepare({ ...request, previous: proposal }).instructions.includes('contact sheet'));
});
test('a moving camera interpolates across cues and review sheets stay bounded', () => {
	const request = { ...brief, fps: 24, cues: brief.cues.map((c) => ({ ...c, cut: false })) };
	assert.deepEqual(
		sampleGeneration({ request, proposal: plan, frame: 72 }).settings.camera.folder.eye.parameter
			.Vec3,
		[0, 1, -4.5]
	);
	const cues = Array.from({ length: 12 }, (_, i) => ({ ...first, at: i, cut: true }));
	const proposal = { ...plan, cameras: cues.map((_, cue) => ({ ...shot, cue })) };
	const frames = composeGeneration({
		request: { ...request, cues },
		result: { proposal }
	}).reviewFrames;
	assert.equal(frames.length, 8);
	assert.deepEqual(frames, [0, 23, 24, 47, 48, 71, 72, 287]);
});

test('camera-relative feedback distinguishes screen motion from world coordinates', () => {
	const input = { ...brief, previous: plan, fps: 24, reviewFrames: [0, 72, 143, 144] };
	const coords = (request) => JSON.parse(planRequest(request).input).screenX?.ball;
	assert.equal(coords({ ...input, reviewFrames: undefined }), undefined);
	const normal = coords(input);
	assert.equal(normal[0], 0);
	assert(normal[1] > 0 && normal[1] < normal[2]);
	const reverse = { ...plan, cameras: plan.cameras.map((c) => ({ ...c, eye: [0, 1, 6] })) };
	assert(coords({ ...input, previous: reverse })[1] < 0);
	assert(coords({ ...input, roll: 180 })[1] < 0);
});

test('a reversed screen move produces the same warning in review and in a text repair', () => {
	const request = { ...brief, description: 'Move the ball from left to right.', fps: 24 };
	const proposal = { ...plan, cameras: plan.cameras.map((c) => ({ ...c, eye: [0, 1, 6] })) };
	const draft = composeGeneration({ request, result: { proposal } });
	assert.match(draft.warnings[0], /Expected left to right/);
	assert.deepEqual(
		JSON.parse(planRequest({ ...request, previous: proposal }).input).repair.diagnostics,
		draft.warnings
	);
	assert.deepEqual(composeGeneration({ request, result: { proposal: plan } }).warnings, []);
});

test('check cue deadlines, stationary motion and cut poses without treating a warning as an invalid scene', () => {
	const request = {
		...brief,
		cues: [{ ...first, motion: 'Move ball by the next cue.' }, brief.cues[1]],
		fps: 24
	};
	for (const change of [{ end: 7 }, { to: action.from }, { start: 6, end: 8 }]) {
		const proposal = {
			...plan,
			cameras: [shot, { ...shot, cue: 1 }],
			actions: [{ ...action, ...change }]
		};
		const draft = composeGeneration({ request, result: { proposal } });
		assert.deepEqual(draft.issues, []);
		assert.match(draft.warnings.join(' '), /ball to move by 6s.*0 to 144/);
		assert.match(draft.warnings.join(' '), /cut but the camera pose/);
		assert.deepEqual(
			JSON.parse(planRequest({ ...request, previous: proposal }).input).repair.diagnostics,
			draft.warnings
		);
	}
	assert.deepEqual(composeGeneration({ request, result: { proposal: plan } }).warnings, []);
});

test('sample a blocked moving object and check horizontal framing at the authored aspect', () => {
	const screen = { ...ball, id: 'screen', shape: 'box', position: [0, 1, -2], size: [4, 2, 0.2] };
	const check = (proposal, frameSize) =>
		composeGeneration({ request: { ...brief, frameSize }, result: { proposal } }).warnings;
	assert.match(
		check({ ...plan, objects: [ball, screen] })[0],
		/Frame 0: ball is blocked by screen/
	);
	assert.deepEqual(check({ ...plan, objects: [ball, { ...screen, position: [0, 1, 5] }] }), []);
	assert(
		check(plan, { width: 1920, height: 1080 }).some((w) => w.includes('cropped horizontally'))
	);
	assert(
		!check(plan, { width: 1920, height: 720 }).some((w) => w.includes('cropped horizontally'))
	);
	const pan = {
		...plan,
		cameras: plan.cameras.map((c) => ({ ...c, eye: [-2, 1, -6], target: [-2, 1, 0] }))
	};
	assert(check(pan, { width: 360, height: 720 }).some((w) => w.includes('outside the shot')));
	assert(!check(pan, { width: 1920, height: 720 }).some((w) => w.includes('outside the shot')));
});

test('repair an explicit single-subject screen move locally without changing the path, cut or constrained shots', async () => {
	for (const sign of [-1, 1]) {
		const proposal = {
			...plan,
			cameras: [
				{ ...shot, eye: [0, 1, 6 * sign] },
				{ ...plan.cameras[0], target: action.to, fov: 65 }
			]
		};
		const request = {
			...brief,
			description: sign === 1 ? 'Move left to right.' : 'Move right to left.',
			frameSize: { width: 720, height: 1280 }
		};
		const run = (changes) =>
			composeScript({ request: { ...request, ...changes }, result: { proposal } });
		assert.match((await run({})).warnings.join(' '), /Expected/);
		const revision = await run({ previous: proposal });
		assert.deepEqual(revision.warnings, []);
		assert.match(revision.summary, /Reframed/);
		assert.deepEqual(revision.proposal.actions, proposal.actions);
		assert.deepEqual(revision.proposal.cameras[1], proposal.cameras[1]);
		const fixed = await run({
			previous: proposal,
			description: request.description + ' Locked camera.'
		});
		assert.deepEqual(fixed.proposal, proposal);
	}
});

test('review samples take the short arc across the angle seam', () => {
	const proposal = {
		...plan,
		actions: [{ ...action, channel: 'rotation', from: [0, 0, 170], to: [0, 0, -170] }]
	};
	const angles = sampleGeneration({ request: brief, proposal, frame: 180 }).settings.objects
		.collection[0].rotation.parameter.Vec3;
	assert(Math.abs(Math.abs(angles[2]) - 180) < 1e-6);
});
