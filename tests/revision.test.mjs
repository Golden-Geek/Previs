import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeScript, prepareScript, sampleScript } from '../custom.ts';

const ruby = {
	id: 'ruby',
	shape: 'sphere',
	size: [2, 2, 2],
	rotation: [0, 0, 0],
	position: [-3, 1, 0],
	color: [1, 0, 0]
};
const path = {
	target: ruby.id,
	channel: 'position',
	start: 6,
	end: 18,
	from: ruby.position,
	to: [3, 1, 0]
};
const wide = { cue: 0, eye: [0, 1, -8], target: [0, 1, 0], fov: 48 };
const close = { cue: 1, eye: [3, 1, -5], target: [3, 1, 0], fov: 48 };
const plan = { objects: [ruby], actions: [path], cameras: [wide, close], script: '' };
const brief = {
	description: 'One red sphere named ruby moves from left to right.',
	duration: 30,
	seed: 1,
	fps: 60,
	frameSize: { width: 1920, height: 1080 },
	cues: [
		{
			at: 6,
			scene: 'Ruby starts on the left.',
			motion: 'Move right by the next cue.',
			camera: 'Wide shot',
			cut: false
		},
		{ at: 18, scene: 'End on the right.', motion: 'Stop moving.', camera: 'Close-up', cut: true }
	]
};
const review = { visual_review: true, reviewFrames: [0, 180, 360, 720, 1079, 1080, 1440, 1799] };
const compose = (proposal, changes = {}, scripts) =>
	composeScript(
		{ request: { ...brief, previous: plan, ...review, ...changes }, result: { proposal } },
		scripts
	);
const shift = (x) => ({ ...wide, eye: [x, 1, -8], target: [x, 1, 0] });
const revision = (x) => ({ ...plan, cameras: [shift(x), close] });
function rejected(out, pattern) {
	assert.match(out.issues.join(' '), pattern);
	assert(!out.settings && !out.clips && !out.layers);
}

test('reframe the last wide frame even if motion and its starting side are correct', async () => {
	const original = revision(-2.6);
	const first = await compose(original, { previous: undefined });
	assert.match(first.warnings.join(' '), /1079.*cropped horizontally/);
	const result = await compose(original);
	assert.deepEqual(result.issues, []);
	assert.deepEqual(result.warnings, []);
	assert.match(result.summary, /Reframed the opening/);
	assert.deepEqual(result.proposal.actions, plan.actions);
	assert.deepEqual(result.proposal.cameras[1], close);
	const camera = sampleScript({ request: brief, proposal: result.proposal, frame: 1079 }).settings
		.camera.folder;
	assert.equal(camera.target.parameter.Vec3[0], 0);
	assert.deepEqual(original.cameras[0], shift(-2.6));
});

test('reject a clipped or invisible revision with a constrained lens even if the review omitted that frame', async () => {
	const fixed = { description: brief.description + ' Fixed camera.' };
	for (const extra of [
		{ reviewFrames: [0, 360, 720] },
		{ reviewFrames: undefined, visual_review: false }
	]) {
		rejected(await compose(revision(-2.6), { ...fixed, ...extra }), /1079.*cropped/);
		rejected(await compose(revision(40), { ...fixed, ...extra }), /Frame 0.*outside/);
	}
	const cameraOnly = { objects: [], actions: [], cameras: [shift(40), close], script: '' };
	rejected(await compose(cameraOnly, fixed), /Frame 0.*outside/);
});

test('compare visibility by frame when both drafts have the same warning count', async () => {
	const fixed = { description: brief.description + ' Locked camera.' };
	const prior = revision(-2.6);
	rejected(await compose(revision(2.6), { previous: prior, ...fixed }), /Frame 0.*cropped/);
	assert.deepEqual((await compose(plan, { previous: prior, ...fixed })).issues, []);
	assert.deepEqual((await compose(prior, { previous: prior, ...fixed })).issues, []);
});

