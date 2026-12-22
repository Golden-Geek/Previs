import { accountEffort, selectModel } from './animated-scene.mjs';
import { timer } from './live-metrics.mjs';
import { collectionRows } from './rows.mjs';
// Run from the repository root with a fresh evidence path. A model ID opts in
// to live generation and review of synthetic images. Use --chatgpt-medium
// (or another explicit effort) for a linked account. Otherwise use LM Studio.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';

const live = process.argv.slice(3).find((a) => !a.startsWith('--'));
const effort = accountEffort();
assert(!effort || live, 'Choose a ChatGPT model explicitly');
const automatic = !!live && process.argv.includes('--auto');
const progress = !live && process.argv.includes('--progress');
const model = live || 'fixture/small';
let stage = 'startup';
const calls = [];
const images = [];
const structured = { draft: 0, repair: 0, review: 0 };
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
	assert.equal(req.method, 'POST');
	let raw = '';
	for await (const chunk of req) raw += chunk;
	const payload = JSON.parse(raw);
	assert.equal(payload.model, model);
	const content = payload.messages[1].content;
	if (Array.isArray(content)) {
		assert(
			[
				'visual',
				'lens review',
				'camera revision',
				'auto-visual',
				'opening-jump',
				'review-lost',
				'review-retained',
				'guided',
				'review-late',
				'review-fit'
			].includes(stage)
		);
		assert.equal(content.length, 2);
		images.push(content[0].image_url.url);
	}
	const input = JSON.parse(Array.isArray(content) ? content[1].text : content);
	assert(!('visual_review' in input || 'share_sample' in input || 'imageCount' in input));
	if (!('lens' in input)) {
		const schema = payload.response_format.json_schema.schema;
		assert.deepEqual(Object.keys(schema.properties).sort(), ['actions', 'cameras', 'objects']);
		assert.deepEqual([...schema.required].sort(), ['actions', 'cameras', 'objects']);
		assert.equal(schema.additionalProperties, false);
		assert(!('finishMethod' in input));
		if (input.repair) assert(!('script' in input.repair.previous));
		structured[Array.isArray(content) ? 'review' : input.repair ? 'repair' : 'draft']++;
	}
	calls.push(input);
	if (stage === 'cancel') return;
	if (progress && ['broken', 'repeat', 'fallback', 'visual', 'stale'].includes(stage))
		await delay(stage === 'visual' ? 1400 : 1100);
	const output =
		'lens' in input
			? { fov: stage === 'auto-enamel' && !input.previous ? 10 : 64 }
			: {
					objects: [
						{
							id: 'ball',
							shape: 'sphere',
							position: [-1, stage === 'fallback' ? 0 : 1, 0],
							rotation: [0, 0, 0],
							size: [2, 2, 2],
							color: [1, 0, 0]
						}
					],
					cameras: input.cues.map(({ index }) => ({
						cue: index,
						eye: [0, 2, index ? -5 : -8],
						target: [0, 1, 0],
						fov: stage === 'visual' ? 55 : 48
					})),
					actions:
						(stage === 'repair' && !input.repair) ||
						stage === 'repeat' ||
						stage === 'recover-motion' ||
						(stage === 'fallback' && input.repair)
							? []
							: [
									{
										target: stage === 'broken' ? 'missing' : 'ball',
										channel: 'position',
										start: 6,
										end: 18,
										from: [-1, stage === 'fallback' ? 0 : 1, 0],
										to: [1, 1, 0]
									}
								]
				};
	// Keep the repeated-error case ambiguous so no local path can be inferred.
	if (stage === 'repeat') output.objects.push({ ...output.objects[0], id: 'second' });
	if (stage === 'opening-jump' && input.repair) output.objects[0].position = [0, 1, 0];
	if (input.repair && stage === 'review-late') output.actions[0].end = 21;
	if (input.repair && stage === 'review-lost') {
		// Complex choreography must not be rewritten as a simple crossing.
		output.actions.push({
			target: 'ball',
			channel: 'color',
			start: 6,
			end: 18,
			from: [1, 0, 0],
			to: [0, 1, 1]
		});
		output.cameras[0].target[0] = output.cameras[0].eye[0] = 40;
	}
	if (['review-retained', 'auto-retained', 'guided'].includes(stage)) {
		output.cameras[0].eye[2] = 8;
		output.cameras[1].eye[2] = -36;
		if (input.repair && stage === 'auto-retained') output.actions = [];
		if (input.repair && stage === 'review-retained') output.actions[0].end = 21;
	}
	if (stage === 'auto-times') {
		const [a, b] = output.cameras;
		output.cameras = [a, { ...a, cue: 6 }, { ...b, cue: 18 }, { ...b, cue: 30 }];
	}
	if (stage === 'auto-split') {
		output.cameras[0].eye[2] = 8;
		output.cameras[1].eye[2] = -36;
		const [move] = output.actions;
		output.actions = input.repair
			? []
			: [
					{ ...move, start: 0, end: 6, to: [0, 1, 1] },
					{ ...move, from: [0, 1, 1] }
				];
	}
	if (stage === 'review-fit') {
		output.actions[0].to[0] = 5.6;
		output.cameras[1].target[0] = output.cameras[1].eye[0] = 5.6;
		if (!input.repair) output.cameras[0].target[0] = output.cameras[0].eye[0] = 2.3;
	}
	if (stage === 'auto-cancel' && input.repair) return;
	if (stage === 'auto-early') {
		// Repeat a move in the wrong interval and aim the cut away from its destination.
		output.objects[0].position = [-5, 1.5, -20];
		Object.assign(output.actions[0], {
			start: 0,
			end: 6,
			from: output.objects[0].position,
			to: [5, 1.5, 20]
		});
		Object.assign(output.cameras[1], { eye: [0, 1, -5], target: [0, 1, -10] });
	}
	if (stage === 'auto-bounds') {
		assert.equal(input.requestedObjectCount, 1);
		output.objects.push({
			...output.objects[0],
			id: 'ground',
			shape: 'box',
			position: [0, 1, 6],
			color: [0, 1, 0]
		});
		output.objects[0].position[1] = 0.5;
		output.actions[0].from[1] = output.actions[0].to[1] = 0.5;
		output.cameras[1].eye = [1, 0.5, -1.7];
		output.cameras[1].target = [1, 0.5, 0];
	}
	if (stage === 'auto-close') output.cameras[1].eye[2] = -12;
	if (stage === 'auto-direction') output.cameras[0].eye[2] = 8;
	if (stage === 'auto-visual' && input.repair) output.cameras[1].fov = 62;
	if (['auto-text', 'auto-limit', 'auto-worse', 'auto-cancel'].includes(stage)) {
		if (!input.repair) {
			// A valid shot that misses the second cue and hides the ball behind a wall.
			output.actions[0].end = 21;
			output.objects.push({
				id: 'panel',
				shape: 'box',
				position: [-1, 2, -3],
				rotation: [0, 0, 0],
				size: [4, 4, 0.2],
				color: [0, 0, 1]
			});
			output.cameras[1].eye[0] = 10;
			output.cameras[1].target[0] = 10;
		} else if (stage === 'auto-worse') {
			output.actions[0].target = 'missing';
		} else if (input.repair.previous.objects.length === 2) {
			output.actions[0].end = 21;
		}
	}
	if (stage === 'camera revision') {
		assert.match(payload.messages[0].content, /camera-only changes/);
		output.objects = [];
		output.actions = [];
		output.cameras[1].fov = 62;
	}
	if (stage === 'repair' && input.repair) {
		// Use an animated occluder so local pruning cannot solve the visual
		// review fixture. Keep the second view panned away from the action.
		output.actions.push({
			target: 'screen',
			channel: 'color',
			start: 6,
			end: 18,
			from: [0, 0, 1],
			to: [0, 1, 1]
		});
		output.objects.push({
			id: 'screen',
			shape: 'box',
			position: [-1, 2, -3],
			rotation: [0, 0, 0],
			size: [4, 4, 0.2],
			color: [0, 0, 1]
		});
		output.cameras[1].eye[0] = 10;
		output.cameras[1].target[0] = 10;
	}
	res.end(
		JSON.stringify({
			choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }],
			usage: { prompt_tokens: 32, completion_tokens: 5 }
		})
	);
});
const scene = await openInstalledMedia(
	[
		{
			name: 'previs',
			directory: 'extensions/previs',
			archive: process.env.MAPGYVER_TEST_PREVIS_ARCHIVE
		},
		...(live ? [] : [{ name: 'enamel' }, { name: 'fold' }])
	],
	{ linkedAccount: !!effort }
);
const {
	native,
	root,
	proof,
	errors,
	session,
	post,
	intent,
	set,
	refresh,
	node,
	children,
	child,
	verifyHost
} = scene;
const clock = timer(proof);
const tokenReadout = () =>
	dialog
		.locator('small')
		.filter({ hasText: /input tokens/ })
		.innerText();
