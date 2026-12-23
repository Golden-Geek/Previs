// Run from the repository root with a fresh evidence path and an optional LM Studio model.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { animatedScene } from './animated-scene.mjs';
import { checkAnnotations } from './annotations.mjs';
import { materialize } from '../materialize.ts';

const live = process.argv[3];
const pixelsOnly = process.argv.includes('--pixels-only');
if (pixelsOnly) assert(live && !live.startsWith('--'), 'Supply an LM Studio model first.');
const model = live || 'fixture/small';
const alternateModel = 'fixture/alternate';
let stage = 'startup',
	result;
const calls = [];
const digest = (uri) =>
	createHash('sha256')
		.update(Buffer.from(uri.split(',')[1], 'base64'))
		.digest('hex');
const server = createServer(async (req, res) => {
	res.setHeader('content-type', 'application/json');
	if (req.url === '/api/v1/models')
		return res.end(
			JSON.stringify({
				models: [model, alternateModel].map((id) => ({
					type: 'llm',
					key: id,
					capabilities: { vision: true },
					loaded_instances: [{ id }]
				}))
			})
		);
	assert.equal(req.url, '/v1/chat/completions');
	let raw = '';
	for await (const chunk of req) raw += chunk;
	const payload = JSON.parse(raw);
	const content = payload.messages[1].content;
	const images = Array.isArray(content)
		? content.filter((part) => part.type === 'image_url').map((part) => digest(part.image_url.url))
		: [];
	const input = JSON.parse(
		Array.isArray(content) ? content.find((part) => part.type === 'text').text : content
	);
	calls.push({ input, images, model: payload.model });
	res.end(
		JSON.stringify({
			choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }],
			usage: { prompt_tokens: 110, completion_tokens: 10 }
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
	child,
	verifyHost,
	page,
	operation,
	undo,
	create,
	ballScene
} = await animatedScene(false, [{ name: 'enamel' }]);
const dialog = page
	.locator('.gc-confirmation-dialog')
	.filter({ has: page.locator('#media-generation-title') });
const button = (name) => dialog.getByRole('button', { name, exact: true });
const open = async (media, name = 'Generate with AI') => {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	await page
		.locator(
			'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
		)
		.first()
		.getByRole('button', { name, exact: true })
		.click();
};
const snapshot = (media) => operation('mediaGenerationInputs', { media, focus: true });
const begin = async (media) => {
	await open(media);
	await button('Revise scene').click({ timeout: 5000 });
	await dialog.getByLabel('Requested changes').waitFor({ timeout: 3000 });
};
const draw = async (tool, points, label) => {
	await button(tool).click();
	if (label) await dialog.getByLabel('Mark label').fill(label);
	const canvas = dialog.locator('canvas');
	await canvas.scrollIntoViewIfNeeded();
	const box = await canvas.boundingBox();
	for (const [i, [x, y]] of points.entries()) {
		await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: i ? 6 : 1 });
		if (!i) await page.mouse.down();
	}
	await page.mouse.up();
};
const uploaded = () =>
	dialog.locator('.references img').evaluateAll((imgs) => imgs.map((i) => i.src));
const done = async () => {
	await button('Done').click();
	await button('Review & send').click();
	return (await uploaded()).map(digest);
};
const cancel = async () => {
	await button('Cancel').click();
	await dialog.waitFor({ state: 'hidden' });
};
const ink = async (value) =>
	dialog.getByLabel('Ink color').evaluate((element, color) => {
		element.value = color;
		element.dispatchEvent(new Event('input', { bubbles: true }));
		element.dispatchEvent(new Event('change', { bubbles: true }));
	}, value);
