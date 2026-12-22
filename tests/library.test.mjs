import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, traveler } from './traveler.mjs';
import { initialPose } from '../pose.ts';
import { problems, stageWarnings } from '../generation.ts';
import { shapes, vocabulary, instanceCount } from '../library.ts';
import { composeGeneration, materialize, planRequest, sampleGeneration } from '../materialize.ts';

test('route unbound sun and roll names locally and reject conflicting destinations', () => {
	const proposal = structuredClone(traveler);
	const sun = proposal.actions.find((a) => a.channel === 'sun');
	sun.target = 'sunlight';
	proposal.actions.push({
		...sun,
		target: 'lens',
		channel: 'roll',
		from: [0, 0, 0],
		to: [30, 0, 0]
	});
	const draft = composeGeneration({ request: brief, result: { proposal } });
	assert.deepEqual(draft.issues, []);
	assert.match(draft.warnings.join(' '), /sun.*world.*roll.*camera/);
	assert.equal(sample(360, proposal).camera.folder.roll.parameter.Float, 15);
	assert.deepEqual(sample(360, proposal).world.folder.sun, sample(360).world.folder.sun);
	assert.equal(sun.target, 'sunlight');
	proposal.actions.push({ ...sun, target: 'world' });
	assert.match(problems(proposal, brief).join(' '), /overlap/);
});

test('flag missing groups and proxy sunlight in both the draft and repair input', () => {
	const request = { ...brief, description: 'One ridge, one traveler. Animate world sun.' };
	const proposal = structuredClone(traveler);
	proposal.objects.find((o) => o.shape === 'flock').shape = 'bird';
	proposal.objects.find((o) => o.shape === 'ridge').shape = 'terrain';
	proposal.actions = proposal.actions.filter((a) => a.channel !== 'sun');
	proposal.objects.push({ ...proposal.objects[5], id: 'Sun', shape: 'sphere' });
	proposal.actions.push({
		target: 'Sun',
		channel: 'position',
		start: 0,
		end: 12,
		from: [0, 1, 1],
		to: [0, 5, 1]
	});
	const draft = composeGeneration({ request, result: { proposal } });
	assert.deepEqual(draft.issues, []);
	const prompt = planRequest({ ...request, previous: proposal, reviewFrames: draft.reviewFrames });
	const { repair } = JSON.parse(prompt.input);
	for (const message of [/shape "flock"/, /shape "ridge"/, /target "world", channel "sun"/]) {
		assert.match(draft.warnings.join(' '), message);
		assert.match(repair.diagnostics.join(' '), message);
	}
	assert.deepEqual(repair.previous, proposal);
	assert.deepEqual(stageWarnings(request, traveler), []);
	assert.deepEqual(
		stageWarnings(
			{ ...request, description: 'No flock. Avoid a ridge. Do not animate the sun.', cues: [] },
			proposal
		),
		[]
	);
	const still = structuredClone(traveler);
	const sun = still.actions.find((a) => a.channel === 'sun');
	sun.to = sun.from.map((v) => v * 3);
	assert.match(stageWarnings(request, still)[0], /fixed/);
});

test('diagnose a hidden or tiny traveler before applying and include the frame in a repair', () => {
	for (const [mutate, issue] of [
		[
			(plan) => {
				plan.objects[2].position = [-4, 2, -1];
			},
			/blocked by pass/
		],
		[
			(plan) => {
				plan.cameras[0].eye = [-4, 1, -80];
			},
			/under 12%/
		],
		[
			(plan) => {
				plan.cameras[0].target = [-4, 50, -6.8];
			},
			/outside the shot/
		]
	]) {
		const proposal = structuredClone(traveler);
		mutate(proposal);
		const draft = composeGeneration({ request: brief, result: { proposal } });
		assert.deepEqual(draft.issues, []);
		assert.match(draft.warnings[0], /^Frame 0: walker/);
		assert.match(draft.warnings[0], issue);
		if (/outside the shot/.test(draft.warnings[0]))
			assert.match(draft.warnings[0], /Aim near \[-4,0.9,0\]/);
		const repair = JSON.parse(
			planRequest({ ...brief, previous: proposal, reviewFrames: draft.reviewFrames }).input
		);
		assert.equal(repair.repair.diagnostics[0], draft.warnings[0]);
	}
});

const expand = (plan = traveler, seed = brief.seed) => materialize(plan, { ...brief, seed }, 60);
const sample = (frame, proposal = traveler, request = brief) =>
	sampleGeneration({ request, proposal, frame }).settings;
const group = (key, plan = traveler, seed = brief.seed) =>
	expand(plan, seed).settings.objects.collection.filter((o) => o.group?.parameter.Str === key);