const measure = async (label) => {
	await review();
	clock.stop(label, await tokenReadout());
	const reading = proof.timings.at(-1);
	assert(reading.input > 0 && reading.output > 0, 'Missing per-round usage for ' + label);
	if (!live) assert.deepEqual([reading.input, reading.output], [32, 5]);
	console.log(JSON.stringify(reading));
};
const { page } = native;
const dialog = page
	.locator('.gc-confirmation-dialog')
	.filter({ has: page.locator('#media-generation-title') });
const button = (name) => dialog.getByRole('button', { name, exact: true });
const closed = () => dialog.waitFor({ state: 'hidden' });
const action = (media) =>
	page
		.locator(
			'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
		)
		.first()
		.getByRole('button', { name: 'Generate with AI', exact: true });
async function create(name) {
	const {
		reference: { media }
	} = await intent({
		kind: 'invokeAppOperation',
		namespace: 'mapgyver.media',
		operation: 'edit',
		payload: {
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.' + name + ':source',
			label: name
		}
	});
	await refresh();
	return media;
}
const settings = (media) => child(child(node(media), 'parameters'), 'extension_settings');
async function open(media) {
	await action(media).click();
	await button('Generate').waitFor();
	assert((await dialog.innerText()).includes(model));
}
async function review() {
	await button('Apply changes')
		.or(button('Request repair'))
		// At the correction limit only Cancel remains.
		.or(dialog.getByText('The scene needs corrections.', { exact: true }))
		.or(button('Close'))
		.first()
		.waitFor({ timeout: live ? 200000 : 30000 });
	assert.equal(await button('Close').count(), 0, await dialog.innerText());
}
async function until(test) {
	for (let i = 0; i < 100; i++) {
		await refresh();
		if (test()) return;
		await delay(60);
	}
	throw Error('Timed out during ' + stage);
}
try {
	await session();
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	const graph = await post('snapshot', { scope: 'wholeGraph' });
	const providers = graph.nodes.find((n) => n.decl_id === 'ai_providers');
	await refresh();
	assert.equal(child(providers, 'provider').data.param.value.Enum, 'lm_studio');
	const local = child(providers, 'lm_studio');
	if (automatic && process.argv.includes('--skip-reasoning')) {
		proof.skipReasoning = true;
		await set(child(local, 'skip_reasoning'), { Bool: true });
	}
	if (!live) {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		await set(child(local, 'port'), { Int: server.address().port });
	}
	proof.provider = 'lm_studio';
	if (live && !effort) {
		const models = await page.evaluate(() =>
			window.__TAURI_INTERNALS__.invoke('lm_studio_models', { port: 1234 })
		);
		const selected = models.find((m) => m.key === model);
		assert(selected, 'LM Studio model unavailable');
		assert.equal(selected.vision, true, 'Visual review needs a vision model');
		proof.loadedBefore = selected.loaded;
	}
	await selectModel({ ...scene, page }, providers, model);
	stage = 'directions';
	const media = await create('previs');
	const brief = child(child(settings(media), 'directions'), 'description');
	const sharing = () => child(child(settings(media), 'directions'), 'visual_review');
	const getInputs = (media) =>
		intent({
			kind: 'invokeAppOperation',
			namespace: 'mapgyver.media',
			operation: 'mediaGenerationInputs',
			payload: { media }
		});
	await set(brief, {
		Str: 'Only one red sphere named ball moves from left to right. Exactly one position action. No other objects.'
	});
	const seq = children(node(media)).find((n) => n.node_type === 'golden.timeline.sequence');
	const items = (parent, type) =>
		children(parent).filter((n) => n.node_type === 'golden.timeline.' + type);
	const cues = () => items(child(node(seq.uuid), 'cues'), 'cue');
	const cutCue = () =>
		cues().find((c) => child(child(c, 'extension_settings'), 'cut').data.param.value.Bool);
	const layers = () => items(node(seq.uuid), 'clips');
	const objects = () => collectionRows(children, child(settings(media), 'objects'));
	const original = objects()[0].uuid;
	for (const [i, t] of Array.from([6, 18].entries()).reverse()) {
		const before = cues().map((n) => n.uuid);
		await intent({
			kind: 'createUserItem',
			parent: child(seq, 'cues').node_id,
			node_type: 'golden.timeline.cue',
			initial_params: []
		});
		await until(() => cues().length === before.length + 1);
		const cue = cues().find((n) => !before.includes(n.uuid));
		await set(child(cue, 'time_ms'), { Float: t * 1000 });
		const fields = child(cue, 'extension_settings');
		await set(child(fields, 'scene'), {
			Str: i ? 'End on the right.' : 'Ball starts on the left.'
		});
		await set(child(fields, 'motion'), {
			Str: i ? 'Stop moving.' : 'Move to the right by the next cue.'
		});
		await set(child(fields, 'camera'), { Str: i ? 'Close-up' : 'Wide shot' });
		await set(child(fields, 'cut'), { Bool: i === 1 });
	}
	await refresh();
	const cueIds = cues().map((n) => n.uuid);
	if (!live) {
		stage = 'prompt editing';
		const beforeEdit = (await getInputs(media)).input;
		const controls = dialog.getByLabel('What should be adjustable?', { exact: true });
		await open(media);
		await controls.fill('Discard this');
		await button('Cancel').click();
		await closed();
		assert.deepEqual((await getInputs(media)).input, beforeEdit);
		await open(media);
		await controls.fill('Ball size');
		await dialog.getByLabel('Frame Ratio').selectOption({ label: '16:10' });
		await button('Save settings').click();
		await button('Generate').waitFor();
		await button('Cancel').click();
		await closed();
		const edited = (await getInputs(media)).input;
		assert.equal(edited.adjustable, 'Ball size');
		assert.deepEqual(edited.frameSize, { width: 1920, height: 1200 });
		await intent({ kind: 'undo' });
		await refresh();
		assert.deepEqual((await getInputs(media)).input, beforeEdit);
		proof.promptEdits = { cancel: true, singleUndo: true, providerCalls: calls.length };
		stage = 'cancel';
		await open(media);
		assert.equal(calls.length, 0);
		await button('Generate').click();
		await until(() => calls.length === 1);
		if (progress) {
			await dialog.getByRole('progressbar', { name: 'Generation in progress' }).waitFor();
			await dialog.getByText('0:01 elapsed').waitFor();
			assert.doesNotMatch(await dialog.innerText(), /based on recent/);
			await dialog.screenshot({ path: path.join(root, 'waiting.png') });
			await page.evaluate(() => {
				const reports = (window.__draftStages = []);
				const observer = new MutationObserver(() => {
					const progress = document.querySelector('progress[aria-label="Draft frames rendered"]');
					const preview = document.querySelector('img[alt^="Draft frame "]');
					if (progress && preview)
						reports.push([
							progress.value,
							progress.max,
							preview.alt,
							preview.src.startsWith('data:image/jpeg;base64,')
						]);
				});
				observer.observe(document.body, { subtree: true, attributes: true, childList: true });
				window.__draftObserver = observer;
			});
		}
		await button('Cancel').click();
		await closed();
		assert.deepEqual(
			calls[0].cues.map((c) => c.at),
			[6, 18]
		);
		assert.equal(calls[0].cues[1].cut, true);
		assert(!JSON.stringify(calls).includes(media));
		await refresh();
		assert.equal(objects()[0].uuid, original);
		assert.equal(layers().length, 0);
		stage = 'disclosure';
		await open(media);
		await set(child(child(cutCue(), 'extension_settings'), 'camera'), { Str: 'Near shot' });
		await button('Generate').click();
		await dialog.getByText(/media or provider changed/).waitFor();
		assert.equal(calls.length, 1);
		await button('Close').click();
		await closed();
		stage = 'broken';
		await open(media);
		await button('Generate').click();
		await review();
		assert.equal(await button('Apply changes').count(), 0);
		await dialog.getByText(/not a declared object/).waitFor();
		await button('Cancel').click();
		await closed();
		for (const attempt of ['repeat', 'fallback']) {
			stage = attempt;
			await open(media);
			await button('Generate').click();
			await review();
			await button('Request repair').click();
			await dialog
				.getByText(
					attempt === 'repeat' ? /Checks found the same issues/ : /previous valid proposal/
				)
				.waitFor();
			assert.equal(await button('Request repair').count(), 0);
			assert.equal(await button('Apply changes').count(), attempt === 'repeat' ? 0 : 1);
			await button('Cancel').click();
			await closed();
		}
		stage = 'stale';
		await open(media);
		await button('Generate').click();
		if (progress) {
			await dialog.getByText(/based on recent requests/).waitFor({ timeout: 2000 });
			await dialog.screenshot({ path: path.join(root, 'estimate.png') });
		}
		await review();
		assert.equal(sharing().data.param.value.Bool, false);
		await dialog.getByText(/Image sharing is off/).waitFor();
		assert.equal(await button('Review frames').count(), 0);
		await button('Enlarge frames').click();
		const localSheet = await dialog
			.getByAltText('Enlarged draft frames in timeline order')
			.getAttribute('src');
		await button('Back to review').click();
		const { guard, service, input } = await getInputs(media);
		assert.equal(input.visual_review, false);
		const countBefore = calls.length;
		const denial = await page.evaluate(
			async (request) => {
				try {
					await window.__TAURI_INTERNALS__.invoke('generate_ai', {
						request: { ...request, id: crypto.randomUUID() }
					});
					return '';
				} catch (error) {
					return String(error);
				}
			},
			{
				selection: guard.owner.selection,
				generation: guard.owner.generation,
				service,
				project: String(graph.project_generation),
				input,
				images: [localSheet.split(',')[1]]
			}
		);
		assert.match(denial, /Review images do not match/);
		assert.equal(calls.length, countBefore);
		await set(child(child(cutCue(), 'extension_settings'), 'camera'), { Str: 'Closer shot' });
		await button('Apply changes').click();
		await dialog.getByText(/Extension inputs changed/).waitFor();
		await button('Close').click();
		await closed();
		await refresh();
		assert.equal(objects()[0].uuid, original);
		assert.equal(layers().length, 0);
	}
	await set(sharing(), { Bool: true });
	if (!live) {
		stage = 'withdraw sharing';
		await open(media);
		await button('Generate').click();
		await review();
		const countBefore = calls.length;
		await set(sharing(), { Bool: false });
		await button('Review frames').click();
		await dialog.getByText(/media or provider changed/).waitFor();
		assert.equal(calls.length, countBefore);
		assert.equal(await button('Review frames').count(), 0);
		await button('Cancel').click();
		await closed();
		await set(sharing(), { Bool: true });
	}
	stage = live ? 'live' : 'repair';
	if (automatic) {
		proof.requestedControls = 'Ball color and size, position endpoints and camera FOV';
		await set(child(child(settings(media), 'directions'), 'adjustable'), {
			Str: proof.requestedControls
		});
	}
	await open(media);
	const disclosure = await dialog.innerText();
	assert(
		disclosure.includes('Ball starts on the left.') && disclosure.includes('18.00 s'),
		disclosure
	);
	if (automatic) await dialog.getByLabel('Auto-correct').selectOption({ label: 'Up to 1 pass' });
	const started = performance.now();
	await clock.click(button('Generate'));
	await measure('draft');
	if (automatic) {
		proof.firstReviewSeconds = (performance.now() - started) / 1000;
		proof.draftReview = await dialog.innerText();
		await writeFile(path.join(root, 'first.json'), JSON.stringify(proof, null, 2));
	}
	if (!live) {
		assert.equal(await button('Apply changes').count(), 0);
		assert.equal(await button('Request repair').count(), 1);
	}
	const revisions = [];
	for (
		let i = 0;
		i < 2 && (await button('Request repair').count()) && !(await button('Apply changes').count());
		i++
	) {
		revisions.push(await dialog.innerText());
		await clock.click(button('Request repair'));
		await measure('repair');
	}
	if (!live) assert(calls.at(-1).repair.diagnostics.length);
	await refresh();
	assert.equal(layers().length, 0);
	assert.equal(objects()[0].uuid, original);
	assert(
		await button('Apply changes').count(),
		'Repair budget exhausted before staging. Original scene preserved.'
	);
	const sheet = dialog.getByRole('img', { name: 'Draft frames in timeline order' });
	const save = async (name) => {
		const url = await sheet.getAttribute('src');
		assert.match(url, /^data:image\/jpeg;base64,\/9j/);
		await writeFile(path.join(root, name + '.jpg'), Buffer.from(url.split(',')[1], 'base64'));
		return url;
	};
	const pixels = async () =>
		sheet.evaluate(async (img) => {
			await img.decode();
			const canvas = document.createElement('canvas');
			const width = (canvas.width = img.naturalWidth / 2);
			const height = (canvas.height = img.naturalHeight / 4 - 24);
			const ctx = canvas.getContext('2d', { willReadFrequently: true });
			const rows = [];
			for (let i = 0; i < 8; i++) {
				ctx.drawImage(img, -(i % 2) * width, -Math.floor(i / 2) * (height + 24));
				const { data } = ctx.getImageData(0, 0, width, height);
				let x = 0,
					n = 0,
					top = height,
					bottom = -1,
					left = width,
					right = -1;
				for (let j = 0; j < data.length; j += 4) {
					if (data[j] > 95 && data[j] > data[j + 1] + 45 && data[j] > data[j + 2] + 45) {
						const px = (j / 4) % width,
							py = Math.floor(j / 4 / width);
						x += px;
						top = Math.min(top, py);
						bottom = Math.max(bottom, py);
						left = Math.min(left, px);
						right = Math.max(right, px);
						n++;
					}
				}
				rows.push({
					redPixels: n,
					centerX: n ? Math.round(x / n) : null,
					margin: n ? Math.min(top, left, height - 1 - bottom, width - 1 - right) : null,
					subjectHeight: n ? (bottom - top + 1) / height : 0
				});
			}
			return rows;
		});
	const before = await save('before');
	const initialPixels = await pixels();
	await button('Enlarge frames').click();
	await dialog.getByAltText('Enlarged draft frames in timeline order').waitFor();
	await button('Back to review').click();
	assert.equal(images.length, 0);
	stage = 'visual';
	revisions.push(await dialog.innerText());
	if (automatic) {
		const consent = dialog.getByRole('checkbox', { name: /Allow Review frames/ });
		if (await consent.count()) await consent.check();
	}
	assert(
		await button('Review frames').count(),
		'No visual review round remains. ' + (await dialog.innerText())
	);
	await clock.click(button('Review frames'));
	if (progress) {
		await dialog.getByAltText('Previous draft').waitFor({ timeout: 2000 });
		await dialog.screenshot({ path: path.join(root, 'reviewing.png') });
	}
	await measure('visual');
	if (live && (await button('Review frames').count()) && (await button('Request repair').count())) {
		revisions.push(await dialog.innerText());
		await save('revision');
		await clock.click(button('Review frames'));
		await measure('visual-retry');
	}
	const after = await save('after');
	if (automatic) proof.totalSeconds = (performance.now() - started) / 1000;
	const finalPixels = await pixels();
	assert(
		finalPixels.every((p) => p.redPixels > 30),
		JSON.stringify(finalPixels)
	);
	assert(finalPixels[0].centerX + 8 < finalPixels[4].centerX, JSON.stringify(finalPixels));
	if (automatic)
		assert(
			finalPixels[0].centerX < 198 && finalPixels[4].centerX < 400,
			JSON.stringify(finalPixels)
		);
	if (automatic || !live)
		assert(
			finalPixels[5].redPixels > finalPixels[4].redPixels * 1.5,
			'Expected a closer shot after the cut. ' + JSON.stringify(finalPixels)
		);
	if (automatic || !live) {
		assert(
			finalPixels.every((p, i) => p.margin > 0 && (i < 5 || p.subjectHeight >= 0.2)),
			'Expected a complete crossing and a fully visible close-up. ' + JSON.stringify(finalPixels)
		);
	}
	if (!live) {
		assert.deepEqual(images, [before]);
		assert.equal(initialPixels[0].redPixels, 0);
		const cutIndex = calls.at(-1).frames.indexOf(18 * calls.at(-1).fps);
		assert(cutIndex > 0);
		assert.equal(initialPixels[cutIndex].redPixels, 0);
		assert(calls.at(-1).screenX.ball[0] < 0);
		assert.equal(await button('Review frames').count(), 0);
		assert.notEqual(before, after);
		assert(Array.isArray(calls.at(-1).frames));
		const { fps, frames } = calls.at(-1);
		assert(frames.includes(18 * fps - 1) && frames.includes(18 * fps));
		assert(frames.includes(12 * fps));
	}
	await refresh();
	assert.equal(layers().length, 0);
	assert.equal(objects()[0].uuid, original);
	const reviewText = await dialog.innerText();
	if (live && reviewText.includes('previous valid proposal')) {
		// The previous proposal can survive several kinds of failed revisions.
		// Demand an explicit reason, identical frames and all edit checks below.
		assert.match(reviewText, /repair failed validation\. [^\n]{8,}/i);
		assert.equal(before, after);
	} else assert.match(reviewText, /The proposal (changed during review|is unchanged)/);
	const usage = await tokenReadout();
	await page.screenshot({ path: path.join(root, 'review.png') });
	stage = 'apply';
	await button('Apply changes').click();
	await closed();
	await until(() => layers().length >= 2);
	const count = layers().map((l) => items(l, 'clip').length);
	assert.equal(objects().length, 1);
	const target = child(objects()[0], 'key').data.param.value.Str;
	assert.equal(target, 'ball');
	assert.equal(child(objects()[0], 'shape').data.param.value.Int, 1);
	const [red, green, blue] = child(objects()[0], 'color').data.param.value.Color;
	assert(red > green && red > blue);
	if (automatic) {
		proof.controlValues = {
			size: child(objects()[0], 'size').data.param.value.Vec3,
			color: [red, green, blue],
			fov: child(child(settings(media), 'camera'), 'fov').data.param.value.Float
		};
		assert(proof.controlValues.size.every((n) => n > 0) && proof.controlValues.fov > 0);
	}
	assert.deepEqual(count, [3, 1]);
	const clip = items(layers()[1], 'clip')[0];
	const track = children(child(child(clip, 'extension_settings'), 'tracks'))[0];
	assert.equal(child(track, 'target').data.param.value.Str, target);
	assert.equal(child(track, 'property').data.param.value.Enum, 'Position');
	const from = child(track, 'from').data.param.value.Vec3;
	const to = child(track, 'to').data.param.value.Vec3;
	assert.notDeepEqual(to, from);
	if (automatic)
		assert(
			Math.min(from[1], to[1]) >= proof.controlValues.size[1] / 2 - 0.001,
			'Ball intersects ground.'
		);
	assert.deepEqual(
		cues().map((n) => n.uuid),
		cueIds
	);
	const replacement = objects()[0].uuid;
	stage = 'undo';
	await intent({ kind: 'undo' });
	await until(() => objects()[0]?.uuid === original && layers().length === 0);
	await intent({ kind: 'redo' });
	await until(() => objects()[0]?.uuid === replacement && layers().length === count.length);
	proof.cases.push({
		name: 'previs',
		model,
		live: !!live,
		cues: [6, 18],
		cut: 18,
		usage,
		revisions,
		blocksPerLayer: count,
		visualReview: true,
		changedSheet: before !== after,
		initialPixels,
		finalPixels,
		...(live ? {} : { frames: calls.at(-1).frames, exactImage: true }),
		target,
		from,
		to,
		reviewText,
		undo: true,
		redo: true,
		...(live
			? {}
			: {
					cancelled: true,
					staleDisclosureBlocked: true,
					localPreviewWhileOff: true,
					unexpectedAttachmentRejected: true,
					withdrawalBlockedSend: true,
					repeatedDiagnosticsStopped: true,
					validFallback: true,
					staleRejected: true,
					repair: true
				})
	});
	if (!live) {
		stage = 'regenerate';
		const priorLayers = layers().map((l) => l.uuid);
		const render = child(settings(media), 'render');
		const opacity = child(render, 'opacity');
		await set(opacity, { Float: 0.31 });
		await open(media);
		await button('Generate').click();
		await review();
		const originalSheet = await save('regenerated');
		stage = 'camera revision';
		await button('Review frames').click();
		await review();
		assert.equal(images.at(-1), originalSheet);
		assert.notEqual(await save('reframed'), originalSheet);
		assert.match(await dialog.innerText(), /The proposal changed during review/);
		const changed = await pixels();
		assert(changed.every((sample) => sample.redPixels > 30));
		proof.cases[0].cameraRevision = true;
		await refresh();
		assert.deepEqual(
			layers().map((l) => l.uuid),
			priorLayers
		);
		await button('Apply changes').click();
		await closed();
		await until(() => objects()[0]?.uuid !== replacement && layers().length === count.length);
		assert.deepEqual(
			cues().map((n) => n.uuid),
			cueIds
		);
		assert.equal(child(child(settings(media), 'render'), 'opacity').data.param.value.Float, 0.31);
		assert.notDeepEqual(
			layers().map((l) => l.uuid),
			priorLayers
		);
		await intent({ kind: 'undo' });
		await until(() => objects()[0]?.uuid === replacement);
		assert.deepEqual(
			layers().map((l) => l.uuid),
			priorLayers
		);
		assert.equal(items(layers()[1], 'clip')[0].uuid, clip.uuid);
		proof.cases[0].regenerationUndo = true;
		proof.cases[0].retainedSettings = true;
		proof.automatic = {};
		const auto = dialog.getByLabel('Auto-correct');
		const startAuto = async (name, passes) => {
			stage = name;
			const start = calls.length;
			await open(media);
			await auto.selectOption({ label: 'Up to ' + passes + (passes === 1 ? ' pass' : ' passes') });
			await button('Generate').click();
			return start;
		};
		for (const name of ['auto-limit', 'auto-text', 'auto-worse']) {
			const start = await startAuto(name, name === 'auto-limit' ? 1 : 5);
			await dialog.getByText(/Automatic correction ·/).waitFor({ timeout: 30000 });
			const requests = calls.slice(start);
			const diagnostics = requests.slice(1).map((c) => c.repair.diagnostics);
			assert.equal(requests.length, name === 'auto-text' ? 3 : 2);
			assert(!requests.some((r) => r.frames));
			assert.match(diagnostics[0].join(' '), /blocked by panel/);
			assert.match(diagnostics[0].join(' '), /outside the shot/);
			assert.match(diagnostics[0].join(' '), /move by 18s/);
			const status = await dialog.innerText();
			assert.equal(await button('Apply changes').count(), 1);
			if (name === 'auto-worse') {
				assert.match(status, /previous valid proposal/);
				assert.equal(await button('Review frames').count(), 1);
				assert.equal(await button('Request repair').count(), 0);
				assert.equal((await pixels())[0].redPixels, 0);
			} else if (name === 'auto-limit') {
				assert.match(status, /1 unresolved/);
				assert.equal(await button('Request repair').count(), 1);
			} else {
				assert.match(status, /2 passes · No reported issues/);
				assert.equal(diagnostics[1].length, 1);
				assert((await pixels()).every((p) => p.redPixels > 30));
				await dialog.screenshot({ path: path.join(root, 'auto.png') });
			}
			proof.automatic[name] = { diagnostics, status };
			await save(name);
			await button('Cancel').click();
			await closed();
		}
		const wider = await startAuto('auto-close', 1);
		await dialog.getByText(/Fitted the closer shot locally/).waitFor();
		await review();
		assert.equal(calls.length, wider + 2);
		const closeDiagnostics = calls.at(-1).repair.diagnostics;
		assert.match(closeDiagnostics.join(' '), /ball.*1079.*1080/);
		const closer = await pixels();
		assert(closer[5].redPixels > 1.5 * closer[4].redPixels);
		assert.equal(closer[0].centerX, closer[2].centerX);
		assert(closer[2].centerX < closer[3].centerX && closer[3].centerX < closer[4].centerX);
		proof.automatic.close = {
			pixels: closer,
			diagnostics: closeDiagnostics,
			status: await dialog.innerText()
		};
		await save('closer');
		await button('Cancel').click();
		await closed();
		const boundsStart = await startAuto('auto-bounds', 1);
		await dialog.getByText(/Raised the subject/).waitFor();
		await review();
		assert.equal(calls.length, boundsStart + 2);
		const diagnostics = calls.at(-1).repair.diagnostics;
		for (const issue of [/found 2/, /below the ground/, /cropped vertically/])
			assert.match(diagnostics.join(' '), issue);
		const adjusted = await pixels();
		assert(adjusted.every((p) => p.margin > 0 && p.redPixels > 30));
		assert(adjusted.slice(5).every((p) => p.subjectHeight > 0.6 && p.subjectHeight < 0.8));
		const message = await dialog.innerText();
		assert.match(message, /No reported issues/);
		assert.match(message, /1 object, 2 layers and 4 blocks/);
		proof.automatic.bounds = { diagnostics, pixels: adjusted, message };
		await save('bounds');
		await button('Cancel').click();
		await closed();
		const wrongWay = await startAuto('auto-direction', 1);
		await until(() => calls.length > wrongWay);
		assert.equal(calls[wrongWay].cues[0].camera, 'Wide shot');
		await dialog.getByText(/Automatic correction · 1 pass · No reported issues/).waitFor();
		const repaired = await pixels();
		assert(repaired[0].centerX + 8 < repaired[4].centerX);
		assert(repaired.every((p) => p.redPixels > 30));
		assert.match(await dialog.innerText(), /Reframed the opening camera locally/);
		assert.equal(calls.length, wrongWay + 2);
		proof.automatic.reframe = {
			pixels: repaired,
			diagnostics: calls.at(-1).repair.diagnostics,
			status: await dialog.innerText()
		};
		await save('reframed-locally');
		await button('Cancel').click();
		await closed();
		const cancelled = await startAuto('auto-cancel', 2);
		await until(() => calls.length === cancelled + 2);
		await button('Cancel').click();
		await closed();
		assert.equal(images.length, 2);
		proof.automatic.cancelled = true;
		stage = 'auto-visual';
		await open(media);
		await button('Generate').click();
		await review();
		const first = await save('auto-visual-first');
		const approval = dialog.getByRole('checkbox', { name: /Allow Review frames/ });
		assert(!(await approval.isChecked()));
		await approval.check();
		await button('Review frames').click();
		await dialog.getByText(/Visual review · 2 passes/).waitFor({ timeout: 30000 });
		const last = await save('auto-visual-last');
		assert.notEqual(first, last);
		assert.deepEqual(images.slice(2), [first, last]);
		assert.equal(await button('Review frames').count(), 0);
		proof.automatic.visual = { exactSheets: 2, status: await dialog.innerText() };
		await button('Cancel').click();
		await closed();
		await refresh();
		assert.equal(objects()[0].uuid, replacement);
		assert.deepEqual(
			layers().map((l) => l.uuid),
			priorLayers
		);
		const approved = images.slice(2);
		assert.equal(approved.length, 2);
		const start = await startAuto('recover-motion', 1);
		await review();
		assert.equal(calls.length, start + 2);
		assert.match(calls.at(-1).repair.diagnostics.join(' '), /ball.*position.*6.*18/);
		assert.match(await dialog.innerText(), /Added a position block/);
		const recovered = await pixels();
		assert(recovered.every((p) => p.redPixels > 30));
		assert(Math.abs(recovered[0].centerX - recovered[2].centerX) <= 1);
		assert(
			recovered[2].centerX < recovered[3].centerX && recovered[3].centerX < recovered[4].centerX
		);
		assert(recovered[5].redPixels > 1.5 * recovered[4].redPixels);
		await save('recovered');
		await button('Apply changes').click();
		await closed();
		await until(() => objects()[0]?.uuid !== replacement);
		const moved = items(layers()[1], 'clip')[0];
		const moveTrack = children(child(child(moved, 'extension_settings'), 'tracks'))[0];
		const read = (key) => child(moveTrack, key).data.param.value.Vec3;
		assert.equal(child(moveTrack, 'property').data.param.value.Enum, 'Position');
		assert.deepEqual(read('from'), child(objects()[0], 'position').data.param.value.Vec3);
		assert(read('to')[0] > read('from')[0]);
		proof.recovered = {
			pixels: recovered,
			from: read('from'),
			to: read('to'),
			requests: calls.length - start
		};
		await intent({ kind: 'undo' });
		await until(() => objects()[0]?.uuid === replacement);
		assert.deepEqual(
			layers().map((l) => l.uuid),
			priorLayers
		);
		stage = 'opening-jump';
		await open(media);
		await button('Generate').click();
		await review();
		const staged = await save('continuous');
		await dialog.getByRole('checkbox', { name: /Allow Review frames/ }).check();
		await button('Review frames').click();
		await dialog.getByText(/previous valid proposal.*jumps between frames 359 and 360/).waitFor();
		assert.equal(images.at(-1), staged);
		assert.equal(await save('kept'), staged);
		assert.equal(await button('Apply changes').count(), 1);
		proof.kept = { pixels: await pixels(), sameSheet: true, message: await dialog.innerText() };
		await button('Cancel').click();
		await closed();
		await refresh();
		assert.equal(objects()[0].uuid, replacement);
		assert.deepEqual(
			layers().map((l) => l.uuid),
			priorLayers
		);
		const earlyStart = await startAuto('auto-early', 1);
		await dialog.getByText(/Fitted the move between the two cues/).waitFor();
		await review();
		await save('early');
		const earlyFrames = await pixels();
		assert.equal(calls.length, earlyStart + 2);
		assert.match(calls.at(-1).repair.diagnostics.join(' '), /behind the camera at frame 1080/);
		assert(
			earlyFrames.every((p) => p.margin > 0 && p.redPixels > 30),
			JSON.stringify(earlyFrames)
		);
		assert.equal(earlyFrames[0].centerX, earlyFrames[2].centerX);
		assert(
			earlyFrames[2].centerX < earlyFrames[3].centerX &&
				earlyFrames[3].centerX < earlyFrames[4].centerX
		);
		assert(earlyFrames[5].subjectHeight > 0.6);
		proof.automatic.early = {
			pixels: earlyFrames,
			diagnostics: calls.at(-1).repair.diagnostics,
			status: await dialog.innerText()
		};
		await button('Cancel').click();
		await closed();
		const textStart = await startAuto('auto-retained', 1);
		await dialog.getByText(/Kept the previous draft and fitted both cameras/).waitFor();
		await review();
		const restored = await pixels();
		assert.equal(calls.length, textStart + 2);
		assert(!calls.slice(textStart).some((c) => c.frames || c.references));
		assert.match(calls.at(-1).repair.diagnostics.join(' '), /Expected left to right/);
		assert.match(calls.at(-1).repair.diagnostics.join(' '), /closer shot/);
		assert(restored[2].centerX < restored[3].centerX && restored[3].centerX < restored[4].centerX);
		assert(restored[5].subjectHeight > 0.6);
		proof.automatic.retained = {
			pixels: restored,
			diagnostics: calls.at(-1).repair.diagnostics,
			status: await dialog.innerText()
		};
		await save('auto-retained');
		await button('Cancel').click();
		await closed();
		const timesStart = await startAuto('auto-times', 1);
		await dialog.getByText(/Matched camera cue times/).waitFor();
		await review();
		assert.equal(calls.length, timesStart + 2);
		assert.match(calls.at(-1).repair.diagnostics.join(' '), /Missing camera at cue 1/);
		proof.automatic.timestamps = {
			status: await dialog.innerText(),
			diagnostics: calls.at(-1).repair.diagnostics,
			pixels: await pixels()
		};
		await button('Cancel').click();
		await closed();
		const splitStart = await startAuto('auto-split', 1);
		await dialog.getByText(/Joined the moves into one position block/).waitFor();
		await review();
		const joined = await pixels();
		assert.equal(calls.length, splitStart + 2);
		const reasons = calls.at(-1).repair.diagnostics;
		assert.match(reasons.join(' '), /one position action.*2/);
		assert.match(reasons.join(' '), /Expected left to right/);
		assert.deepEqual(joined, restored);
		proof.automatic.joined = {
			pixels: joined,
			diagnostics: reasons,
			status: await dialog.innerText()
		};
		await save('joined');
		await button('Cancel').click();
		await closed();
		const sentSheets = [];
		proof.revisionChecks = {};
		for (const [name, reason] of [
			['review-lost', /Frame 0.*outside/],
			['review-late', /move by 18s/],
			['review-fit', /Reframed the opening/],
			['review-retained', /Kept the previous draft and fitted both cameras/]
		]) {
			stage = name;
			await open(media);
			await button('Generate').click();
			await review();
			const prior = await save(name + '-prior');
			sentSheets.push(prior);
			const start = calls.length;
			await button('Review frames').click();
			await dialog.getByText(reason).first().waitFor({ timeout: 15000 });
			const status = await dialog.innerText();
			const retained = await save(name);
			const samples = await pixels();
			assert.equal(images.at(-1), prior);
			assert.equal(calls.length, start + 1);
			assert.equal(await button('Apply changes').count(), 1);
			if (name === 'review-fit' || name === 'review-retained') {
				assert.match(status, /The proposal changed during review\. Inspect the new frames/);
				assert.doesNotMatch(status, /The model revised/);
				if (name === 'review-retained') {
					assert.match(calls.at(-1).repair.diagnostics.join(' '), /Expected left to right/);
					assert(samples[5].subjectHeight > 0.6);
					assert.deepEqual(samples, restored);
				}
				assert.notEqual(retained, prior);
				assert(samples.every((p) => p.margin > 0 && p.redPixels > 30));
				assert(samples[2].centerX < samples[3].centerX && samples[3].centerX < samples[4].centerX);
			} else {
				assert.match(status, /previous valid proposal/i);
				assert.equal(retained, prior);
			}
			proof.revisionChecks[name] = { sameSheet: prior === retained, status, samples };
			await refresh();
			assert.equal(objects()[0].uuid, replacement);
			assert.deepEqual(
				layers().map((l) => l.uuid),
				priorLayers
			);
			if (name === 'review-late' || name === 'review-retained') {
				await button('Apply changes').click();
				await closed();
				await until(() => objects()[0]?.uuid !== replacement);
				const accepted = child(items(layers()[1], 'clip')[0], 'timing');
				assert.equal(child(accepted, 'start_ms').data.param.value.Float, 6000);
				assert.equal(child(accepted, 'length_ms').data.param.value.Float, 12000);
				await intent({ kind: 'undo' });
				await until(() => objects()[0]?.uuid === replacement);
				assert.deepEqual(
					layers().map((l) => l.uuid),
					priorLayers
				);
				proof.revisionChecks[name].applyAndUndo = true;
			} else {
				await button('Cancel').click();
				await closed();
			}
		}
		stage = 'guided';
		await open(media);
		await auto.selectOption({ label: 'Up to 1 pass' });
		await button('Add references').click();
		await dialog
			.locator('input[type=file]')
			.setInputFiles(path.join(root, 'review-retained-prior.jpg'));
		await button('Reference 1').waitFor();
		await dialog.getByLabel('Caption', { exact: true }).fill('Preserve this view');
		await button('Done').click();
		await button('Review & send').click();
		const attachment = await dialog.locator('.references img').getAttribute('src');
		sentSheets.push(attachment);
		const guidedStart = calls.length;
		await button('Send with 1 image').click();
		await dialog.getByText(/previous valid proposal/i).waitFor();
		assert.equal(calls.length, guidedStart + 2);
		assert.deepEqual(calls[guidedStart].references, [{ caption: 'Preserve this view' }]);
		assert.doesNotMatch(
			JSON.stringify(calls.at(-1)),
			/Preserve this view|referenceGuided|references/
		);
		assert.equal(images.at(-1), attachment);
		const guidedPixels = await pixels();
		assert(
			guidedPixels[2].centerX > guidedPixels[4].centerX && guidedPixels[5].subjectHeight < 0.2
		);
		proof.guided = {
			requests: 2,
			images: 1,
			pixels: guidedPixels,
			status: await dialog.innerText()
		};
		await button('Cancel').click();
		await closed();
		stage = 'enamel';
		const enamel = await create('enamel');
		const lens = () => child(child(settings(enamel), 'camera'), 'lens').data.param.value.Float;
		assert.equal(lens(), 46);
		await open(enamel);
		await dialog.getByLabel('Frame Ratio').selectOption({ label: '4:3' });
		await button('Save settings').click();
		await button('Generate').click();
		await review();
		assert.deepEqual(calls.at(-1).frameSize, { width: 1920, height: 1440 });
		proof.enamelFrameSize = calls.at(-1).frameSize;
		assert.equal(calls.at(-1).lens, 46);
		await save('enamel');
		assert.equal(await button('Review frames').count(), 0);
		await refresh();
		assert.equal(lens(), 46);
		await button('Apply changes').click();
		await closed();
		await until(() => lens() === 64);
		await set(child(child(settings(enamel), 'camera'), 'share_sample'), { Bool: true });
		await open(enamel);
		await button('Generate').click();
		await review();
		const lensSheet = await save('lens');
		stage = 'lens review';
		await button('Review frames').click();
		await review();
		assert.deepEqual(images, [
			before,
			originalSheet,
			...approved,
			staged,
			...sentSheets,
			lensSheet
		]);
		assert.deepEqual(calls.at(-1).previous, { fov: 64 });
		assert.equal(await button('Review frames').count(), 0);
		await button('Cancel').click();
		await closed();
		stage = 'auto-enamel';
		await open(enamel);
		await auto.selectOption({ label: 'Up to 5 passes' });
		const mark = calls.length;
		await button('Generate').click();
		await dialog.getByText(/Automatic correction · 1 pass · No reported issues/).waitFor();
		assert.equal(calls.length, mark + 2);
		assert.deepEqual(calls.at(-1).previous, { fov: 10 });
		assert.equal(await button('Review frames').count(), 0);
		proof.automatic.enamel = { requests: 2, status: await dialog.innerText() };
		await button('Cancel').click();
		await closed();
		proof.cases.push({
			name: 'enamel',
			staged: true,
			before: 46,
			after: lens(),
			localPreviewWhileOff: true,
			exactImage: true,
			stoppedAtLimit: true
		});
		stage = 'fold';
		const fold = await create('fold');
		await action(media).waitFor();
		assert.equal(await action(fold).count(), 0);
		proof.cases.push({ name: 'fold', action: false });
		stage = 'sampler faults';
		const generation = await getInputs(media);
		const proposal = calls.find((c) => c.frames).repair.previous;
		const failure = async (frames, guard = generation.guard) =>
			page.evaluate(
				async (request) => {
					try {
						await window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|stage_frames', {
							request: { ...request, id: crypto.randomUUID() }
						});
						return '';
					} catch (e) {
						return String(e);
					}
				},
				{ media, guard, proposal, frames }
			);
		assert.match(await failure([1, 1]), /distinct frames/);
		assert.match(await failure([0], { ...generation.guard, history: 'old' }), /changed/);
		const invalidFrame = await failure([86400000]);
		assert.match(invalidFrame, /outside the shot|handler|guest|script/i);
		await refresh();
		assert.equal(objects()[0].uuid, replacement);
		assert.deepEqual(
			layers().map((l) => l.uuid),
			priorLayers
		);
		Object.assign(proof.cases[0], {
			brokenReferenceRejected: true,
			duplicateFramesRejected: true,
			stalePreviewRejected: true,
			samplerFailurePreservedScene: true
		});
	}
	if (progress) {
		const partial = await page.evaluate(() => {
			window.__draftObserver.disconnect();
			return window.__draftStages;
		});
		assert(
			partial.some(
				([done, total, alt, jpeg]) => done === 1 && total === 8 && alt === 'Draft frame 0' && jpeg
			),
			JSON.stringify(partial)
		);
		assert(partial.some(([done, total, , jpeg]) => done === 4 && total === 8 && jpeg));
		proof.feedback = {
			elapsed: true,
			estimate: true,
			previousDraft: true,
			partials: [...new Set(partial.map(([n]) => n))]
		};
	}
	if (!live) {
		assert(Object.values(structured).every((n) => n > 0));
		proof.structuredRequests = structured;
	}
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
	await writeFile(path.join(root, 'failed-usage.json'), JSON.stringify(proof.timings));
	await page.screenshot({ path: path.join(root, 'failed.png') }).catch(() => {});
	await writeFile(
		path.join(root, 'failure.log'),
		stage + '\n' + native.log() + '\n' + errors.join('\n')
	);
	throw Error(stage + ' ' + (await dialog.allInnerTexts()).join(' '), { cause: error });
} finally {
	server.closeAllConnections();
	server.close();
	await native.close();
}