test('a visual or text repair cannot undo a met deadline, cut or turn', async () => {
	const late = { ...plan, actions: [{ ...path, end: 21 }] };
	for (const extra of [{}, { reviewFrames: undefined, visual_review: false }]) {
		rejected(await compose(late, extra), /move by 18s/);
		assert.deepEqual((await compose(plan, { ...extra, previous: late })).issues, []);
	}
	const same = { ...plan, cameras: [wide, { ...wide, cue: 1 }] };
	rejected(await compose(same, { description: brief.description + ' Locked camera.' }), /cut but/);
	const cues = [
		{ ...brief.cues[0], camera: 'Turn right 90 degrees', motion: '' },
		{ ...brief.cues[1], cut: false, camera: '' }
	];
	const previous = { ...plan, cameras: [wide, { ...close, eye: [0, 1, -8], target: [1, 1, -8] }] };
	rejected(await compose(plan, { previous, cues, description: 'A ruby.' }), /90 degree right turn/);
});

test('check both structured and baked motion without re-running the earlier script', async () => {
	let runs = 0;
	const late = { ...path, end: 20 };
	const scripted = { ...plan, actions: [], script: 'move()' };
	const scripts = {
		bake() {
			runs++;
			return { objects: [], actions: [late] };
		}
	};
	rejected(await compose(scripted, { allow_script: true }, scripts), /move by 18s/);
	const previous = { ...scripted, baked: { objects: [], actions: [path] } };
	rejected(
		await compose({ ...plan, actions: [late] }, { previous, allow_script: true }, scripts),
		/move by 18s/
	);
	assert.equal(runs, 1);
});

test('an invalid prior attempt has no authority over the next valid proposal', async () => {
	const broken = { ...plan, cameras: [] };
	const fixed = { description: brief.description + ' Locked camera.' };
	const result = await compose(revision(-2.6), { previous: broken, ...fixed });
	assert.deepEqual(result.issues, []);
	assert.match(result.warnings.join(' '), /cropped horizontally/);
});

test('keep the requested subject in a busier revision and reject newly missed totals', async () => {
	const panel = { ...ruby, shape: 'box', position: [-3, 1, -4], id: 'panel' };
	const occluded = {
		...plan,
		objects: [ruby, panel],
		actions: [path, { ...path, target: 'panel', from: panel.position, to: [1, 1, -4] }]
	};
	rejected(await compose(occluded), /blocked by panel/);
	const extra = {
		...occluded,
		objects: [ruby, { ...panel, position: [0, 1, 7] }],
		actions: [path, { ...path, target: 'panel', from: [0, 1, 7], to: [2, 1, 7] }]
	};
	rejected(
		await compose(extra, { description: 'Exactly one object. Red sphere named ruby.' }),
		/exactly 1 object/
	);
	const renamed = {
		...plan,
		objects: [{ ...ruby, id: 'wrong' }],
		actions: [{ ...path, target: 'wrong' }]
	};
	rejected(await compose(renamed), /lost.*ruby/);
});

test('reject a new floor intersection and an explicitly mistimed start', async () => {
	const buried = { ...ruby, position: [-3, 0.5, 0] };
	const proposal = {
		...plan,
		objects: [buried],
		actions: [{ ...path, from: buried.position, to: [3, 0.5, 0] }]
	};
	rejected(
		await compose(proposal, { references: [{ caption: 'Keep angle' }] }),
		/below the ground/
	);
	const start = { ...brief.cues[0], motion: 'Start moving right now. Move right by the next cue.' };
	const changed = { ...plan, actions: [{ ...path, start: 0 }] };
	rejected(await compose(changed, { cues: [start, brief.cues[1]] }), /start.*frame 360/i);
});
test('a late crossing endpoint on the wrong side can be reframed without moving the path', async () => {
	const wrongSide = { ...plan, cameras: [{ ...wide, eye: [4, 1, -12], target: [4, 1, 0] }, close] };
	const result = await compose(wrongSide);
	assert.deepEqual(result.issues, []);
	assert.match(result.summary, /Reframed the opening/);
	assert.deepEqual(result.proposal.actions, plan.actions);
});

