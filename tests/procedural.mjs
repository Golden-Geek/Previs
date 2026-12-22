import { collectionRows } from './rows.mjs';
// Run from the repository root with a fresh evidence directory and a native-video host.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { timer, inspectMotion } from './live-metrics.mjs';
import { accountEffort, animatedScene, selectModel } from './animated-scene.mjs';
import { traveler, brief } from './traveler.mjs';
import { composeGeneration, sampleGeneration } from '../materialize.ts';

const live = process.argv.slice(3).find((arg) => !arg.startsWith('--'));
const model = live || 'fixture/director';
const repaired = structuredClone(traveler);
delete repaired.script;
repaired.actions.find((a) => a.channel === 'sun').target = 'sun';
const calls = [],
	images = [];
const server = createServer(async (req, res) => {
	res.setHeader('content-type', 'application/json');
	if (req.url === '/api/v1/models')
		return res.end(
			JSON.stringify({
				models: [
					{
						type: 'llm',
						key: model,
						capabilities: { vision: true },
						loaded_instances: [{ id: model }]
					}
				]
			})
		);
	assert.equal(req.url, '/v1/chat/completions');
	let raw = '';
	for await (const chunk of req) raw += chunk;
	const payload = JSON.parse(raw);
	const fields = payload.response_format.json_schema.schema.properties;
	assert(!('script' in fields));
	for (const vector of [
		fields.objects.items.properties.position,
		fields.cameras.items.properties.eye,
		fields.actions.items.properties.to
	]) {
		assert.equal(vector.minItems, 3);
		assert.equal(vector.maxItems, 3);
	}
	assert(!('maxItems' in fields.objects));
	const content = payload.messages[1].content;
	if (Array.isArray(content)) images.push(content[0].image_url.url);
	calls.push(JSON.parse(Array.isArray(content) ? content[1].text : content));
	const output = structuredClone(repaired);
	if (calls.length === 1) output.actions[0].target = 'unknown';
	// Both revisions produce the same routing warning, even though the
	// proposal changed and the host needs to render the frames again.
	if (calls.length === 3) output.actions.find((a) => a.channel === 'sun').target = 'light';
	res.end(
		JSON.stringify({
			choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }],
			usage: { prompt_tokens: 128, completion_tokens: 1024 }
		})
	);
});
const scene = await animatedScene(!!accountEffort());
const {
	native,
	root,
	proof,
	errors,
	post,
	intent,
	set,
	refresh,
	node,
	children,
	child,
	verifyHost,
	page,
	operation,
	items,
	seq,
	seek,
	undo,
	create,
	check,
	measure
} = scene;
const clock = timer(proof);
const dialog = page
	.locator('.gc-confirmation-dialog')
	.filter({ has: page.locator('#media-generation-title') });
