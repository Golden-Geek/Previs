import { collectionRows } from './rows.mjs';
// Run from the repository root with a fresh evidence path and an optional LM Studio model.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { animatedScene } from './animated-scene.mjs';
import { materialize } from '../materialize.ts';

const live = process.argv[3];
const model = live || 'fixture/small';
const alternateModel = 'fixture/alternate';
let stage = 'startup',
	result;
const calls = [];
const server = createServer(async (req, res) => {
	res.setHeader('content-type', 'application/json');
	if (req.url === '/api/v1/models')
		return res.end(
			JSON.stringify({
				models: [model, alternateModel].map((id) => ({
					type: 'llm',
					key: id,
					capabilities: { vision: true, reasoning: { allowed_options: ['off', 'on'] } },
					loaded_instances: [{ id }]
				}))
			})
		);
	assert.equal(req.url, '/v1/chat/completions');
	let raw = '';
	for await (const chunk of req) raw += chunk;
	const payload = JSON.parse(raw);
	calls.push({
		input: JSON.parse(payload.messages[1].content),
		bytes: Buffer.byteLength(raw),
		model: payload.model,
		effort: payload.reasoning_effort
	});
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
	children,
	child,
	verifyHost,
	page,
	operation,
	items,
	seq,
	seek,
	enabled,
	undo,
	create,
	ballScene
} = await animatedScene(false, [{ name: 'enamel' }]);
const dialog = page
	.locator('.gc-confirmation-dialog')
	.filter({ has: page.locator('#media-generation-title') });
const button = (name) => dialog.getByRole('button', { name, exact: true });
const outliner = dialog.getByRole('tree', { name: 'Edit targets' });
const search = dialog.getByRole('searchbox', { name: 'Search objects and tracks' });
const targetRow = (id) => outliner.locator(`[data-tree-node-id="${node(id).node_id}"]`);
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
	if (!live && stage === 'selection') await dialog.getByLabel('Use current scene').check();
	await button('Revise scene').click({ timeout: 5000 });
	await dialog.getByLabel('Requested changes').waitFor({ timeout: 3000 });
};
proof.runs = [];
async function review(prompt, changes, names) {
	result = { changes };
	await dialog.getByLabel('Requested changes').fill(prompt);
	const start = performance.now();
	await button('Suggest changes').click({ timeout: 3000 });
	await button('Apply changes').waitFor({ timeout: live ? 180000 : 5000 });
	const ms = Math.round(performance.now() - start);
	const usage = await dialog.locator('small').filter({ hasText: 'input tokens' }).innerText();
	const run = { stage, ms, usage };
	if (!live) {
		const { input, bytes } = calls.at(-1);
		assert.deepEqual(Object.keys(input).sort(), ['prompt', 'rows']);
		assert.equal(input.prompt, prompt);
		assert(input.rows.every((r) => !r.id && !r.clip && !r.label));
		if (stage === 'selection') {
			const [row] = input.rows;
			assert.equal(row.shape, 'sphere');
			assert.equal(row.enabled, true);
			assert(!('shape' in row.values));
			run.context = { shape: row.shape, enabled: row.enabled };
		}
		if (stage === 'enamel') {
			const [row] = input.rows;
			assert.equal(row.enabled, false);
			assert(Array.isArray(row.context.turn) && !('turn' in row.values));
			run.context = { turn: row.context.turn, enabled: row.enabled };
		}
		if (names)
			assert.deepEqual(
				input.rows.map((r) => r.name),
				names
			);
		run.bytes = bytes;
	}
	proof.runs.push(run);
	console.log(run);
	await dialog.screenshot({ path: path.join(root, stage + '.png') });
	await button('Apply changes').click();
	await dialog.waitFor({ state: 'hidden', timeout: 3000 });
	await refresh();
}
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
	const { media, settings, ref, guard, input, proposal, cues } = await ballScene();
	for (const x of [-4, 4])
		proposal.objects.push({
			...proposal.objects[0],
			id: x < 0 ? 'west' : 'east',
			position: [x, 1, 1],
			shape: 'box'
		});
	const draft = materialize(proposal, input, input.fps);
	const objects = draft.settings.objects.collection;
	for (const object of objects.slice(1)) object.group = { parameter: { Str: 'pair' } };
	draft.settings.objects = {
		grouped: objects.map((fields, index) => ({ fields, path: index ? ['Props', 'Pair'] : [] }))
	};
	await operation('applyExtensionPatch', { media, guard, ...draft });
	await refresh();
	const subject = collectionRows(children, child(node(settings.uuid), 'objects'))[0];
	const position = child(subject, 'position');
	await seek(ref, 720);
	await operation('editSpatialMotion', {
		media,
		sequence: seq(ref).uuid,
		at: (await operation('spatialScene', { media: node(media).node_id })).motion.at,
		key: true,
		values: [{ parameter: position.uuid, value: [0.5, 1, 0] }]
	});
	await refresh();
	const rows = async () => (await snapshot(media)).focusRows;
	const original = await rows();

	const size = original.find((r) => r.property?.toLowerCase() === 'size');
	const move = original.find((r) => r.property?.toLowerCase() === 'position');
	await enabled(node(size.clip), false);
	await refresh();
	const invariant = () => {
		const lane = children(node(move.clip)).find(
			(c) => c.node_type === 'mapgyver.sequence.animation'
		);
		const keys = children(lane)
			.filter((n) => n.node_type === 'animation_curve')
			.map((axis) =>
				children(axis)
					.filter((n) => child(n, 'position'))
					.map((k) => [k.uuid, children(k).map((p) => [p.decl_id, p.data.param?.value])])
			);
		assert.deepEqual(
			keys.map((k) => k.length),
			[3, 3, 3]
		);
		return {
			keys,
			cues: cues().map((c) => [c.uuid, child(c, 'time_ms').data.param.value]),
			disabled: node(size.clip).meta.enabled,
			clips: items(seq(ref), 'clips').flatMap((l) =>
				items(l, 'clip').map((c) => [
					c.uuid,
					l.uuid,
					c.meta.enabled,
					child(c, 'follow_cues').data.param.value.Bool,
					['start_ms', 'length_ms', 'offset_ms', 'fade_in_ms', 'fade_out_ms'].map(
						(id) => child(child(c, 'timing'), id).data.param.value.Float
					)
				])
			)
		};
	};
	const locked = invariant();
	assert.equal(locked.disabled, false);
	const expected = await rows();
	const check = async () => {
		assert.deepEqual(await rows(), expected);
		assert.deepEqual(invariant(), locked);
	};
	stage = 'selection';
	await open(media, 'Open 3D Editor');
	await page
		.locator(
			'[data-panel-id="scene-editor"] [role="treeitem"][data-tree-node-id="' +
				subject.node_id +
				'"] .outliner-item-label'
		)
		.click();
	await begin(media);
	const picked = outliner.getByRole('checkbox', { checked: true });
	assert.equal(await picked.count(), 1);
	assert(await targetRow(subject.uuid).getByRole('checkbox').isChecked());
	const selectionPrompt = 'Change only the selected object color to pure green RGBA [0,1,0,1].';
	if (!live) {
		const providerChoice = dialog.getByRole('combobox', { name: 'Provider', exact: true });
		const modelChoice = dialog.getByRole('combobox', { name: 'Model', exact: true });
		const effortChoice = dialog.getByRole('combobox', { name: 'Effort', exact: true });
		const prompt = dialog.getByLabel('Requested changes');
		await prompt.fill(selectionPrompt);
		await providerChoice.selectOption('chatgpt');
		await effortChoice.selectOption('high');
		await providerChoice.selectOption('openai');
		const apiModel = dialog.getByRole('textbox', { name: 'Model', exact: true });
		await apiModel.fill('fixture/api');
		await apiModel.press('Tab');
		await providerChoice.selectOption('lm_studio');
		await modelChoice.selectOption(alternateModel);
		await effortChoice.selectOption('skip');
		await button('Suggest changes').and(dialog.locator(':enabled')).waitFor();
		await refresh();
		assert.equal(
			child(child(providers, 'chatgpt'), 'reasoning_effort').data.param.value.Enum,
			'high'
		);
		assert.equal(child(child(providers, 'openai'), 'model').data.param.value.Str, 'fixture/api');
		assert.equal(await prompt.inputValue(), selectionPrompt);
		assert(await targetRow(subject.uuid).getByRole('checkbox').isChecked());
		assert.equal(calls.length, 0);
	}
	await dialog.screenshot({ path: path.join(root, 'selection-input.png') });
	await review(selectionPrompt, [{ slot: 0, field: 'color', value: [0, 1, 0, 1] }], ['ball']);
	if (!live) {
		assert.equal(calls.at(-1).model, alternateModel);
		assert.equal(calls.at(-1).effort, 'none');
		proof.promptSettings = { model: calls.at(-1).model, effort: calls.at(-1).effort };
	}
	expected[0].values.color = { Color: [0, 1, 0, 1] };
	await check();
	await undo();
	await refresh();
	assert.deepEqual((await rows())[0].values.color, original[0].values.color);
	await intent({ kind: 'redo' });
	await refresh();
	await check();
	const mention = async () => {
		await begin(media);
		while (await picked.count()) await picked.first().uncheck();
	};
	if (!live) {
		stage = 'whole-scene';
		await mention();
		await dialog.getByText('Whole scene', { exact: true }).waitFor();
		await review(
			'Let the ball glow with emission 1.',
			[{ slot: 0, field: 'emission', value: [1] }],
			['ball', 'west', 'east']
		);
		assert.equal((await rows())[0].values.emission.Float, 1);
		await undo();
		await refresh();
		await check();
	}
	stage = 'group';
	await mention();
	const pair = outliner.getByRole('treeitem', { name: 'Pair', exact: true });
	await pair.focus();
	await pair.press('ArrowLeft');
	assert.equal(await pair.getAttribute('aria-expanded'), 'false');
	await search.fill('west');
	assert.equal(await pair.getAttribute('aria-expanded'), 'true');
	await targetRow(original[1].id).getByRole('checkbox').waitFor();
	assert.equal(await targetRow(original[2].id).count(), 0);
	await pair.getByRole('checkbox').check();
	assert(await targetRow(original[1].id).getByRole('checkbox').isChecked());
	assert(
		await outliner
			.getByRole('checkbox', { name: 'Select Objects', exact: true })
			.evaluate((checkbox) => checkbox.indeterminate)
	);
	await search.fill('');
	assert.equal(await pair.getAttribute('aria-expanded'), 'false');
	await pair.press('ArrowRight');
	assert(await targetRow(original[2].id).getByRole('checkbox').isChecked());
	await pair.getByRole('checkbox').uncheck();
	const request = dialog.getByLabel('Requested changes');
	await request.fill('Adjust @missing');
	assert(await button('Suggest changes').isDisabled());
	await request.fill('Adjust @track:camera.Eye');
	assert(await button('Suggest changes').isDisabled());
	await request.fill('');
	assert.deepEqual(
		original.find((row) => row.name === 'west').folders.map((folder) => folder.label),
		['Props', 'Pair']
	);
	await pair.getByRole('checkbox').check();
	assert(await targetRow(original[1].id).getByRole('checkbox').isChecked());
	assert(await targetRow(original[2].id).getByRole('checkbox').isChecked());
	await review(
		'Set emission to 2 on both objects in @group:pair. Change nothing else.',
		[0, 1].map((slot) => ({ slot, field: 'emission', value: [2] })),
		['west', 'east']
	);
	for (const row of expected.slice(1, 3)) row.values.emission = { Float: 2 };
	await check();
	await undo();
	await refresh();
	assert.deepEqual((await rows()).slice(1, 3), original.slice(1, 3));
	await intent({ kind: 'redo' });
	await refresh();
	await check();
	stage = 'track';
	await mention();
	await search.fill('ball position');
	const motion = targetRow(move.id);
	await request.fill('Adjust @track:ball.Position');
	assert(await motion.getByRole('checkbox').isDisabled());
	await request.fill('');
	await motion.focus();
	await motion.press('Space');
	assert(await motion.getByRole('checkbox').isChecked());
	await search.fill('');
	await review(
		'Change only the selected track’s to endpoint to [3,1,0].',
		[{ slot: 0, field: 'to', value: [3, 1, 0] }],
		['ball']
	);
	expected.find((r) => r.id === move.id).values.to = { Vec3: [3, 1, 0] };
	await check();
	const pose = (await operation('spatialScene', { media: node(media).node_id })).motion.pose;
	assert(Math.abs(pose[node(position.uuid).node_id].Vec3[0] - 1.5) < 1e-5);
	stage = 'guards';
	const current = await snapshot(media);
	const change = { slot: 0, field: 'emission', before: { Float: 0 }, value: { Float: 1 } };
	const patch = {
		media,
		guard: current.guard,
		settings: {},
		focus: { scope: [subject.uuid], changes: [change] }
	};
	const validate = (p) => operation('validateExtensionPatch', p);
	await validate(patch);
	for (const invalid of [
		{ slot: 1 },
		{ field: 'key' },
		{ field: 'shape', before: { Int: 1 }, value: { Int: 2 } },
		{ value: { Int: 1 } },
		{ before: { Float: 2 } },
		{ value: { Float: 30 } }
	]) {
		await assert.rejects(
			validate({ ...patch, focus: { ...patch.focus, changes: [{ ...change, ...invalid }] } }),
			/scope|constraint/
		);
	}
	await assert.rejects(
		validate({ ...patch, focus: { ...patch.focus, changes: [change, change] } }),
		/Duplicate/
	);
	await assert.rejects(validate({ ...patch, layers: [] }), /cannot replace/);
	await assert.rejects(operation('applyExtensionPatch', { ...patch, guard }), /inputs changed/);
	await refresh();
	await check();
	proof.guards = [
		'slot',
		'field',
		'type',
		'previous value',
		'bounds',
		'duplicate',
		'replacement',
		'stale'
	];
	stage = 'reopen';
	const project = path.join(root, 'focused.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await post('project-load', { path: project });
	await refresh();
	await check();
	proof.preserved = {
		manualKeys: locked.keys.map((k) => k.length),
		cues: locked.cues.length,
		clips: locked.clips.length,
		rows: expected.length,
		disabled: true,
		midpointX: 1.5,
		undoRedo: true,
		reopen: true
	};
	if (!live) {
		stage = 'enamel';
		const tile = await create('enamel');
		const target = (await snapshot(tile.media)).focusRows[0].id;
		await enabled(node(target), false);
		await refresh();
		await begin(tile.media);
		await targetRow(target).getByRole('checkbox').check();
		await review('Set tile z to 0.75', [{ slot: 0, field: 'z', value: [0.75] }]);
		assert.equal((await snapshot(tile.media)).focusRows[0].values.z.Float, 0.75);
		assert.equal(node(target).meta.enabled, false);
	}
	stage = 'full';
	await open(media);
	result = proposal;
	const start = performance.now();
	await button('Generate').click();
	await button('Apply changes').waitFor({ timeout: live ? 200000 : 6000 });
	const ms = Math.round(performance.now() - start);
	proof.runs.push({
		stage,
		ms,
		usage: await dialog.locator('small').filter({ hasText: 'input tokens' }).innerText(),
		bytes: live ? undefined : calls.at(-1).bytes
	});
	if (!live) {
		assert.equal(calls.length, 6);
		assert(!Object.hasOwn(calls.at(-1).input, 'currentScene'));
		assert(proof.runs.slice(0, 3).every((r) => r.bytes < calls.at(-1).bytes));
	}
	await button('Cancel').click();
	await refresh();
	await check();
	if (!live) {
		stage = 'generate-light';
		await set(child(child(node(settings.uuid), 'directions'), 'description'), {
			Str: 'Move a red ball under a warm spotlight, then cut closer.'
		});
		result = {
			...proposal,
			objects: [
				...proposal.objects,
				{
					id: 'keyLight',
					shape: 'spot',
					position: [0, 4, 0],
					rotation: [-90, 0, 0],
					size: [0.35, 0.35, 0.35],
					color: [1, 0.8, 0.5]
				}
			],
			actions: [
				...proposal.actions,
				{ target: 'keyLight', channel: 'power', from: [4, 0, 0], to: [18, 0, 0], start: 6, end: 18 }
			]
		};
		await open(media);
		await button('Generate').click();
		await button('Apply changes').click({ timeout: 6000 });
		await dialog.waitFor({ state: 'hidden', timeout: 3000 });
		await refresh();
		const keyLight = async () =>
			(await snapshot(media)).focusRows.find((r) => !r.clip && r.name === 'keyLight');
		assert.equal((await keyLight()).values.power.Float, 4);
		const litScene = result;
		stage = 'focus-light';
		await mention();
		await review(
			'Set @group:lights to a cone angle of 25 degrees.',
			[{ slot: 0, field: 'cone', value: [25] }],
			['keyLight']
		);
		const [row] = calls.at(-1).input.rows;
		assert.equal(row.shape, 'spot');
		assert(!('size' in row.values));
		assert.equal((await keyLight()).values.cone.Float, 25);
		await undo();
		assert.equal((await keyLight()).values.cone.Float, 55);
		await undo();
		await refresh();
		await check();
		proof.cases.push(
			'generate a spotlight and power animation',
			'edit beam by mention',
			'undo beam edit and generation'
		);
		stage = 'current-scene';
		result = litScene;
		await intent({ kind: 'redo' });
		await refresh();
		const item = async (item) => {
			await operation('applyExtensionPatch', {
				media,
				guard: (await snapshot(media)).guard,
				settings: {},
				item
			});
			await refresh();
		};
		const objects = async () => (await rows()).filter((r) => !r.clip);
		const byName = async (name) => node((await objects()).find((r) => r.name === name).id);
		const baseline = (await snapshot(media)).sceneBaseline;
		assert.deepEqual([...baseline].sort(), ['ball', 'east', 'keyLight', 'west']);
		await item({ add: 'cube' });
		await set(child(await byName('cube1'), 'position'), { Vec3: [3, 2, 1] });
		await enabled(await byName('east'), false);
		await item({ remove: (await byName('west')).uuid });
		await undo();
		await refresh();
		assert(await byName('west'));
		await intent({ kind: 'redo' });
		await refresh();
		const saved = path.join(root, 'context.mapgyver');
		assert((await post('project-save', { path: saved })).ok);
		await post('project-new', {});
		await post('project-load', { path: saved });
		await refresh();
		const before = await objects();
		assert.deepEqual((await snapshot(media)).sceneBaseline, baseline);
		const share = dialog.getByLabel('Use current scene');
		await open(media);
		await share.waitFor({ timeout: 4000 });
		assert(!(await share.isChecked()));
		await share.check();
		const summary = await dialog.locator('.scene-context').innerText();
		assert.match(summary, /3 visible .*1 added .*1 disabled .*1 removed/);
		await dialog.screenshot({ path: path.join(root, 'context.png') });
		await button('Generate').click();
		await button('Request repair').waitFor({ timeout: 6000 });
		const scene = calls.at(-1).input.currentScene;
		assert.deepEqual(scene.added, ['cube1']);
		assert.deepEqual(scene.disabled, ['east']);
		assert.deepEqual(scene.removed, ['west']);
		assert.deepEqual(scene.objects.map((o) => o.id).sort(), ['ball', 'cube1', 'keyLight']);
		const cube = scene.objects.find((o) => o.id === 'cube1');
		assert.deepEqual(cube.position, [3, 2, 1]);
		assert.equal(cube.shape, 'box');
		assert(!('power' in cube));
		const light = scene.objects.find((o) => o.id === 'keyLight');
		assert.equal(light.shape, 'spot');
		assert.equal(light.power, 4);
		assert(!('roughness' in light));
		for (const row of before) assert(!JSON.stringify(scene).includes(row.id));
		assert.match(await dialog.innerText(), /Keep manually added IDs/);
		assert.match(await dialog.innerText(), /Omit disabled or removed IDs/);
		result = {
			...result,
			objects: [
				...result.objects.filter((o) => !['west', 'east'].includes(o.id)),
				{ ...proposal.objects[1], id: 'cube1', position: [3, 2, 1] }
			]
		};
		await button('Request repair').click();
		await button('Apply changes').waitFor({ timeout: 6000 });
		const repaired = calls.at(-1).input;
		assert.deepEqual(repaired.currentScene, scene);
		assert.match(repaired.repair.diagnostics.join(' '), /cube1/);
		await button('Apply changes').click();
		await dialog.waitFor({ state: 'hidden', timeout: 3000 });
		await refresh();
		assert.deepEqual((await snapshot(media)).sceneBaseline.sort(), ['ball', 'cube1', 'keyLight']);
		await undo();
		await refresh();
		assert.deepEqual((await snapshot(media)).sceneBaseline, baseline);
		assert.deepEqual(await objects(), before);
		proof.context = {
			scene,
			diagnostics: repaired.repair.diagnostics,
			defaultOff: true,
			reopen: true,
			repair: true,
			undo: true
		};
		stage = 'enamel-context';
		const other = await create('enamel');
		result = { fov: 48 };
		await open(other.media);
		await share.check({ timeout: 5000 });
		await button('Generate').click();
		await button('Apply changes').waitFor({ timeout: 6000 });
		const tiles = calls.at(-1).input.currentScene;
		assert(Array.isArray(tiles.rows[0].context.turn));
		assert(!('id' in tiles.rows[0]));
		proof.enamelScene = tiles;
		await button('Cancel').click();
		stage = 'stale-scene';
		await open(media);
		await share.check({ timeout: 5000 });
		const sent = calls.length;
		await set(child(await byName('cube1'), 'position'), { Vec3: [4, 2, 1] });
		await button('Generate').click();
		await button('Close').waitFor({ timeout: 5000 });
		assert.match(await dialog.innerText(), /changed. Open generation again/);
		assert.equal(calls.length, sent);
		proof.context.staleRejectedBeforeSend = true;
		await button('Close').click();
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