test('repair a repeated overrun only when the two cues specify an unambiguous crossing', async () => {
	const previous = { ...plan, actions: [{ ...path, start: 0, end: 30 }] };
	const revision = { ...previous, actions: [{ ...path, start: 2, end: 22 }] };
	assert.match(
		(await compose(previous, { previous: undefined })).warnings.join(' '),
		/move by 18s/
	);
	const fixed = await compose(revision, { previous });
	assert.deepEqual(fixed.issues, []);
	assert.deepEqual(fixed.warnings, []);
	assert.deepEqual(fixed.proposal.actions, [path]);
	assert.match(fixed.summary, /between the two cues/);
	for (const changes of [
		{ references: [{ caption: 'staging' }] },
		{ allow_script: true },
		{ description: 'Locked camera. Move left to right.' }
	]) {
		const untouched = await compose(revision, { previous, ...changes });
		assert.deepEqual(untouched.proposal.actions, revision.actions);
		assert.match(untouched.warnings.join(' '), /move by 18s/);
	}
});

test('recover a crossing that finishes at its start cue and leaves the subject behind the camera', async () => {
	const start = [-5, 1.5, -20],
		end = [5, 1.5, 20];
	const early = {
		...plan,
		objects: [{ ...ruby, position: start }],
		actions: [{ ...path, start: 0, end: 6, from: start, to: end }],
		cameras: [wide, { ...close, eye: [0, 1, -5], target: [0, 1, -10] }]
	};
	const first = await compose(early, { previous: undefined });
	assert.match(first.warnings.join(' '), /behind the camera/);
	const fixed = await compose(early, { previous: early });
	assert.deepEqual(fixed.issues, []);
	assert.deepEqual(fixed.warnings, []);
	assert.deepEqual(fixed.proposal.actions, [{ ...path, from: start, to: end }]);
	const opening = fixed.proposal.cameras[0];
	assert(opening.fov > wide.fov && opening.fov <= 82);
	assert(Math.hypot(...opening.eye.map((v, i) => v - opening.target[i])) < 19);
	assert.deepEqual(fixed.proposal.cameras[1].target, end);
	assert.match(fixed.summary, /between the two cues/);
	assert.match(fixed.summary, /closer shot/);
});

test('recover repeated invalid durations only for a unique crossing and revalidate everything', async () => {
	for (const interval of [
		{ start: 360, end: 1080 },
		{ start: 12, end: 12 },
		{ start: -1, end: 18 }
	]) {
		const invalid = { ...plan, actions: [{ ...path, ...interval }] };
		const first = await compose(invalid, { previous: undefined });
		assert.match(first.issues.join(' '), /outside the shot or has no duration/);
		const fixed = await compose(invalid, { previous: invalid });
		assert.deepEqual(fixed.issues, []);
		assert.deepEqual(fixed.warnings, []);
		assert.deepEqual(fixed.proposal.actions, [path]);
		assert.match(fixed.summary, /between the two cues/);
		for (const changes of [
			{ previous: plan },
			{ previous: invalid, references: [{ caption: 'angle' }] },
			{ previous: invalid, allow_script: true }
		])
			assert((await compose(invalid, changes)).issues.length);
		const broken = { ...invalid, cameras: [wide] };
		assert((await compose(broken, { previous: invalid })).issues.length);
	}
});

const reversed = {
	...plan,
	cameras: [
		{ ...wide, eye: [0, 1, 8] },
		{ ...close, eye: [3, 1, -35] }
	]
};
const omitted = { ...plan, actions: [] };