const button = (name) => dialog.getByRole('button', { name, exact: true });
async function wait(name) {
	await button(name).or(button('Close')).first().waitFor({ timeout: 30000 });
	assert.equal(await button('Close').count(), 0, await dialog.innerText());
}
try {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	const graph = await post('snapshot', { scope: 'wholeGraph' });
	const providers = graph.nodes.find((n) => n.decl_id === 'ai_providers');
	await refresh();
	assert.equal(child(providers, 'provider').data.param.value.Enum, 'lm_studio');
	const local = child(providers, 'lm_studio');
	const follow = process.argv.includes('--follow') ? 'walker' : '';
	const skipReasoning = !!live && process.argv.includes('--skip-reasoning');
	if (skipReasoning) await set(child(local, 'skip_reasoning'), { Bool: true });
	if (!live) {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		await set(child(local, 'port'), { Int: server.address().port });
	}
	await selectModel(scene, providers, model);
	const ref = await create('previs'),
		{ media } = ref;
	const settings = () => child(child(node(media), 'parameters'), 'extension_settings');
	const objects = () => collectionRows(children, child(settings(), 'objects'));
	const layers = () => items(seq(ref), 'clips');
	const cues = () => items(child(seq(ref), 'cues'), 'cue');
	const original = objects()[0].uuid;
	const directions = child(settings(), 'directions');
	if (follow) await set(child(directions, 'follow'), { Str: follow });
	await set(child(directions, 'visual_review'), { Bool: true });
	await set(child(directions, 'description'), {
		Str:
			brief.description +
			(live
				? ' Use one traveler, one flock, one grove, one ridge and a gold ring. Use position actions for the traveler and flock from 0 to 12 seconds. Animate world sun.'
				: '')
	});
	await set(child(directions, 'seed'), { Int: brief.seed });
	await set(child(seq(ref), 'duration_ms'), { Float: 12000 });
	for (const cue of [...brief.cues].reverse()) {
		const before = cues().map((c) => c.uuid);
		await intent({
			kind: 'createUserItem',
			parent: child(seq(ref), 'cues').node_id,
			node_type: 'golden.timeline.cue',
			initial_params: []
		});
		await refresh();
		const current = cues().find((c) => !before.includes(c.uuid));
		await set(child(current, 'time_ms'), { Float: cue.at * 1000 });
		const fields = child(current, 'extension_settings');
		for (const k of ['scene', 'motion', 'camera']) await set(child(fields, k), { Str: cue[k] });
		await set(child(fields, 'cut'), { Bool: cue.cut });
	}
	await refresh();
	const { guard, input } = await operation('mediaGenerationInputs', { media });
	assert.equal(input.follow, follow);
	assert.equal(input.duration, 12);
	assert.equal(input.cues.length, 3);
	async function generate() {
		await page
			.locator(
				'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
			)
			.first()
			.getByRole('button', { name: 'Generate with AI', exact: true })
			.click();
		await clock.click(button('Generate'));
	}
	if (live) {
		const rounds = [];
		proof.live = { model, skipReasoning, follow, rounds };
		const checkpoint = () =>
			writeFile(path.join(root, 'live.json'), JSON.stringify(proof, null, 2) + '\n');
		const sheet = async (name) => {
			await button('Apply changes')
				.or(dialog.getByText('The scene needs corrections.', { exact: true }))
				.or(button('Request repair'))
				.or(button('Close'))
				.first()
				.waitFor({ timeout: 240000 });
			const text = await dialog.innerText();
			clock.stop(name, text);
			console.log(name, text.slice(-500));
			rounds.push(text);
			await checkpoint();
			// A repeated warning can stop further rounds while a valid revision
			// is still rendering. Only the review actions signal a usable sheet.
			if (await button('Apply changes').count()) {
				const url = await dialog
					.getByRole('img', { name: 'Draft frames in timeline order' })
					.getAttribute('src');
				await writeFile(path.join(root, name + '.jpg'), Buffer.from(url.split(',')[1], 'base64'));
			} else assert(await button('Request repair').count(), text);
			assert.equal(await button('Close').count(), 0, text);
		};
		await generate();
		await sheet('first');
		for (let i = 0; i < 1 && !(await button('Apply changes').count()); i++) {
			await clock.click(button('Request repair'));
			await sheet('repair' + i);
		}
		assert(await button('Review frames').count(), rounds.at(-1));
		await clock.click(button('Review frames'));
		await sheet('review');
		await button('Apply changes').click();
		await dialog.waitFor({ state: 'hidden', timeout: 30000 });
		await refresh();
		assert((await post('project-save', { path: path.join(root, 'Traveler.mapgyver') })).ok);
		proof.authored = await inspectMotion(scene, ref);
		const actors = objects().map((n) => ({
			id: child(n, 'key').data.param.value.Str,
			shape: child(n, 'shape').data.param.value.Int,
			position: child(n, 'position').data.param.value.Vec3
		}));
		const tracks = layers().flatMap((l) =>
			items(l, 'clip').flatMap((c) =>
				children(child(child(c, 'extension_settings'), 'tracks')).map((t) => [
					child(t, 'target').data.param.value.Str,
					child(t, 'property').data.param.value.Enum
				])
			)
		);
		const poses = {};
		Object.assign(proof.live, { actors, tracks, poses });
		await checkpoint();
		const walker = objects().find((obj) => child(obj, 'shape').data.param.value.Int === 10);
		assert(walker, 'Expected a walker');
		const birds = actors.filter((a) => a.shape === 9);
		const sun = child(child(settings(), 'world'), 'sun');
		for (const frame of [0, 120, 240, 360, 479, 480, 600, 719]) {
			await seek(ref, frame);
			// Discard the first preview after a seek. It can still carry the previous frame.
			let attempts = 0;
			await check(ref, 'frame-' + frame, () => ++attempts >= 3);
			const { motion } = await operation('spatialScene', { media: node(media).node_id });
			const phase = (obj) => motion.pose[child(obj, 'cycle').node_id]?.Float;
			const bird = objects().find((obj) => child(obj, 'shape').data.param.value.Int === 9);
			poses[frame] = {
				walker: phase(walker),
				bird: bird && phase(bird),
				sun: motion.pose[sun.node_id]?.Vec3
			};
		}
		await checkpoint();
		assert.match(rounds.at(-1), /The proposal (changed during review|is unchanged)/);
		assert(birds.length >= 7, 'Expected a flock');
		assert(actors.filter((a) => a.shape === 6).length >= 9, 'Expected a grove');
		assert(actors.filter((a) => a.shape === 5).length >= 5, 'Expected a ridge');
		assert(
			actors.some((a) => a.shape === 4),
			'Expected a gate'
		);
		assert(
			tracks.some(([id, channel]) => id === 'world' && channel === 'Sun'),
			'Expected world lighting'
		);
		assert(
			poses[719].walker > poses[0].walker && poses[719].bird > poses[0].bird,
			'Missing gait or wing motion'
		);
		const elevation = ({ sun }) => sun[1] / Math.hypot(...sun);
		assert(elevation(poses[719]) > elevation(poses[0]), 'Expected sunrise');
		assert(
			Object.values(proof.samples).every((s) => s.red > 10),
			'Check walker visibility in sampled frames'
		);
		proof.cases = [
			proof.provider || 'local model',
			'visual review',
			'apply',
			'groups',
			'sunrise',
			'playback'
		];
	} else {
		const draft = composeGeneration({ request: input, result: { proposal: traveler } });
		assert.deepEqual(draft.issues, []);
		const frames = draft.reviewFrames;
		console.log('draft', draft.summary, frames);
		const preview = await page.evaluate(
			(request) =>
				window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|stage_frames', {
					request: { ...request, id: crypto.randomUUID() }
				}),
			{ media, guard, proposal: traveler, frames }
		);
		const expected = (proof.staged = {});
		for (const [i, n] of frames.entries()) expected[n] = await measure(preview[i]);
		console.log('staged', expected);
		await generate();
		await wait('Request repair');
		await button('Request repair').click();
		await wait('Apply changes');
		assert.equal(calls.length, 2);
		assert.match(calls[1].repair.diagnostics.join(' '), /declared object/);
		const url = await dialog
			.getByRole('img', { name: 'Draft frames in timeline order' })
			.getAttribute('src');
		assert.deepEqual(images, []);
		await button('Review frames').click();
		await wait('Apply changes');
		assert.deepEqual(images, [url]);
		assert.deepEqual(calls.at(-1).repair.previous, repaired);
		const reviewed = await dialog.innerText();
		assert.match(reviewed, /Routed actions\[\d+\] \(sun\) to world/);
		assert.match(reviewed, /Further repairs have stopped/);
		assert.match(reviewed, /The proposal changed during review/);
		assert.equal(await button('Request repair').count(), 0);
		assert.equal(await button('Review frames').count(), 0);
		assert.deepEqual(calls.at(-1).frames, frames);
		proof.feedback = {
			requests: calls.length,
			images: images.length,
			repeatedWarning: 'stopped further rounds, revised draft available',
			diagnostics: calls[1].repair.diagnostics,
			screenX: calls.at(-1).screenX
		};
		await writeFile(path.join(root, 'contact.jpg'), Buffer.from(url.split(',')[1], 'base64'));
		await refresh();
		assert.equal(objects()[0].uuid, original);
		assert.equal(layers().length, 0);
		await button('Apply changes').click();
		await dialog.waitFor({ state: 'hidden', timeout: 30000 });
		await refresh();
		const authored = () => ({
			objects: objects().map((n) => n.uuid),
			layers: layers().map((n) => n.uuid),
			clips: layers().flatMap((n) => items(n, 'clip').map((c) => c.uuid))
		});
		const ids = authored();
		proof.counts = Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, v.length]));
		assert.deepEqual(proof.counts, {
			objects: draft.settings.objects.collection.length,
			layers: draft.layers.length,
			clips: draft.clips.length
		});
		await undo();
		await refresh();
		assert.equal(objects()[0].uuid, original);
		assert.equal(layers().length, 0);
		await intent({ kind: 'redo' });
		await refresh();
		assert.deepEqual(authored(), ids);
		proof.authored = await inspectMotion(scene, ref);
		assert.equal(proof.authored.curveEdits, 1);
		const find = (id) => objects().find((obj) => child(obj, 'key').data.param.value.Str === id);
		const matches =
			(n) =>
			({ x, y, red, floor }) =>
				Math.abs(red - expected[n].red) < Math.max(28, expected[n].red * 0.15) &&
				Math.abs(x - expected[n].x) < 4 &&
				Math.abs(y - expected[n].y) < 4 &&
				Math.abs(floor - expected[n].floor) < 8;
		const phase = (proof.stride = {});
		for (const n of frames) {
			await seek(ref, n);
			await check(ref, 'frame-' + n, matches(n));
			const { motion } = await operation('spatialScene', { media: node(media).node_id });
			const cycle = motion.pose[child(find('walker'), 'cycle').node_id].Float;
			phase[n] = cycle;
			const sample = sampleGeneration({ request: input, proposal: traveler, frame: n }).settings;
			assert(Math.abs(cycle - sample.objects.collection[0].cycle.parameter.Float) < 0.0001);
		}
		assert(phase[719] > 4);
		const project = path.join(root, 'Traveler.mapgyver');
		assert((await post('project-save', { path: project })).ok);
		await post('project-new', {});
		await post('project-load', { path: project });
		await refresh();
		assert.deepEqual(authored(), ids);
		await seek(ref, 480);
		await check(ref, 'reopened', matches(480));
		assert.equal(calls.length, 3);
		proof.cases = ['repair', 'staging', 'apply', 'undo', 'redo', 'playback', 'reopen'];
	}
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
} catch (error) {
	console.error(error, errors, native.log().slice(-800));
	await page.screenshot({ path: path.join(root, 'failed.png') }).catch(() => {});
	throw error;
} finally {
	server.close();
	await native.close();
}
