// Run from the repository root with a fresh evidence directory and a native-video host.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { animatedScene } from './animated-scene.mjs';
import { scene, script, baked } from './kite.mjs';
let body = script;
const model = 'fixture/mesh';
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
	const content = payload.messages[1].content;
	if (Array.isArray(content)) images.push(content[0].image_url.url);
	calls.push(JSON.parse(Array.isArray(content) ? content[1].text : content));
	const output = { ...scene, script: body };
	res.end(
		JSON.stringify({
			choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }],
			usage: { prompt_tokens: 128, completion_tokens: 1024 }
		})
	);
});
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
	ballScene,
	check,
	measure
} = await animatedScene();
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
	const local = child(providers, 'lm_studio');
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	await set(child(local, 'port'), { Int: server.address().port });
	await set(child(local, 'model'), { Str: model });
	const { ref, media } = await ballScene();
	const settings = () => child(child(node(media), 'parameters'), 'extension_settings');
	const direction = (k) => child(child(settings(), 'directions'), k);
	const object = () => children(child(settings(), 'objects'))[0];
	const layers = () => items(seq(ref), 'clips');
	const mesh = () => child(object(), 'mesh');
	const original = object().uuid;
	const invoke = (name, request) =>
		page.evaluate(
			([cmd, args]) =>
				window.__TAURI_INTERNALS__.invoke(cmd, { request: { ...args, id: crypto.randomUUID() } }),
			[name, request]
		);
	await set(direction('description'), {
		Str: 'Build a red kite with folded wings and fly it in an arc between the cues.'
	});
	const source = () => operation('mediaGenerationInputs', { media });
	const generate = async () => {
		const { guard, service, input } = await source();
		const { selection, generation } = guard.owner;
		const result = await invoke('generate_ai', {
			selection,
			generation,
			service,
			project: String(graph.project_generation),
			input,
			images: []
		});
		return result.output;
	};
	proof.diagnostics = [];
	async function fault(code, pattern) {
		body = code;
		const out = await generate();
		console.log('rejected', out.issues);
		assert.match(out.issues[0], pattern);
		assert(!out.settings && !out.clips);
		proof.diagnostics.push(out.issues[0]);
		await refresh();
		assert.equal(object().uuid, original);
		assert.equal(layers().length, 0);
	}
	assert.equal((await source()).input.allow_script, false);
	await fault(script, /is off/);
	await set(direction('allow_script'), { Bool: true });
	await set(direction('visual_review'), { Bool: true });
	await fault("const x=1;\nthrow Error('do not forward');", /line 2/);
	await fault('for (;;) {}', /too long/);
	await fault("return 'x'.repeat(70000)", /finite/);
	const broken = script.replace('const faces=[]', 'const faces=[[0,1,7]]').replace('i<4', 'i<3');
	await fault(broken, /missing vertex/);
	body = script;
	const first = await generate();
	console.log(first.summary, first.issues);
	assert.deepEqual(first.issues, []);
	assert.deepEqual(first.proposal.baked, baked);
	assert.deepEqual(await generate(), first);
	const { guard } = await source();
	const frames = first.reviewFrames;
	const preview = await invoke('plugin:mapgyver-media-preview|stage_frames', {
		media,
		guard,
		proposal: first.proposal,
		frames
	});
	const staged = (proof.staged = {});
	for (const [i, n] of frames.entries()) staged[n] = await measure(preview[i]);
	console.log('staged', staged);
	assert(staged[0].red > 180 && staged[0].x < staged[720].x && staged[720].y < staged[0].y);
	body = broken;
	await page
		.locator(
			'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
		)
		.first()
		.getByRole('button', { name: 'Generate with AI', exact: true })
		.click();
	await button('Generate').click();
	await wait('Request repair');
	body = script;
	await button('Request repair').click();
	await wait('Apply changes');
	assert.match(calls.at(-1).repair.diagnostics.join(' '), /missing vertex/);
	assert.equal(images.length, 0);
	const url = await dialog
		.getByRole('img', { name: 'Draft frames in timeline order' })
		.getAttribute('src');
	await writeFile(path.join(root, 'contact.jpg'), Buffer.from(url.split(',')[1], 'base64'));
	await button('Review frames').click();
	await wait('Apply changes');
	assert.deepEqual(images, [url]);
	assert.deepEqual(calls.at(-1).repair.previous, scene);
	assert.equal(calls.at(-1).screenX.kite.length, frames.length);
	await refresh();
	assert.equal(object().uuid, original);
	await button('Apply changes').click();
	await dialog.waitFor({ state: 'hidden', timeout: 30000 });
	await refresh();
	const kite = object().uuid;
	const vertex = () => child(mesh(), 'vertex_0');
	assert.equal(child(object(), 'shape').data.param.value.Int, 11);
	assert.deepEqual(vertex().data.param.value.Vec3, [0, 0.5, 0]);
	assert.deepEqual(child(mesh(), 'face_7').data.param.value.Vec3, [5, 3, 0]);
	const flight = () => items(layers()[1], 'clip');
	assert.equal(flight().length, 2);
	const clips = flight().map((n) => n.uuid);
	await undo();
	await refresh();
	assert.equal(object().uuid, original);
	assert.equal(layers().length, 0);
	await intent({ kind: 'redo' });
	await refresh();
	assert.equal(object().uuid, kite);
	assert.deepEqual(
		flight().map((n) => n.uuid),
		clips
	);
	const count = calls.length;
	const match = (n) => (v) =>
		Math.abs(v.x - staged[n].x) < 3 &&
		Math.abs(v.y - staged[n].y) < 3 &&
		Math.abs(v.red - staged[n].red) < Math.max(30, staged[n].red * 0.12);
	for (const n of frames) {
		await seek(ref, n);
		await check(ref, 'frame-' + n, match(n));
	}
	await seek(ref, 540);
	await check(ref, 'mid', match(540));
	const track = () => children(child(child(flight()[0], 'extension_settings'), 'tracks'))[0];
	const endKey = () =>
		children(child(track(), 'weight')).find(
			(n) => child(n, 'position')?.data.param.value.Float === 1
		);
	await set(child(endKey(), 'value'), { Float: 0 });
	await check(ref, 'curve-edited', match(0));
	await set(vertex(), { Vec3: [0, 0.13, 0] });
	const changed = (v) => v.red > 40 && v.red < staged[0].red * 0.82;
	await check(ref, 'vertex-edited', changed);
	const project = path.join(root, 'Kite.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	const saved = await readFile(project, 'utf8');
	assert(!saved.includes('const faces=') && !saved.includes('input.cues'));
	await post('project-new', {});
	await post('project-load', { path: project });
	await refresh();
	assert.equal(object().uuid, kite);
	assert.equal(child(endKey(), 'value').data.param.value.Float, 0);
	assert.deepEqual(vertex().data.param.value.Vec3, [0, 0.13, 0]);
	await seek(ref, 540);
	await check(ref, 'reopened', changed);
	assert.equal(calls.length, count);
	proof.cases = [
		'opt-out',
		'line diagnostic',
		'timeout',
		'oversize',
		'bad index',
		'repeat bake',
		'repair',
		'visual review',
		'apply',
		'undo',
		'redo',
		'offline playback',
		'curve edit',
		'mesh edit',
		'reopen'
	];
	proof.provider = {
		simulated: true,
		calls: count,
		images: images.length,
		requestsDuringPlayback: 0
	};
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
} catch (error) {
	console.error(error, errors, native.log().slice(-1100));
	await page.screenshot({ path: path.join(root, 'failed.png') }).catch(() => {});
	throw error;
} finally {
	server.close();
	await native.close();
}