test('a failed text or image revision can recover both cameras from the retained move', async () => {
	const source = structuredClone(reversed);
	const draft = await compose(source, { previous: undefined });
	assert.match(draft.warnings.join(' '), /Expected left to right/);
	assert.match(draft.warnings.join(' '), /closer shot/);
	for (const attempt of [omitted, { ...plan, actions: [{ ...path, end: 21 }] }]) {
		for (const mode of [review, { visual_review: false, reviewFrames: undefined }]) {
			const fixed = await compose(attempt, { previous: source, ...mode });
			assert.deepEqual(fixed.issues, []);
			assert.deepEqual(fixed.warnings, []);
			assert.match(fixed.summary, /previous draft/i);
			assert.deepEqual(fixed.proposal.actions, source.actions);
			assert.deepEqual(fixed.proposal.objects, source.objects);
			assert.deepEqual(
				fixed.clips.map((c) => [c.startFrame, c.endFrame]),
				[
					[0, 360],
					[360, 1080],
					[1080, 1800],
					[360, 1080]
				]
			);
			assert(fixed.proposal.cameras[0].eye[2] < 0);
			assert.deepEqual(fixed.proposal.cameras[1].target, path.to);
			assert(fixed.proposal.cameras[1].eye[2] > -5);
			assert.equal(fixed.proposal.cameras[1].fov, close.fov);
			assert.deepEqual(source, reversed);
		}
	}
});

test('retained camera repair leaves clean shots, invalid drafts and constrained scenes alone', async () => {
	for (const change of [
		{ previous: plan },
		{ previous: { ...reversed, cameras: [wide] } },
		{ previous: { ...reversed, actions: [{ ...path, start: 0, end: 6 }] } },
		{ previous: { ...reversed, script: 'return {}' } },
		{ previous: { ...reversed, actions: [path, { ...path, channel: 'color' }] } },
		{ currentScene: { rows: [], added: [], disabled: [], removed: [] } },
		{ references: [{ caption: 'View from the stage' }] },
		{ allow_script: true },
		{ follow: 'ruby' },
		{ roll: 2 },
		{ review_rounds: 0 },
		{ description: brief.description + ' Keep the lens unchanged.' },
		{ description: brief.description + ' Fixed camera.' },
		{ cues: [{ ...brief.cues[0], motion: 'Pan with ruby.' }, brief.cues[1]] }
	]) {
		const result = await compose(omitted, { previous: reversed, ...change });
		assert(result.issues.length, JSON.stringify(change));
		assert(!result.settings);
	}
	const good = await compose(plan, { previous: reversed });
	assert.deepEqual(good.proposal, plan);
	assert.doesNotMatch(good.summary, /previous draft/i);
});

test('reference guidance survives text and visual revisions without retransmitting image metadata', async () => {
	const start = await compose(reversed, {
		previous: undefined,
		references: [{ caption: 'Private staging' }]
	});
	assert.equal(start.proposal.referenceGuided, true);
	const text = await compose(reversed, {
		previous: start.proposal,
		reviewFrames: undefined,
		visual_review: false
	});
	assert.deepEqual(text.proposal.cameras, reversed.cameras);
	assert.equal(text.proposal.referenceGuided, true);
	assert(text.warnings.length);
	const prompt = prepareScript({ ...brief, ...review, previous: text.proposal });
	assert.doesNotMatch(prompt.input, /referenceGuided|Private staging/);
	const lost = await compose(omitted, { previous: text.proposal });
	assert(lost.issues.length);
	const empty = await compose(omitted, { previous: undefined, references: [{ caption: 'Keep' }] });
	const repeat = await compose(omitted, {
		previous: empty.proposal,
		reviewFrames: undefined,
		visual_review: false
	});
	assert(repeat.issues.length);
	assert.equal(repeat.proposal.actions.length, 0);
});

