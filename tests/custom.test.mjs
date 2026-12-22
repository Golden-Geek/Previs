import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeScript, prepareScript, sampleScript } from '../custom.ts';
import { scene, input, baked } from './kite.mjs';
import { traveler, brief } from './traveler.mjs';

const compose = (request, proposal, scripts) =>
	composeScript({ request, result: { proposal } }, scripts);
test('script opt-out selects a data-only response for prompts, references, repairs and review', () => {
	const prior = { ...scene, baked, scriptIssue: 'private diagnostic' };
	for (const request of [
		{},
		{ references: [{ caption: 'Pose' }] },
		{ previous: prior },
		{ previous: prior, visual_review: true, reviewFrames: [0, 1] }
	]) {
		const off = prepareScript({ ...input, ...request, allow_script: false });
		assert.equal(off.finishMethod, 'finish-structured');
		assert.doesNotMatch(off.instructions, /\bscript\b/i);
		assert(!off.input.includes('private diagnostic'));
		assert(!off.input.includes('"script"'));
		assert(!off.input.includes('"baked"'));
		const payload = JSON.parse(off.input);
		if (request.previous)
			assert.deepEqual(Object.keys(payload.repair.previous).sort(), [
				'actions',
				'cameras',
				'objects'
			]);
		assert.equal(off.imageCount, request.references || request.visual_review ? 1 : 0);
		const on = prepareScript({ ...input, ...request, allow_script: true });
		assert.equal(on.finishMethod, 'finish');
		assert.match(on.instructions, /Use script/);
		if (request.previous) assert.deepEqual(JSON.parse(on.input).repair.previous, scene);
	}
	assert.equal(prepareScript(brief).finishMethod, 'finish-structured');
	assert.equal(prior.script, scene.script);
});

