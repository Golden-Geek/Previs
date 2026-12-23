import { collectionRows } from './rows.mjs';
// Native menu, output, edit history and persistence. No AI credentials or downloads.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { animatedScene } from './animated-scene.mjs';
import { materialize } from '../materialize.ts';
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
	seek,
	undo,
	create,
	ballScene,
	check
} = await animatedScene(false, [{ name: 'enamel' }]);
const panel = page.locator('[data-panel-id="scene-editor"]');
const button = (name) => panel.getByRole('button', { name, exact: true });
const add = panel.locator('[title="Add scene object"] button').first();
const toggle = (n) =>
	panel
		.locator('[role="treeitem"][data-tree-node-id="' + n.node_id + '"]')
		.getByRole('switch', { name: 'Toggle node enabled' });
async function switchOff(n) {
	assert(n.meta.can_be_disabled && n.meta.enabled);
	await toggle(n).click({ timeout: 4000 });
	await panel
		.locator(
			'[role="treeitem"][data-tree-node-id="' +
				n.node_id +
				'"] [role="switch"][aria-checked="false"]'
		)
		.waitFor({ timeout: 4000 });
	await refresh();
	assert.equal(node(n.uuid).meta.enabled, false);
}
async function open(media, editor = 'Open 3D Editor') {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	await page
		.locator(
			'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
		)
		.first()
		.getByRole('button', { name: editor, exact: true })
		.click();
	if (editor === 'Open 3D Editor') await add.waitFor({ timeout: 5000 });
}
async function choose(label) {
	await add.click({ timeout: 3000 });
	await page.getByText(label, { exact: true }).last().click({ timeout: 3000 });
	await button('Remove ' + label + ' 1').waitFor({ timeout: 3000 });
	await refresh();
}
try {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').waitFor();
	const { media, settings, ref, input, proposal, cues, cut } = await ballScene();
	await intent({ kind: 'patchMeta', node: node(cut).node_id, patch: { label: 'Close shot' } });
	const guard = async () => (await operation('extensionInputs', { media })).guard;
	const apply = async (item, g) =>
		operation('applyExtensionPatch', { media, guard: g ?? (await guard()), settings: {}, item });
	const rows = () => collectionRows(children, child(node(settings.uuid), 'objects'));
	const key = (n) => child(n, 'key').data.param.value.Str;
	const find = (id) => rows().find((n) => key(n) === id);
	assert.equal(rows().length, 1);
	assert(rows()[0].meta.can_be_disabled);
	assert(!child(node(settings.uuid), 'objects').meta.can_be_disabled);
	await operation('applyExtensionPatch', {
		media,
		guard: await guard(),
		...materialize(proposal, input, input.fps)
	});
	await refresh();
	proof.labels = {
		objects: rows().map((n) => n.meta.label),
		cues: cues()
			.map((n) => n.meta.label)
			.sort()
	};
	console.log(proof.labels);
	assert.equal(find('ball').meta.label, 'ball');
	assert.deepEqual(proof.labels.cues, ['Close shot', 'Move across']);
	await undo();
	await refresh();
	assert(cues().some((n) => /^Cue/.test(n.meta.label)));
	await intent({ kind: 'redo' });
	await refresh();
	await seek(ref, 540);
	await open(media);
	await check(ref, 'before', ({ red }) => red > 500);
	const stale = await guard();
	await switchOff(find('ball'));
	await check(ref, 'disabled', ({ red, floor }) => red < 20 && floor > 60);
	await assert.rejects(apply({ add: 'cube' }, stale), /changed/);
	await undo();
	await check(ref, 'undoDisable', ({ red }) => red > 500);
	await refresh();
	assert(find('ball').meta.enabled);
	await button('Remove Ball').click();
	await button('Remove Ball').waitFor({ state: 'hidden', timeout: 3000 });
	await refresh();
	assert.equal(rows().length, 0);
	await check(ref, 'empty', ({ red, floor }) => red === 0 && floor > 60);
	await choose('Sphere');
	assert.equal(rows().length, 1);
	assert(find('sphere1').meta.can_be_disabled);
	await undo();
	await undo();
	await refresh();
	assert(find('ball'));
	await check(
		ref,
		'undoEmpty',
		({ red, x }) => red > 500 && Math.abs(x - proof.samples.before.x) < 1
	);
	await choose('Cube');
	const folder = (parent, label) => children(parent).find((n) => n.meta.label === label);
	const props = () => folder(child(node(settings.uuid), 'objects'), 'Props');
	const primitives = () => folder(props(), 'Primitives');
	assert(!props().meta.can_be_disabled && !primitives().meta.can_be_disabled);
	assert.deepEqual(primitives().children, [find('cube1').node_id]);
	const collapse = async (label) => {
		const entry = panel
			.locator('[data-scene-kind="folder"]')
			.filter({ has: page.getByText(label, { exact: true }) });
		await entry.locator('.has-arrow > div[aria-hidden="true"]').first().click({ timeout: 3000 });
	};
	await collapse('Props');
	await button('Remove Cube 1').waitFor({ state: 'hidden', timeout: 3000 });
	assert.equal(child(find('cube1'), 'shape').data.param.value.Int, 0);
	await set(child(find('cube1'), 'position'), { Vec3: [3, 1, 0] });
	await set(child(find('cube1'), 'color'), { Color: [0.12, 0.65, 0.85, 1] });
	await choose('Sphere');
	assert.equal(child(find('sphere1'), 'shape').data.param.value.Int, 1);
	assert.deepEqual(primitives().children, [find('cube1').node_id, find('sphere1').node_id]);
	proof.folderIds = [props().uuid, primitives().uuid];
	await set(child(find('sphere1'), 'position'), { Vec3: [-3, 1, 0] });
	await set(child(find('sphere1'), 'color'), { Color: [0.15, 0.85, 0.24, 1] });
	await check(
		ref,
		'primitives',
		({ red, x }) => red > 500 && Math.abs(x - proof.samples.before.x) < 1
	);
	const pose = async () =>
		(await operation('spatialScene', { media: node(media).node_id })).motion.pose[
			child(find('ball'), 'position').node_id
		].Vec3;
	proof.pose = await pose();
	assert(proof.pose[0] > -1 && proof.pose[0] < 0);
	await panel.screenshot({ path: path.join(root, 'objects.png') });
	await button('Remove Ball').click();
	await button('Remove Ball').waitFor({ state: 'hidden', timeout: 3000 });
	await check(ref, 'removed', ({ red }) => red < 20);
	await undo();
	await refresh();
	assert.deepEqual(await pose(), proof.pose);
	await check(ref, 'restored', ({ red }) => red > 500);
	await button('Remove Sphere 1').click();
	await button('Remove Sphere 1').waitFor({ state: 'hidden', timeout: 3000 });
	await refresh();
	const focused = (
		await operation('mediaGenerationInputs', { media, focus: true })
	).focusRows.filter((n) => !n.clip);
	assert.deepEqual(
		focused.map((n) => n.name),
		rows().map(key)
	);
	assert(focused.some((n) => n.name === 'cube1' && n.values.position.Vec3[0] === 3));
	assert(!focused.some((n) => n.name === 'sphere1'));
	proof.focus = focused.map((n) => n.name);
	await switchOff(find('cube1'));
	const cube = (await operation('mediaGenerationInputs', { media, focus: true })).focusRows.find(
		(n) => n.name === 'cube1'
	);
	assert.equal(cube.enabled, false);
	assert.deepEqual(cube.context, { shape: { Int: 0 } });
	proof.disabledContext = { enabled: cube.enabled, context: cube.context };
	await panel.locator('aside.outliner').screenshot({ path: path.join(root, 'disabled.png') });
	await assert.rejects(apply({ remove: node(cut).uuid }), /Unknown scene item/);
	await assert.rejects(apply({ add: 'unknown' }), /Unknown scene preset/);
	const project = path.join(root, 'items.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await refresh();
	assert(!node(media));
	await post('project-load', { path: project });
	await refresh();
	assert.deepEqual([props().uuid, primitives().uuid], proof.folderIds);
	assert(find('cube1').meta.can_be_disabled && !find('cube1').meta.enabled);
	assert.equal(child(find('cube1'), 'position').data.param.value.Vec3[0], 3);
	assert.deepEqual(
		cues()
			.map((n) => n.meta.label)
			.sort(),
		proof.labels.cues
	);
	proof.reopened = rows().map(key);
	await apply({ remove: find('cube1').uuid });
	await refresh();
	await set(child(find('ball'), 'key'), { Str: 'sphere1' });
	const tracks = (
		await operation('mediaGenerationInputs', { media, focus: true })
	).focusRows.filter((n) => n.clip && n.name === 'ball');
	for (const tr of tracks) await set(child(node(tr.id), 'target'), { Str: 'sphere1' });
	assert(tracks.length);
	await apply({ add: 'cube' });
	await apply({ remove: find('ball').uuid });
	await apply({ add: 'sphere' });
	await refresh();
	assert(find('sphere2') && !find('sphere1'));
	proof.reservedTarget = 'sphere1';
	const tile = await create('enamel');
	await open(tile.media);
	await add.click({ timeout: 3000 });
	await button('Remove Tile 1').waitFor({ timeout: 3500 });
	await refresh();
	const tiles = () =>
		collectionRows(
			children,
			child(child(child(node(tile.media), 'parameters'), 'extension_settings'), 'tiles')
		);
	const allTiles = child(
		child(child(node(tile.media), 'parameters'), 'extension_settings'),
		'tiles'
	);
	const inlays = folder(folder(allTiles, 'Design'), 'Inlays');
	assert(!inlays.meta.can_be_disabled && inlays.children.length === 1);
	proof.independentFolders = ['Design', 'Inlays'];
	proof.tileDepths = tiles().map((n) => child(n, 'z').data.param.value.Float);
	assert(proof.tileDepths.some((v) => Math.abs(v - 0.65) < 0.001));
	await button('Remove Tile 1').click();
	await button('Remove Tile 1').waitFor({ state: 'hidden', timeout: 3000 });
	await refresh();
	assert.equal(tiles().length, 1);
	await switchOff(tiles()[0]);
	await check(tile, 'tileDisabled', ({ rgb }) => rgb[2] > rgb[1] * 1.3 && rgb[1] > rgb[0] * 1.3);
	await panel
		.getByRole('button', { name: /^Remove / })
		.first()
		.click();
	await panel
		.getByRole('button', { name: /^Remove / })
		.first()
		.waitFor({ state: 'hidden', timeout: 3000 });
	await refresh();
	assert.equal(tiles().length, 0);
	await check(tile, 'tileEmpty', ({ rgb }) => rgb[2] > rgb[1] * 1.3 && rgb[1] > rgb[0] * 1.3);
	const emptyProject = path.join(root, 'empty.mapgyver');
	assert((await post('project-save', { path: emptyProject })).ok);
	await post('project-new', {});
	await post('project-load', { path: emptyProject });
	await refresh();
	assert.equal(tiles().length, 0);
	await open(tile.media);
	await add.click({ timeout: 3000 });
	await button('Remove Tile 1').waitFor({ timeout: 3500 });
	await refresh();
	assert(tiles().length === 1 && tiles()[0].meta.enabled && tiles()[0].meta.can_be_disabled);
	proof.cases.push(
		'automatic and manual cue titles',
		'generation undo and redo',
		'disable and undo',
		'delete final object and repopulate',
		'empty project reopen',
		'add and edit primitives',
		'remove and restore motion',
		'focused inputs',
		'stale and invalid actions',
		'reopen',
		'independent tile preset'
	);
	const pathToExample = path.resolve(
		process.env.MAPGYVER_TEST_PREVIS_EXAMPLE ??
			'extensions/previs/examples/Carriage-100kmh-optics.mapgyver'
	);
	const example = JSON.parse(await readFile(pathToExample, 'utf8')).root.children.find(
		(n) => n.type === 'mapgyver.media.manager'
	).children[0].uuid;
	await post('project-load', { path: pathToExample });
	await refresh();
	await open(example, 'Open Sequence Editor');
	const lane = page.locator('[aria-label="Cue bar"]').filter({ visible: true }).last();
	// The previous project has two cues. Wait for the loaded timeline to replace it.
	await lane.locator('.marker').nth(2).waitFor({ timeout: 5000 });
	const titles = (await lane.locator('.marker').allTextContents()).map((s) => s.trim());
	console.log('carriage', titles);
	assert.deepEqual(titles, [
		'Inside facing the window wall',
		'Still inside the same empty carriage',
		'End door ahead'
	]);
	await lane.screenshot({ path: path.join(root, 'cues.png') });
	await open(example);
	const tree = panel.getByRole('tree', { name: 'Scene objects' });
	await tree.getByText('Left rack', { exact: true }).waitFor({ timeout: 5000 });
	const labels = () => tree.locator('.outliner-item-label').allTextContents();
	const names = await tree
		.locator('[data-scene-kind]:not([data-scene-kind="folder"]) .outliner-item-label')
		.allTextContents();
	const branches = await tree
		.locator('[data-scene-kind="folder"] .outliner-item-label')
		.allTextContents();
	console.log('folders', branches);
	for (const name of ['Props', 'Luggage', 'Set', 'Left', 'Environment', 'Passing scenery'])
		assert(branches.includes(name), name);
	console.log('labels', names.slice(0, 8));
	assert(names.length === 65 && names.every((t) => t && !/^Row(?: |$)/.test(t)));
	assert(names.includes('Left rack') && names.includes('Lamp 0'));
	await collapse('Set');
	assert(!(await labels()).includes('Left rack'));
	const search = panel.getByRole('searchbox', { name: 'Search scene' });
	await search.fill('left_rack');
	assert.deepEqual(await labels(), ['Set', 'Left', 'Left rack']);
	await search.fill('');
	assert(!(await labels()).includes('Left rack'));
	await collapse('Set');
	assert((await labels()).includes('Left rack'));
	for (const label of ['Structure', 'Left', 'Right', 'Windows', 'Doors', 'Fixtures'])
		if (branches.includes(label)) await collapse(label);
	proof.carriage = {
		titles,
		count: names.length,
		branches,
		search: ['Set', 'Left', 'Left rack'],
		sample: names.slice(0, 12)
	};
	proof.cases.push(
		'collapsed branch search and restore',
		'preset opens collapsed ancestors',
		'stable folder identities'
	);
	await panel.locator('aside.outliner').screenshot({ path: path.join(root, 'carriage.png') });
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
} catch (error) {
	await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
	console.error(error, errors, native.log().slice(-800));
	throw error;
} finally {
	await native.close();
}