const oneMove = brief.description + ' Exactly one position action.';
const middle = [0, 1, 1];
const split = {
	...reversed,
	actions: [
		{ ...path, start: 6, from: middle },
		{ ...path, start: 0, end: 6, to: middle }
	]
};
test('detect and join a generated split only when one crossing was requested', async () => {
	const start = await compose(split, { previous: undefined, description: oneMove });
	assert.match(start.warnings.join(' '), /one position action.*2/);
	assert.match(start.warnings.join(' '), /Expected left to right/);
	for (const candidate of [split, omitted]) {
		const result = await compose(candidate, { previous: split, description: oneMove });
		assert.deepEqual(result.issues, []);
		assert.deepEqual(result.warnings, []);
		assert.match(result.summary, /joined/i);
		assert.deepEqual(result.proposal.actions, [path]);
		assert.deepEqual(result.proposal.objects, plan.objects);
		assert.equal(result.clips.length, 4);
		assert(result.proposal.cameras[0].eye[2] < 0);
	}
	const goodSplit = { ...split, cameras: plan.cameras };
	rejected(
		await compose(goodSplit, { previous: plan, description: oneMove + ' Fixed camera.' }),
		/one position action/
	);
});

test('keep unrequested joins out of existing scenes, reference shots, scripts and ambiguous paths', async () => {
	for (const change of [
		{ description: brief.description },
		{ description: brief.description + ' Do not use exactly one position action.' },
		{ description: oneMove + ' Arc through the middle.' },
		{ currentScene: { rows: [], added: [], disabled: [], removed: [] } },
		{ references: [{ caption: 'Pose' }] },
		{ allow_script: true }
	]) {
		const result = await compose(split, { description: oneMove, previous: split, ...change });
		assert.deepEqual(result.proposal.actions, split.actions);
	}
	const snap = { ...split, actions: [{ ...split.actions[0], from: [1, 1, 3] }, split.actions[1]] };
	assert.deepEqual(
		(await compose(snap, { previous: snap, description: oneMove })).proposal.actions,
		snap.actions
	);
});

const timestamps = {
	...plan,
	cameras: [
		{ ...wide, cue: 0 },
		{ ...close, cue: 18 },
		{ ...wide, cue: 6 },
		{ ...close, cue: 30 }
	]
};
test('recover exact cue times only when every camera maps and extra boundary poses are duplicates', async () => {
	const start = await compose(timestamps, { previous: undefined });
	assert.match(start.issues.join(' '), /Missing camera at cue 1/);
	const retry = prepareScript({ ...brief, previous: timestamps });
	assert.match(retry.instructions, /exactly 2 cameras.*0, 1/);
	for (const cameras of [timestamps.cameras, [timestamps.cameras[1], timestamps.cameras[2]]]) {
		const result = await compose({ ...timestamps, cameras }, { previous: timestamps });
		assert.deepEqual(result.issues, []);
		assert.deepEqual(result.warnings, []);
		assert.deepEqual(result.proposal, plan);
		assert.deepEqual(
			result.clips.map((c) => [c.startFrame, c.endFrame]),
			[
				[0, 360],
				[360, 1080],
				[1080, 1800],
				[360, 1080]
			]
		);
		assert.match(result.summary, /cue times/);
	}
});
test('do not guess a camera from order or replace conflicting boundary shots', async () => {
	const [a, b, c, d] = timestamps.cameras;
	for (const cameras of [
		[a, b, c, c],
		[a, b, d],
		[a, b, c, { ...d, fov: 33 }],
		[{ ...a, target: [2, 1, 0] }, b, c, d],
		[
			{ ...c, cue: 1 },
			{ ...b, cue: 2 }
		]
	]) {
		const result = await compose({ ...timestamps, cameras }, { previous: timestamps });
		assert(result.issues.length);
		assert.deepEqual(result.proposal.cameras, cameras);
	}
	for (const extra of [
		{ previous: plan },
		{ references: [{ caption: 'camera' }] },
		{ allow_script: true },
		{ currentScene: { rows: [], added: [], disabled: [], removed: [] } }
	])
		assert((await compose(timestamps, { previous: timestamps, ...extra })).issues.length);
});