test('the structured path does not execute code and an opt-out blocks a scripted reply', async () => {
	const never = {
		bake() {
			throw Error('unexpected script');
		}
	};
	const plain = await compose(brief, traveler, never);
	assert.equal(plain.settings.objects.collection.length, 31);
	for (const allow_script of [false, undefined]) {
		const request = { ...input, allow_script };
		const result = await compose(request, scene, never);
		assert.match(result.issues[0], /is off/);
		assert(!result.settings);
		assert.throws(
			() => sampleScript({ request, proposal: { ...scene, baked }, frame: 0 }),
			/approved/
		);
	}
	assert.match((await compose(input, scene)).issues[0], /host/);
	assert.match(
		(await compose(input, { ...scene, script: '' })).issues.join(' '),
		/at least one object/
	);
});
test('baked mesh vertices and timed motion sample without script evaluation', async () => {
	let runs = 0;
	const reply = await compose(input, scene, {
		bake(source, request) {
			runs++;
			assert(source.includes('\n' + scene.script + '\n'));
			assert.deepEqual(request, { duration: 24, seed: 1, fps: 60, cues: [6, 18] });
			return baked;
		}
	});
	assert.deepEqual(reply.issues, []);
	const obj = reply.settings.objects.collection[0];
	assert.equal(obj.shape.parameter.Int, 11);
	assert.deepEqual(obj.mesh.folder.face_7.parameter.Vec3, [5, 3, 0]);
	assert.deepEqual(obj.mesh.folder.vertex_6.parameter.Vec3, [0, 0, 0]);
	assert.equal(reply.clips.filter((c) => c.layer === 1).length, 2);
	for (const [frame, where] of [
		[0, [-2, 1.3, 0]],
		[540, [-1, 1.85, 0]],
		[720, [0, 2.4, 0]],
		[1200, [2, 1.3, 0]]
	]) {
		const settings = sampleScript({ request: input, proposal: reply.proposal, frame }).settings;
		assert.deepEqual(settings.objects.collection[0].position.parameter.Vec3, where);
	}
	const review = prepareScript({
		...input,
		visual_review: true,
		previous: reply.proposal,
		reviewFrames: reply.reviewFrames
	});
	assert(review.instructions.length < 4096);
	assert.equal(review.imageCount, 1);
	const payload = JSON.parse(review.input);
	assert.deepEqual(payload.repair.previous, scene);
	assert.equal(payload.screenX.kite.length, reply.reviewFrames.length);
	assert.equal(runs, 1);
});
test('a visual camera revision keeps structured lists and validates all revised shots', async () => {
	const request = {
		...brief,
		visual_review: true,
		reviewFrames: [0, 240, 480],
		previous: traveler
	};
	const revision = {
		objects: [],
		actions: [],
		script: '',
		cameras: traveler.cameras.map((c) => ({ ...c, fov: 50 }))
	};
	const changed = await compose(request, revision);
	assert.deepEqual(changed.issues, []);
	assert.deepEqual(changed.proposal, { ...traveler, cameras: revision.cameras });
	assert.equal(changed.settings.objects.collection.length, 31);
	assert.equal(changed.settings.camera.folder.fov.parameter.Float, 50);
	const invalid = await compose(request, { ...revision, cameras: revision.cameras.slice(1) });
	assert.match(invalid.issues.join(' '), /Missing camera/);
	assert(!invalid.settings);
	for (const action of [
		{ ...request, visual_review: false },
		{ ...request, reviewFrames: undefined },
		{ ...request, previous: undefined }
	]) {
		assert.doesNotMatch(prepareScript(action).instructions, /camera-only changes/);
		assert.match((await compose(action, revision)).issues.join(' '), /at least one object/);
	}
	const prompt = prepareScript({
		...request,
		description: 'A traveler, flock, ridge, cloudbank, grove. Animate world sun.',
		allow_script: true,
		openingFrame: true
	});
	assert.match(prompt.instructions, /camera-only changes/);
	assert(Buffer.byteLength(prompt.instructions) <= 4096);
});
test('a camera-only revision reuses the script source and validates the fresh bake', async () => {
	const previous = { ...scene, baked };
	const cameras = scene.cameras.map((camera) => ({ ...camera, fov: 55 }));
	const revision = { ...scene, cameras, script: '=' };
	const request = { ...input, previous };
	assert.match(prepareScript(request).instructions, /script "="/);
	const updated = await compose(request, revision, {
		bake(source) {
			assert(source.includes(scene.script));
			return baked;
		}
	});
	assert.deepEqual(updated.issues, []);
	assert.deepEqual(updated.proposal, { ...previous, cameras });
	const invalid = await compose(request, revision, { bake: () => ({ objects: [], actions: [] }) });
	assert.match(invalid.issues[0], /must add/);
	const off = await compose({ ...request, allow_script: false }, revision, {
		bake() {
			throw Error('disabled');
		}
	});
	assert.match(off.issues[0], /is off/);
});
test('only an opted-in visual follow-up can include an image', () => {
	const followup = { ...brief, previous: traveler, reviewFrames: [0, 30] };
	for (const request of [
		followup,
		{ ...followup, visual_review: false },
		{ ...followup, visual_review: true, review_rounds: 0 },
		{ ...followup, visual_review: true, reviewFrames: undefined },
		{ ...followup, visual_review: true, previous: undefined }
	]) {
		const prompt = prepareScript(request);
		assert.equal(prompt.imageCount, 0);
		assert(!JSON.parse(prompt.input).frames);
		assert.doesNotMatch(prompt.instructions, /labeled contact sheet/);
	}
	const opening = { ...brief, previous: traveler, openingFrame: true };
	assert.equal(prepareScript(opening).imageCount, 0);
	assert.equal(prepareScript({ ...opening, visual_review: true }).imageCount, 1);
});
test('baked output is validated before any mutation and diagnostics stay compact', async () => {
	for (const [mutate, issue] of [
		[(b) => (b.objects[0].faces[0][0] = 99), /missing vertex/],
		[(b) => (b.objects[0].faces[0] = [0, 1, 1]), /degenerate/],
		[(b) => (b.objects[0].vertices[0][1] = Infinity), /three numbers/],
		[(b) => (b.objects[0].size[2] = 0), /size/],
		[(b) => b.objects.push(b.objects[0]), /unique/],
		[(b) => (b.actions[0].target = 'absent'), /declared/],
		[(b) => (b.actions[0].end = 25), /shot/],
		[(b) => (b.actions[1].start = 10), /overlap/],
		[(b) => (b.actions[1].from = [1, 2]), /entries/],
		[(b) => (b.objects[0].unexpected = 1), /fields/],
		[(b) => b.objects[0].vertices.push(...b.objects[0].vertices), /3..8/],
		[(b) => (b.actions = Array(97).fill(b.actions[0])), /96/]
	]) {
		const copy = structuredClone(baked);
		mutate(copy);
		const out = await compose(input, scene, { bake: () => copy });
		assert.match(out.issues.join(' '), issue);
		assert(!out.settings && !out.clips);
		const repair = JSON.parse(prepareScript({ ...input, previous: out.proposal }).input).repair;
		assert.match(repair.diagnostics.join(' '), issue);
		assert.deepEqual(repair.previous, scene);
	}
});
test('script runtime failures return a safe line reference without raw exception messages', async () => {
	const reply = await compose(input, scene, {
		bake() {
			throw { code: 'script', line: 3, column: 5, message: 'secret' };
		}
	});
	assert.match(reply.issues[0], /line 2, column 5/);
	assert(!JSON.stringify(reply).includes('secret'));
	assert.throws(
		() => sampleScript({ request: input, proposal: reply.proposal, frame: 0 }),
		/approved/
	);
});

test('a script can animate structured objects and structured actions can target a new mesh', async () => {
	const proposal = {
		...scene,
		objects: [{ ...traveler.objects[0], shape: 'sphere', id: 'sunball' }],
		actions: baked.actions
	};
	const reply = await compose(input, proposal, {
		bake: () => ({
			objects: baked.objects,
			actions: [
				{
					target: 'sunball',
					channel: 'emission',
					from: [0, 0, 0],
					to: [1, 0, 0],
					start: 6,
					end: 18
				}
			]
		})
	});
	assert.deepEqual(reply.issues, []);
	assert.deepEqual(
		reply.layers.map((l) => l.label),
		['Camera', 'sunball', 'kite']
	);
	const pose = sampleScript({ request: input, proposal: reply.proposal, frame: 720 }).settings;
	const [sunball, kite] = pose.objects.collection;
	assert.equal(sunball.emission.parameter.Float, 0.5);
	assert.deepEqual(kite.position.parameter.Vec3, [0, 2.4, 0]);
	assert.deepEqual(kite.mesh.folder.vertex_4.parameter.Vec3, [0, 0.1, -0.28]);
	const repair = JSON.parse(prepareScript({ ...input, previous: reply.proposal }).input).repair;
	assert.deepEqual(repair.previous, proposal);
	assert(!repair.diagnostics.some((d) => d.includes('declared object')));
});