const byName = (frame, id) =>
	sample(frame).objects.collection.find((o) => o.key.parameter.Str === id);
const xyz = (o) => o.position.parameter.Vec3;

test('all stage primitives and groups expand into editable rows with stable numeric shape ids', () => {
	assert.deepEqual(shapes.slice(0, 4), ['box', 'sphere', 'cylinder', 'cone']);
	const objects = vocabulary.map((shape) => ({ ...traveler.objects[0], id: shape, shape }));
	const draft = initialPose(
		{ ...traveler, objects, actions: [] },
		{ ...brief, cues: brief.cues.map((c) => ({ ...c, motion: '' })) }
	);
	assert.deepEqual(
		draft.objects.slice(0, shapes.length).map((o) => o.shape.Int),
		shapes.map((_, i) => i)
	);
	assert.equal(
		draft.objects.length,
		vocabulary.reduce((n, k) => n + instanceCount(k), 0)
	);
	assert.equal(new Set(draft.objects.map((o) => o.key.Str)).size, draft.objects.length);
	assert.deepEqual(draft, JSON.parse(JSON.stringify(draft)));
});

test('one seeded response expands deterministically and unrelated edits preserve groups', () => {
	const copy = structuredClone(traveler);
	const a = expand();
	const b = expand(copy);
	assert.deepEqual(a, b);
	assert.deepEqual(traveler, copy);
	assert.equal(a.settings.objects.collection.length, 31);
	assert.equal(a.layers.length, 16);
	assert.equal(a.layers.flatMap((l) => l.clips).length, 26);
	copy.objects.reverse();
	assert.deepEqual(group('trees', copy), group('trees'));
	assert.notDeepEqual(group('trees', copy, 34), group('trees'));
	for (const o of group('trees'))
		assert(Math.abs(xyz(o)[1] - o.size.parameter.Vec3[1] / 2) < 1e-10);
	const flock = group('swifts');
	assert.equal(new Set(flock.map((b) => b.cycle.parameter.Float)).size, 7);
	for (const bird of flock) {
		const at = xyz(byName(360, bird.key.parameter.Str));
		assert(Math.abs(at[0] - xyz(bird)[0] + 5) < 1e-8);
	}
});

test('the walker follows successive legs with continuous phase through a cut', () => {
	const a = expand().layers.find((l) => l.label === 'walker');
	const [first, second] = a.clips.map((c) => c.fields.tracks.collection);
	assert.deepEqual(
		first.map((t) => t.property.parameter.Enum),
		['Position', 'Cycle', 'Rotation']
	);
	assert.deepEqual(first[1].to, second[1].from);
	const middle = byName(240, 'walker');
	assert(Math.abs(middle.cycle.parameter.Float * 1.8 * 0.72 - Math.hypot(2.5, 0.2)) < 1e-8);
	assert.deepEqual(xyz(byName(480, 'walker')), [1, 0.9, 0.4]);
	assert.deepEqual(sample(479).camera.folder.eye.parameter.Vec3, traveler.cameras[1].eye);
	assert.deepEqual(sample(480).camera.folder.eye.parameter.Vec3, traveler.cameras[2].eye);
	const custom = {
		...traveler,
		actions: [
			...traveler.actions,
			{ target: 'walker', channel: 'rotation', from: [0, 0, 0], to: [0, 55, 0], start: 0, end: 12 }
		]
	};
	const clips = expand(custom).layers.find((l) => l.label === 'walker').clips;
	assert.equal(
		clips
			.flatMap((c) => c.fields.tracks.collection)
			.filter((t) => t.property.parameter.Enum === 'Rotation').length,
		1
	);
});

test('the camera, lighting and surface channels sample the same local track values', () => {
	const noon = sample(360);
	assert.deepEqual(noon.world.folder.grid.parameter, { Float: 0 });
	assert(Math.abs(noon.world.folder.intensity.parameter.Float - 1.085) < 1e-7);
	assert.deepEqual(noon.world.folder.sky.parameter.Color, [0.05, 0.1875, 0.39, 1]);
	assert.equal(byName(600, 'gate').emission.parameter.Float, 0.8);
	assert(Math.abs(byName(360, 'gate').roughness.parameter.Float - 0.46) < 1e-8);
	const rolling = {
		...traveler,
		actions: [
			...traveler.actions,
			{ target: 'camera', channel: 'roll', from: [0, 0, 0], to: [30, 0, 0], start: 0, end: 12 }
		]
	};
	assert.equal(sample(360, rolling).camera.folder.roll.parameter.Float, 15);
	assert.equal(sample(0).camera.folder.roll, undefined);
});

