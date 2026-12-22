import { collectionRows } from './rows.mjs';
// Run from the repository root with a fresh evidence directory. Pass a model ID to test LM Studio.
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { accountEffort, animatedScene, selectModel } from './animated-scene.mjs';
import { inspectMotion, timer } from './live-metrics.mjs';
import { composeGeneration, materialize } from '../materialize.ts';
import { carriage, cues, description } from './carriage-scene.mjs';
import { checkScenery, measureParallax } from './scenery.mjs';
const controlled = process.argv.includes('--fixture');
const scripted = process.argv.includes('--scripted');
if (scripted) assert(controlled, 'Use --scripted with --fixture');
const selected = process.argv.slice(3).find((a) => !a.startsWith('--'));
if (controlled) assert(!selected && !accountEffort(), 'The fixture uses only its local provider');
const model = controlled ? 'fixture/carriage' : selected;
const calls = [];
const adjustable = 'Background speed, camera shake, seat color and luggage position';
const sent = [];
const server = controlled
	? createServer(async (req, res) => {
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
			assert.equal(payload.model, model);
			const input = payload.messages[1].content;
			sent.push(JSON.parse(Array.isArray(input) ? input[1].text : input));
			calls.push(Array.isArray(input) ? 'review' : 'draft');
			const draft = carriage();
			if (scripted) {
				assert.match(payload.messages[0].content, /passing\(id,-80\)/);
				const moves = draft.actions.filter((a) => a.channel === 'passing');
				draft.actions = draft.actions.filter((a) => a.channel !== 'passing');
				draft.script =
					'return {objects:[],actions:[' +
					moves.map((a) => "passing('" + a.target + "'," + a.to[0] + ')').join(',') +
					']};';
			}
			const content = JSON.stringify(draft);
			res.end(
				JSON.stringify({
					choices: [{ finish_reason: 'stop', message: { content } }],
					usage: { prompt_tokens: 128, completion_tokens: 1024 }
				})
			);
		})
	: null;
