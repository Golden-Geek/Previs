import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeScript, prepareScript, sampleScript } from '../custom.ts';
import { composeGeneration } from '../materialize.ts';

const request = {
	description: 'One sphere named ruby moves from left to right.',
	duration: 30,
	seed: 1,
	fps: 60,
	cues: [
		{
			at: 6,
			scene: 'Ruby starts on the left.',
			motion: 'Move to the right by the next cue.',
			camera: 'Wide shot',
			cut: false
		},
		{ at: 18, scene: 'End on the right.', motion: 'Stop moving.', camera: 'Close-up', cut: true }
	]
};
const object = {
	id: 'ruby',
	shape: 'sphere',
	position: [-3, 1, 0],
	rotation: [0, 0, 0],
	size: [2, 2, 2],
	color: [1, 0, 0]
};
const move = {
	target: 'ruby',
	channel: 'position',
	start: 6,
	end: 18,
	from: object.position,
	to: [3, 1, 0]
};
const plan = {
	objects: [object],
	actions: [move],
	script: '',
	cameras: [
		{ cue: 0, eye: [0, 1, -8], target: [0, 1, 0], fov: 48 },
		{ cue: 1, eye: [3, 1, -5], target: [3, 1, 0], fov: 48 }
	]
};
const jump = { ...plan, objects: [{ ...object, position: [0, 1, 0] }] };
const empty = { ...plan, actions: [] };
const compose = (proposal, changes = {}) =>
	composeScript({ request: { ...request, ...changes }, result: { proposal } });
const position = (proposal, frame) =>
	sampleScript({ request, proposal, frame }).settings.objects.collection[0].position.parameter.Vec3;

test('the first animated frame is checked against the preceding pose without mutating the response', async () => {
	const original = structuredClone(jump);
	const draft = composeGeneration({ request, result: { proposal: jump } });
	assert.match(draft.warnings.join(' '), /ruby.*359.*360/);
	const fixed = await compose(jump);
	assert.match(fixed.summary, /opening pose/i);
	assert.deepEqual(fixed.warnings, []);
	assert.deepEqual(position(fixed.proposal, 0), move.from);
	assert.deepEqual(position(fixed.proposal, 359), position(fixed.proposal, 360));
	assert.deepEqual(position(fixed.proposal, 1080), move.to);
	assert.deepEqual(fixed.proposal.cameras, plan.cameras);
	assert.deepEqual(fixed.proposal.actions, plan.actions);
	assert.deepEqual(jump, original);
});

test('reject a new opening jump before a reviewed or repaired draft can replace good motion', async () => {
	for (const extra of [{}, { visual_review: true, reviewFrames: [0, 359, 360, 1079, 1080] }]) {
		const rejected = await compose(jump, { previous: plan, ...extra });
		assert.match(rejected.issues.join(' '), /ruby.*359.*360/);
		assert(!rejected.settings);
	}
	const cross = await compose(
		{ ...jump, actions: [{ ...move, from: [-2, 1, 0] }] },
		{ fps: 24, previous: plan }
	);
	assert.match(cross.issues[0], /143.*144/);
});

test('compare baked tracks with structured motion in either direction', async () => {
	const previous = { ...empty, script: 'move()', baked: { objects: [], actions: [move] } };
	assert.match((await compose(jump, { previous })).issues[0], /359.*360/);
	const revised = await composeScript(
		{
			request: { ...request, previous: plan, allow_script: true },
			result: { proposal: { ...jump, actions: [], script: 'move()' } }
		},
		{ bake: () => previous.baked }
	);
	assert.match(revised.issues[0], /359.*360/);
});

test('cuts, explicit teleports, frame zero and continuous split tracks retain authored positions', async () => {
	for (const changes of [
		{ cues: [{ ...request.cues[0], cut: true }, request.cues[1]] },
		{ description: 'Teleport to the left, then move from left to right.' }
	]) {
		const out = await compose(jump, { previous: plan, ...changes });
		assert.deepEqual(out.proposal, jump);
		assert.deepEqual(out.issues, []);
		assert.doesNotMatch(out.warnings.join(' '), /359/);
	}
	const split = {
		...jump,
		actions: [move, { ...move, start: 0, end: 6, from: [1, 1, 0], to: move.from }]
	};
	for (const proposal of [split, { ...jump, actions: [{ ...move, start: 0 }] }]) {
		const out = await compose(proposal, { previous: plan });
		assert.deepEqual(out.proposal, proposal);
		assert.deepEqual(out.issues, []);
	}
});

test('repair a missing directed move only after a failed attempt and recompile editable tracks', async () => {
	const first = await compose(empty);
	assert.match(first.issues[0], /No actions/);
	const hint = JSON.parse(prepareScript({ ...request, previous: empty }).input);
	assert.match(hint.repair.diagnostics.join(' '), /ruby.*position.*6.*18/);
	for (const sign of [-1, 1]) {
		const req =
			sign === 1
				? request
				: JSON.parse(
						JSON.stringify(request).replace(/left|right/g, (s) => (s === 'left' ? 'right' : 'left'))
					);
		const repaired = await compose(empty, { ...req, previous: empty });
		assert.deepEqual(repaired.issues, []);
		assert.deepEqual(repaired.warnings, []);
		assert.match(repaired.summary, /position block/i);
		const [a] = repaired.proposal.actions;
		assert.equal(a.target, object.id);
		assert.deepEqual([a.start, a.end], [6, 18]);
		assert.deepEqual(a.from, object.position);
		assert((a.to[0] - a.from[0]) * sign > 0);
		assert.deepEqual(
			repaired.clips.map((c) => [c.startFrame, c.endFrame]),
			[
				[0, 360],
				[360, 1080],
				[1080, 1800],
				[360, 1080]
			]
		);
		assert.deepEqual(position(repaired.proposal, 359), position(repaired.proposal, 360));
		assert.deepEqual(position(repaired.proposal, 1080), a.to);
		assert.deepEqual(repaired.proposal.cameras[1].target, a.to);
	}
	assert.equal(empty.actions.length, 0);
});

test('no invented action for ambiguous, constrained, scripted or previously valid scenes', async () => {
	const [first, second] = request.cues;
	for (const changes of [
		{ previous: plan },
		{ follow: 'ruby' },
		{ references: [{ caption: 'Match the pose' }] },
		{ roll: 10 },
		{ reviewFrames: [0, 360] },
		{ currentScene: { rows: [], added: [], disabled: [], removed: [] } },
		{ description: 'Keep the camera locked. Move from left to right.' },
		{ description: 'Move left to right by 4 meters.' },
		{ description: 'Move left to right and then right to left.' },
		{ description: 'Do not move left to right.' },
		{ cues: [{ ...first, motion: 'Move up.' }, second] },
		{ cues: [first, { ...second, cut: false }] },
		{ cues: [first, { ...second, scene: 'End on the left.' }] }
	]) {
		const out = await compose(empty, { previous: empty, ...changes });
		assert(out.issues.length, JSON.stringify(changes));
		assert.equal(out.proposal.actions.length, 0);
	}
	const other = { ...empty, objects: [object, { ...object, id: 'twin' }] };
	assert((await compose(other, { previous: other })).issues.length);
	const forbidden = await compose({ ...empty, script: 'return {};' }, { previous: empty });
	assert.match(forbidden.issues[0], /JavaScript is off/);
});