test('bad target, invalid scale, duplicate generated id and expansion limits fail without a patch', () => {
	const mutate = (fn) => {
		const copy = structuredClone(traveler);
		fn(copy);
		return copy;
	};
	for (const [proposal, reason] of [
		[mutate((p) => (p.actions[6].target = 'walker')), /world/],
		[mutate((p) => (p.actions[5].to[0] = 0)), /roughness/],
		[mutate((p) => (p.actions[8].from = [0, 0, 0])), /nonzero/],
		[mutate((p) => (p.objects[1].position[0] = 1000)), /bounds/],
		[mutate((p) => (p.objects[4].id = 'swifts_2')), /collide/],
		[
			mutate((p) =>
				p.objects.push(
					...Array.from({ length: 5 }, (_, i) => ({ ...p.objects[3], id: 'pine' + i }))
				)
			),
			/64 objects/
		],
		[
			mutate((p) =>
				p.actions.push(
					...Array.from({ length: 10 }, (_, i) => ({
						target: 'trees',
						channel: 'rotation',
						start: i,
						end: i + 1,
						from: [0, 0, 0],
						to: [0, 30, 0]
					}))
				)
			),
			/96 actions/
		]
	]) {
		const bad = composeGeneration({ request: brief, result: { proposal } });
		assert.match(bad.issues.join(' '), reason);
		assert(!bad.settings && !bad.layers && !bad.clips);
		assert.match(planRequest({ ...brief, previous: proposal }).input, reason);
	}
	assert.deepEqual(problems(traveler, brief), []);
});
test('reviewing the expanded stage sends only the compact recipe back to the model', () => {
	const draft = composeGeneration({ request: brief, result: { proposal: traveler } });
	const input = JSON.parse(
		planRequest({ ...brief, previous: traveler, reviewFrames: draft.reviewFrames }).input
	);
	assert.deepEqual(input.repair.previous, traveler);
	assert(!JSON.stringify(input).includes('swifts_2'));
	assert.equal(input.screenX.walker.length, 8);
	assert.equal(input.screenX.swifts.length, 8);
	const settings = sample(120);
	settings.objects.collection[0].position.parameter.Vec3[0] = 999;
	assert.notEqual(sample(120).objects.collection[0].position.parameter.Vec3[0], 999);
});

test('follow bakes editable cue and cut poses, holds the lead and respects free framing', () => {
	const request = { ...brief, follow: 'walker' };
	const draft = materialize(traveler, request, 60);
	assert.deepEqual(
		draft.settings.camera.folder.target.parameter.Vec3,
		traveler.objects[0].position
	);
	assert.deepEqual(
		draft.layers[0].clips.map((c) => c.startFrame),
		[0, 240, 480]
	);
	assert.match(JSON.parse(planRequest(request).input).tracking, /"walker"/);
	const sample = (frame, options = request) =>
		sampleGeneration({ request: options, proposal: traveler, frame }).settings;
	for (const frame of [0, 240, 480, 600, 719]) {
		const { camera, objects } = sample(frame);
		const center = objects.collection[0].position.parameter.Vec3;
		assert.deepEqual(camera.folder.target.parameter.Vec3, center);
		const shot = traveler.cameras[frame < 240 ? 0 : frame < 480 ? 1 : 2];
		const unit = (v) => v.map((x) => x / Math.hypot(...v));
		const offset = unit(camera.folder.eye.parameter.Vec3.map((x, k) => x - center[k]));
		const intended = unit(shot.eye.map((x, k) => x - shot.target[k]));
		assert.ok(Math.hypot(...offset.map((n, k) => n - intended[k])) < 1e-6);
	}
	assert.deepEqual(
		sample(0, brief).camera.folder.target.parameter.Vec3,
		traveler.cameras[0].target
	);
	assert.deepEqual(sample(0).camera.folder.target.parameter.Vec3, traveler.objects[0].position);
	assert.throws(() => planRequest({ ...brief, follow: 'world' }), /Follow subject/);
	assert.match(
		composeGeneration({ request: { ...request, follow: 'lost' }, result: { proposal: traveler } })
			.issues[0],
		/lost/
	);
});
test('tracking splits delayed movement and holds after it stops', () => {
	const request = { ...brief, follow: 'walker' };
	const proposal = structuredClone(traveler);
	proposal.actions[0].start = 1;
	proposal.actions[0].end = 3;
	const clips = materialize(proposal, request, 60).layers[0].clips;
	assert.deepEqual(
		clips.map((c) => c.startFrame),
		[0, 60, 180, 240, 480]
	);
	for (const frame of [0, 59, 61, 120, 175, 180, 210, 270, 479, 480, 719]) {
		const { camera, objects } = sampleGeneration({ request, proposal, frame }).settings;
		assert.deepEqual(
			camera.folder.target.parameter.Vec3,
			objects.collection[0].position.parameter.Vec3
		);
	}
});