function valueCount(v) {
	return v && typeof v === 'object'
		? 1 + Object.values(v).reduce((sum, child) => sum + valueCount(child), 0)
		: 1;
}
const scene = await animatedScene(!!accountEffort());
const {
	root,
	proof,
	post,
	create,
	child,
	children,
	node,
	seq,
	operation,
	intent,
	set,
	refresh,
	items,
	seek,
	page,
	native,
	check,
	verifyHost,
	errors
} = scene;
const clock = timer(proof);
const save = () => writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
try {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	const graph = await post('snapshot', { scope: 'wholeGraph' });
	const providers = graph.nodes.find((n) => n.decl_id === 'ai_providers');
	await refresh();
	if (model) {
		assert.equal(child(providers, 'provider').data.param.value.Enum, 'lm_studio');
		if (server) {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			await set(child(child(providers, 'lm_studio'), 'port'), { Int: server.address().port });
		}
		proof.skipReasoning = process.argv.includes('--skip-reasoning');
		if (proof.skipReasoning)
			await set(child(child(providers, 'lm_studio'), 'skip_reasoning'), { Bool: true });
		await selectModel(scene, providers, model);
	}
	const ref = await create('previs'),
		{ media } = ref;
	const extent = { width: 1920, height: 720 };
	await operation('edit', {
		kind: 'ConfigureMediaResolution',
		media,
		size: { kind: 'Fixed', extent: controlled ? { width: 1920, height: 1080 } : extent }
	});
	await refresh();
	const settings = () => child(child(node(media), 'parameters'), 'extension_settings');
	const camera = (k) => child(child(settings(), 'camera'), k);
	const direction = (k) => child(child(settings(), 'directions'), k);
	const markers = () => items(child(seq(ref), 'cues'), 'cue');
	if (!controlled) {
		await set(direction('description'), { Str: description });
		await set(direction('adjustable'), { Str: adjustable });
	}
	await set(direction('visual_review'), { Bool: !!model });
	await set(direction('allow_script'), { Bool: true });
	await set(direction('seed'), { Int: 42 });
	await set(camera('shake_speed'), { Float: 1.15 });
	await set(child(seq(ref), 'duration_ms'), { Float: 18000 });
	for (const cue of [...cues].reverse()) {
		const ids = markers().map((c) => c.uuid);
		await intent({
			kind: 'createUserItem',
			parent: child(seq(ref), 'cues').node_id,
			node_type: 'golden.timeline.cue',
			initial_params: []
		});
		await refresh();
		const c = markers().find((c) => !ids.includes(c.uuid));
		await set(child(c, 'time_ms'), { Float: cue.at * 1000 });
		for (const k of ['scene', 'motion', 'camera'])
			await set(child(child(c, 'extension_settings'), k), { Str: cue[k] });
	}
	await refresh();
	if (!model) proof.parallax = await measureParallax(scene, ref, carriage().cameras);
	await set(camera('shake'), { Float: 0.31 });
	let { guard, input } = await operation('mediaGenerationInputs', { media });
	assert.equal(input.background_speed, 100);
	assert.equal(input.duration, 18);
	assert.deepEqual(
		input.cues.map((c) => c.at),
		[0, 10, 12]
	);
	Object.assign(proof, {
		model: model ?? 'authored reference',
		extent,
		directions: input,
		rounds: []
	});
	if (model) {
		const dialog = page
			.locator('.gc-confirmation-dialog')
			.filter({ has: page.locator('#media-generation-title') });
		const button = (name) => dialog.getByRole('button', { name, exact: true });
		async function round(action, stage) {
			await clock.click(button(action));
			await button('Apply changes')
				.or(dialog.getByText('The scene needs corrections.', { exact: true }))
				.or(button('Close'))
				.first()
				.waitFor({ timeout: 240000 });
			const text = await dialog.innerText();
			clock.stop(stage, text);
			proof.rounds.push(text);
			console.log(stage, text.slice(-500));
			await save();
			if (await button('Apply changes').count()) {
				const src = await dialog
					.getByRole('img', { name: 'Draft frames in timeline order' })
					.getAttribute('src');
				await writeFile(path.join(root, stage + '.jpg'), Buffer.from(src.split(',')[1], 'base64'));
			}
			assert.equal(await button('Close').count(), 0, text);
		}
		await page
			.locator(
				'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
			)
			.first()
			.getByRole('button', { name: 'Generate with AI', exact: true })
			.click();
		if (controlled) {
			const ratio = dialog.getByLabel('Frame Ratio');
			assert.equal(await ratio.inputValue(), '16:9');
			assert.deepEqual(await ratio.locator('option').allTextContents(), [
				'16:9',
				'16:10',
				'4:3',
				'2.35:1',
				'Custom'
			]);
			for (const [choice, height] of [
				['16:10', 1200],
				['4:3', 1440],
				['2.35:1', 817],
				['16:9', 1080]
			]) {
				await ratio.selectOption({ label: choice });
				await dialog.getByText('1920 × ' + height + ' px', { exact: true }).waitFor();
			}
			await ratio.selectOption({ label: 'Custom' });
			await dialog.getByLabel('Height', { exact: true }).fill('0');
			assert(await button('Save settings').isDisabled());
			await dialog.getByLabel('Height', { exact: true }).fill('720');
			await dialog.getByLabel('Scene', { exact: true }).fill(description);
			await dialog.getByLabel('What should be adjustable?', { exact: true }).fill(adjustable);
			assert.deepEqual(calls, []);
			await button('Save settings').click();
			await button('Generate').waitFor();
			assert.deepEqual(calls, []);
			await dialog.screenshot({ path: path.join(root, 'directions.png') });
			input = (await operation('mediaGenerationInputs', { media })).input;
			assert.deepEqual(input.frameSize, extent);
			assert.equal(input.description, description);
			assert.equal(input.adjustable, adjustable);
			proof.directions = input;
		}
		await round('Generate', 'first');
		if (!(await button('Apply changes').count())) await round('Request repair', 'repair');
		if (await button('Review frames').count()) await round('Review frames', 'review');
		else if (await button('Request repair').count()) await round('Request repair', 'second');
		assert(await button('Apply changes').count());
		await button('Apply changes').click();
		await dialog.waitFor({ state: 'hidden', timeout: 30000 });
	} else {
		const proposal = carriage();
		const frames = [0, 300, 600, 660, 720, 1079];
		const stage = (frames) =>
			page.evaluate(
				(request) =>
					window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|stage_frames', {
						request: { ...request, id: crypto.randomUUID() }
					}),
				{ media, guard, proposal, frames }
			);
		const preview = await stage(frames);
		if (process.argv.includes('--preview')) {
			// Offline review proxy from the same package renderer. Leave Recorder and
			// the project untouched. Keep eight-frame batches within the host limit.
			for (let i = 0; i < 540; i += 8) {
				const batch = await stage(
					Array.from({ length: Math.min(8, 540 - i) }, (_, k) => (i + k) * 2)
				);
				for (const [k, jpeg] of batch.entries())
					await writeFile(
						path.join(root, 'proxy-' + (i + k) + '.jpg'),
						Buffer.from(jpeg, 'base64')
					);
			}
			await promisify(execFile)(
				'ffmpeg',
				[
					'-hide_banner',
					'-loglevel',
					'error',
					'-nostdin',
					'-framerate',
					'30',
					'-i',
					'proxy-%d.jpg',
					'-vf',
					'scale=in_range=full:out_range=tv,format=yuv420p',
					'-c:v',
					'libx264',
					'-crf',
					'16',
					'-movflags',
					'+faststart',
					'Carriage.mp4'
				],
				{ cwd: root, windowsHide: true }
			);
		}
		for (const [i, n] of frames.entries())
			await writeFile(path.join(root, 'stage-' + n + '.jpg'), Buffer.from(preview[i], 'base64'));
		await operation('applyExtensionPatch', {
			media,
			guard,
			...materialize(proposal, input, input.fps)
		});
	}
	await refresh();
	const project = path.join(root, 'Carriage.mapgyver');
	const objects = () => collectionRows(children, child(settings(), 'objects'));
	proof.objects = objects().map((o) => ({
		id: child(o, 'key').data.param.value.Str,
		shape: child(o, 'shape').data.param.value.Int
	}));
	assert((await post('project-save', { path: project })).ok);
	proof.authored = await inspectMotion(scene, ref);
	if (controlled) {
		const result = composeGeneration({ request: input, result: { proposal: carriage() } });
		const encoded = JSON.stringify(result);
		proof.composition = {
			calls,
			scripted,
			values: valueCount(JSON.parse(encoded)),
			bytes: Buffer.byteLength(encoded)
		};
		assert(proof.composition.values > 4096);
		assert.deepEqual(calls, ['draft', 'review']);
		for (const request of sent) {
			assert.equal(request.adjustable, adjustable);
			assert.equal(request.frameRatio, '8:3');
			assert.deepEqual(request.frameSize, extent);
			assert.equal(request.fps, 60);
			assert.equal(request.backgroundSpeedKmh, 100);
			assert.deepEqual(request.cameraShake, { degrees: 0.31, hz: 1.15 });
			assert(!('textFields' in request));
		}
		proof.providerInput = sent[0];
		assert.match(proof.rounds.at(-1), /The model returned the same proposal/);
		assert.equal(proof.objects.length, 64);
		assert.equal(proof.authored.layers, result.layers.length);
		assert.equal(proof.authored.blocks, result.clips.length);
		assert.equal(proof.authored.curveEdits, 1);
	}
	await save();
	const sample = async (n, label, ready = () => true) => {
		await seek(ref, n);
		let attempts = 0;
		await check(ref, label, (measurement) => ++attempts >= 3 && ready(measurement));
	};
	// Preview refresh is asynchronous. Wait for the changed pose before
	// comparing exact JPEG hashes, including after reloading the project.
	const same = (name, value) => JSON.stringify(proof.samples[name]) === JSON.stringify(value);
	const reference = !model || controlled;
	// Each reference seek has a distinct shake pose. A slow render can return
	// the previous JPEG several times, even after three preview requests.
	let previous;
	for (const n of [0, 300, 600, 660, 720, 865, 1079]) {
		const label = 'frame-' + n;
		await sample(n, label, (value) => !reference || !previous || !same(previous, value));
		previous = label;
	}
	await set(camera('shake'), { Float: 0 });
	await sample(
		865,
		'steady',
		(value) => !reference || (!same('frame-1079', value) && !same('frame-865', value))
	);
	await set(camera('shake'), { Float: 0.31 });
	await set(camera('shake_speed'), { Float: 2.3 });
	await sample(
		865,
		'faster',
		(value) => !reference || (!same('steady', value) && !same('frame-865', value))
	);
	if (!model) proof.scenery = await checkScenery(scene, ref, settings, sample);
	await post('project-new', {});
	await post('project-load', { path: project });
	await refresh();
	assert.equal(objects().length, proof.objects.length);
	assert.equal(direction('adjustable').data.param.value.Str, adjustable);
	assert.deepEqual((await operation('mediaGenerationInputs', { media })).input.frameSize, extent);
	assert.equal(child(child(settings(), 'world'), 'background_speed').data.param.value.Float, 100);
	assert.equal(camera('shake').data.param.value.Float, 0.31);
	assert.equal(camera('shake_speed').data.param.value.Float, 1.15);
	await sample(865, 'reopened', (value) => same('frame-865', value));
	proof.cameraSamples = {};
	for (const label of ['frame-865', 'steady', 'faster', 'reopened']) {
		const bytes = await readFile(path.join(root, label + '.jpg'));
		proof.cameraSamples[label] = createHash('sha256').update(bytes).digest('hex');
	}
	assert.equal(proof.cameraSamples.reopened, proof.cameraSamples['frame-865']);
	if (!model || controlled) assert.equal(new Set(Object.values(proof.cameraSamples)).size, 3);
	await verifyHost();
	assert.deepEqual(errors, []);
	proof.cases = ['applied', 'sampled', 'shake controls', 'reopened'];
	assert(!proof.objects.some((o) => o.shape === 10), 'Expected an empty carriage');
} finally {
	server?.close();
	server?.closeAllConnections();
	await save();
	await native.close();
}