try {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	const providers = (await post('snapshot', { scope: 'wholeGraph' })).nodes.find(
		(n) => n.decl_id === 'ai_providers'
	);
	await refresh();
	const local = child(providers, 'lm_studio');
	assert.equal(child(providers, 'provider').data.param.value.Enum, 'lm_studio');
	if (!live) {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		await set(child(local, 'port'), { Int: server.address().port });
	} else await set(child(local, 'skip_reasoning'), { Bool: true });
	await set(child(local, 'model'), { Str: model });
	proof.model = model;
	stage = 'setup';
	const { media, guard, input, proposal } = await ballScene();

	page.setDefaultTimeout(5000);
	await operation('applyExtensionPatch', {
		media,
		guard,
		...materialize(proposal, input, input.fps)
	});
	await refresh();
	const prior = await snapshot(media);
	assert.equal(prior.referenceImages, true);
	assert(!('references' in prior.input));
	stage = 'sketch';
	await begin(media);
	const prompt =
		'Look at the large rectangle in the supplied picture. Change only @ball color to the nearest pure primary RGB color shown there. Set one RGB channel to 1, the other two to 0 and alpha to 1.';
	await dialog.getByLabel('Requested changes').fill(prompt);
	await button('Add references').click();
	await button('New sketch').click();
	const thumbnail = () => dialog.locator('.strip img').first().getAttribute('src');
	const empty = await thumbnail();
	await ink('#0000ff');
	await draw(
		'Block',
		[
			[0.23, 0.23],
			[0.78, 0.78]
		],
		'Match this color'
	);
	const block = await thumbnail();
	assert.notEqual(empty, block);
	await button('Undo').click();
	assert.equal(await thumbnail(), empty);
	await button('Redo').click();
	assert.equal(await thumbnail(), block);
	await ink('#202633');
	await draw('Freehand', [
		[0.26, 0.84],
		[0.34, 0.88],
		[0.67, 0.88],
		[0.76, 0.84]
	]);
	assert.notEqual(await thumbnail(), block);
	await draw(
		'Arrow',
		[
			[0.05, 0.48],
			[0.35, 0.48]
		],
		'ball'
	);
	await dialog
		.getByLabel('Caption', { exact: true })
		.fill('Use the marked color as the new base color.');
	await dialog.getByLabel('Time (s)').fill('9999');
	assert(await button('Done').isDisabled());
	await dialog.getByLabel('Time (s)').fill('6');
	if (pixelsOnly) await dialog.getByRole('checkbox', { name: /Include block/ }).uncheck();
	await dialog.screenshot({ path: path.join(root, 'drawing.png') });
	const preview = await done();
	assert.equal(preview.length, 1);
	const display = await dialog.locator('figcaption').innerText();
	if (pixelsOnly) assert.doesNotMatch(display, /sRGB|Marks/);
	else {
		assert.match(display, /block "Match this color" sRGB \[0,0,1\]/);
		assert.match(display, /arrow "ball"/);
	}
	await dialog.screenshot({ path: path.join(root, 'approval.png') });
	const jpeg = (await uploaded())[0];
	const imageSize = await dialog.locator('.references img').evaluate(async (img) => {
		await img.decode();
		return [img.naturalWidth, img.naturalHeight];
	});
	assert.deepEqual(imageSize, [1024, 576]);
	await writeFile(path.join(root, 'sketch.jpg'), Buffer.from(jpeg.split(',')[1], 'base64'));
	assert.equal(calls.length, 0);
	await button('Back').click();
	if (!live) {
		await dialog.getByRole('combobox', { name: 'Model', exact: true }).selectOption(alternateModel);
		assert.equal(await dialog.getByLabel('Requested changes').inputValue(), prompt);
	}
	await button('Review & send').click();
	if (!live) {
		await dialog.getByText('Review images for ' + alternateModel, { exact: true }).waitFor();
		assert.equal(await dialog.getByRole('combobox', { name: 'Provider', exact: true }).count(), 0);
	}
	assert.deepEqual((await uploaded()).map(digest), preview);
	assert.equal(calls.length, 0);
	stage = 'focus';
	result = { changes: [{ slot: 0, field: 'color', value: [0, 0, 1, 1] }] };
	const start = performance.now();
	await button('Send with 1 image').click();
	await button('Apply changes')
		.or(dialog.locator('.gc-confirmation-error'))
		.waitFor({ timeout: live ? 180000 : 7000 });
	proof.focus = {
		ms: Math.round(performance.now() - start),
		prompt,
		imageSize,
		display,
		preview,
		usage: await dialog.locator('small').filter({ hasText: 'input tokens' }).innerText()
	};
	await dialog.screenshot({ path: path.join(root, 'change.png') });
	if (await dialog.locator('.gc-confirmation-error').count()) {
		proof.focus.error = await dialog.locator('.gc-confirmation-error').innerText();
		await refresh();
		assert.deepEqual((await snapshot(media)).focusRows, prior.focusRows);
		await writeFile(path.join(root, 'rejected.json'), JSON.stringify(proof, null, 2));
		throw Error(proof.focus.error);
	}
	if (!live) {
		assert.equal(calls.length, 1);
		assert.deepEqual(calls[0].images, preview);
		assert.equal(calls[0].model, alternateModel);
		const [reference] = calls[0].input.references;
		assert.equal(reference.at, 6);
		assert(reference.caption.startsWith('Use the marked color as the new base color.'));
		assert(display.includes(reference.caption));
		assert.deepEqual(
			calls[0].input.rows.map((row) => row.name),
			['ball']
		);
	}
	await button('Apply changes').click();
	await dialog.waitFor({ state: 'hidden' });
	await refresh();
	const after = await snapshot(media);
	proof.focus.color = after.focusRows[0].values.color.Color;
	assert.deepEqual(proof.focus.color, [0, 0, 1, 1]);
	const expected = structuredClone(prior.focusRows);
	expected[0].values.color.Color = [0, 0, 1, 1];
	assert.deepEqual(after.focusRows, expected);
	await undo();
	await refresh();
	assert.deepEqual((await snapshot(media)).focusRows, prior.focusRows);
	if (!live) {
		const upload = async () => {
			await dialog.locator('input[type=file]').setInputFiles(path.join(root, 'sketch.jpg'));
			await button('Reference 1').waitFor();
		};
		stage = 'multiple';
		await open(media);
		await button('Add references').click();
		await upload();
		await dialog.getByLabel('Caption', { exact: true }).fill('Color and framing');
		await button('New sketch').click();
		await dialog.getByLabel('Caption', { exact: true }).fill('Discard this');
		await button('Remove').click();
		await button('New sketch').click();
		await draw(
			'Block',
			[
				[0.1, 0.42],
				[0.32, 0.82]
			],
			'Start'
		);
		await draw(
			'Arrow',
			[
				[0.34, 0.62],
				[0.78, 0.62]
			],
			'Move'
		);
		await dialog.getByLabel('Caption', { exact: true }).fill('Movement at the cue');
		await dialog.getByRole('checkbox', { name: /Include block/ }).uncheck();
		await dialog.getByLabel('Time (s)').fill('6');
		const pair = await done();
		assert.equal(new Set(pair).size, 2);
		assert.equal(calls.length, 1);
		result = proposal;
		await button('Send with 2 images').click();
		await button('Apply changes').waitFor({ timeout: 10000 });
		assert.equal(calls.length, 2);
		assert.deepEqual(calls[1].images, pair);
		assert.deepEqual(calls[1].input.references, [
			{ caption: 'Color and framing' },
			{ caption: 'Movement at the cue', at: 6 }
		]);
		assert(!JSON.stringify(calls[1]).includes('Discard this'));
		assert(!JSON.stringify(calls[1]).includes('sketch.jpg'));
		await cancel();
		stage = 'text';
		await open(media);
		await button('Add references').click();
		await upload();
		await dialog.getByLabel('Caption', { exact: true }).fill('Private');
		await button('Done').click();
		await button('Remove all').click();
		await button('Generate').click();
		await button('Apply changes').waitFor({ timeout: 10000 });
		assert.equal(calls.length, 3);
		assert.deepEqual(calls[2].images, []);
		assert(!('references' in calls[2].input));
		await cancel();
		stage = 'enamel';
		const tile = await create('enamel');
		await open(tile.media);
		await dialog.getByLabel('Auto-correct').selectOption({ label: 'Up to 1 pass' });
		await button('Add references').click();
		await upload();
		await dialog.getByLabel('Caption', { exact: true }).fill('Wide lens');
		const enamel = await done();
		result = { fov: 10 };
		await button('Send with 1 image').click();
		await button('Apply changes').waitFor({ timeout: 10000 });
		assert.equal(calls.length, 5);
		assert.deepEqual(calls[3].images, enamel);
		assert.deepEqual(calls[3].input.references, [{ caption: 'Wide lens' }]);
		assert.deepEqual(calls[4].images, []);
		assert(!('references' in calls[4].input));
		assert(calls[4].input.previous);
		await cancel();
		stage = 'stale';
		await open(tile.media);
		await button('Add references').click();
		await upload();
		await done();
		await set(child(local, 'model'), { Str: 'fixture/changed' });
		await button('Send with 1 image').click();
		await dialog.getByText(/media or provider changed/).waitFor();
		assert.equal(calls.length, 5);
		await cancel();
		await set(child(local, 'model'), { Str: model });
		stage = 'annotations';
		result = proposal;
		proof.annotations = await checkAnnotations({
			media,
			tile,
			root,
			open,
			button,
			draw,
			done,
			dialog,
			cancel,
			undo,
			refresh,
			snapshot,
			calls,
			post,
			node,
			child,
			local,
			set,
			operation
		});
		proof.cases = [
			'undo marks',
			'redo marks',
			'timestamp bounds',
			'explicit approval',
			'exact JPEGs',
			'focus scope',
			'multiple images',
			'remove',
			'text only',
			'automatic repair without images',
			'stale model'
		];
		proof.sent = calls.map(({ images, input }) => ({ images, references: input.references }));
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
