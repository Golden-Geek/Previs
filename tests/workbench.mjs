// Run from the repository root with a fresh evidence path and optional LM Studio model id.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';

const live = process.argv[3];
const model = live || 'fixture/small';
let stage = 'startup';
const calls = [];
const server = createServer(async (req, res) => {
	res.setHeader('content-type', 'application/json');
	if (req.url === '/api/v1/models')
		return res.end(
			JSON.stringify({ models: [{ type: 'llm', key: model, loaded_instances: [{ id: model }] }] })
		);
	assert.equal(req.url, '/v1/chat/completions');
	assert.equal(req.method, 'POST');
	let raw = '';
	for await (const chunk of req) raw += chunk;
	const payload = JSON.parse(raw);
	assert.equal(payload.model, model);
	const input = JSON.parse(payload.messages[1].content);
	calls.push(input);
	if (stage === 'cancel') return;
	const output =
		'lens' in input
			? { fov: 64 }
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
						fov: 48
					})),
					actions:
						(stage === 'repair' && !input.repair) ||
						stage === 'repeat' ||
						(stage === 'fallback' && input.repair)
							? []
							: [
									{
										target: 'ball',
										channel: 'position',
										start: 6,
										end: 18,
										from: [-1, 1, 0],
										to: [1, 1, 0]
									}
								]
				};
	res.end(
		JSON.stringify({
			choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }],
			usage: { prompt_tokens: 32, completion_tokens: 5 }
		})
	);
});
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
} = await openInstalledMedia([
	{ name: 'previs', directory: 'extensions/previs' },
	...(live ? [] : [{ name: 'enamel' }, { name: 'fold' }])
]);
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
		.or(button('Close'))
		.first()
		.waitFor({ timeout: live ? 200000 : 10000 });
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
	if (!live) {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		await set(child(local, 'port'), { Int: server.address().port });
	}
	await set(child(local, 'model'), { Str: model });
	stage = 'directions';
	const media = await create('previs');
	const brief = child(child(settings(media), 'directions'), 'description');
	await set(brief, {
		Str: 'Only one red sphere named ball moves from left to right. Exactly one position action. No other objects.'
	});
	const seq = children(node(media)).find((n) => n.node_type === 'golden.timeline.sequence');
	const items = (parent, type) =>
		children(parent).filter((n) => n.node_type === 'golden.timeline.' + type);
	const cues = () => items(child(node(seq.uuid), 'cues'), 'cue');
	const layers = () => items(node(seq.uuid), 'clips');
	const objects = () => children(child(settings(media), 'objects'));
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
		stage = 'cancel';
		await open(media);
		assert.equal(calls.length, 0);
		await button('Generate').click();
		await until(() => calls.length === 1);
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
		await set(child(child(cues()[1], 'extension_settings'), 'camera'), { Str: 'Near shot' });
		await button('Generate').click();
		await dialog.getByText(/media or provider changed/).waitFor();
		assert.equal(calls.length, 1);
		await button('Close').click();
		await closed();
		for (const attempt of ['repeat', 'fallback']) {
			stage = attempt;
			await open(media);
			await button('Generate').click();
			await review();
			await button('Request repair').click();
			await dialog
				.getByText(attempt === 'repeat' ? /same diagnostics/ : /previous valid proposal/)
				.waitFor();
			assert.equal(await button('Request repair').count(), 0);
			assert.equal(await button('Apply changes').count(), attempt === 'repeat' ? 0 : 1);
			await button('Cancel').click();
			await closed();
		}
		stage = 'stale';
		await open(media);
		await button('Generate').click();
		await review();
		await set(child(child(cues()[1], 'extension_settings'), 'camera'), { Str: 'Closer shot' });
		await button('Apply changes').click();
		await dialog.getByText(/Extension inputs changed/).waitFor();
		await button('Close').click();
		await closed();
		await refresh();
		assert.equal(objects()[0].uuid, original);
		assert.equal(layers().length, 0);
	}
	stage = live ? 'live' : 'repair';
	await open(media);
	const disclosure = await dialog.innerText();
	assert(
		disclosure.includes('Ball starts on the left.') && disclosure.includes('18.00 s'),
		disclosure
	);
	await button('Generate').click();
	await review();
	if (!live) {
		assert.equal(await button('Apply changes').count(), 0);
		assert.equal(await button('Request repair').count(), 1);
	}
	const revisions = [];
	for (let i = 0; i < 2 && (await button('Request repair').count()); i++) {
		revisions.push(await dialog.innerText());
		await button('Request repair').click();
		await review();
	}
	if (!live) assert(calls.at(-1).repair.diagnostics.length);
	await refresh();
	assert.equal(layers().length, 0);
	assert.equal(objects()[0].uuid, original);
	const reviewText = await dialog.innerText();
	const usage = await dialog.locator('small').innerText();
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
	assert.deepEqual(count, [3, 1]);
	const clip = items(layers()[1], 'clip')[0];
	const track = children(child(child(clip, 'extension_settings'), 'tracks'))[0];
	assert.equal(child(track, 'target').data.param.value.Str, target);
	assert.equal(child(track, 'property').data.param.value.Enum, 'Position');
	const from = child(track, 'from').data.param.value.Vec3;
	const to = child(track, 'to').data.param.value.Vec3;
	assert(to[0] > from[0]);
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
					repeatedDiagnosticsStopped: true,
					validFallback: true,
					staleRejected: true,
					repair: true
				})
	});
	if (!live) {
		stage = 'enamel';
		const enamel = await create('enamel');
		const lens = () => child(child(settings(enamel), 'camera'), 'lens').data.param.value.Float;
		assert.equal(lens(), 46);
		await open(enamel);
		await button('Generate').click();
		await review();
		assert.equal(calls.at(-1).lens, 46);
		await button('Apply changes').click();
		await closed();
		await until(() => lens() === 64);
		proof.cases.push({ name: 'enamel', before: 46, after: lens() });
		stage = 'fold';
		const fold = await create('fold');
		await action(media).waitFor();
		assert.equal(await action(fold).count(), 0);
		proof.cases.push({ name: 'fold', action: false });
	}
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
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
