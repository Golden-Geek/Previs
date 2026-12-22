import { collectionRows } from './rows.mjs';
// Native menu, output, edit history and persistence. No AI credentials or downloads.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { animatedScene } from './animated-scene.mjs';
import { groupedPatch } from './rows.mjs';
const {
	native,
	root,
	proof,
	errors,
	post,
	enabled,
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
	ballScene,
	check
} = await animatedScene();
const panel = page.locator('[data-panel-id="scene-editor"]');
const button = (name) => panel.getByRole('button', { name, exact: true });
const add = panel.locator('[title="Add scene object"] button').first();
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

	await button('Remove ' + label + ' 1').waitFor({ timeout: 4000 });
	await refresh();
}
try {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').waitFor();
	const { media, settings, ref, input, proposal } = await ballScene();
	const rows = () => collectionRows(children, child(node(settings.uuid), 'objects'));
	const find = (id) => rows().find((n) => child(n, 'key').data.param.value.Str === id);
	const field = (id, name) => child(find(id), name);
	const edit = (id, name, value) => set(field(id, name), value);
	const sun = child(child(settings, 'world'), 'intensity');
	await set(sun, { Float: 0 });
	await set(child(child(settings, 'camera'), 'eye'), { Vec3: [0, 1, -7] });
	await set(child(child(settings, 'camera'), 'target'), { Vec3: [0, 1, 0] });
	const gray = [0.45, 0.45, 0.45];
	await edit('subject', 'color', { Color: [...gray, 1] });
	const depth = child(child(node(media), 'channels'), 'view/depth');
	await enabled(depth, true);
	const depthRef = { media, channel: depth.uuid };
	await open(media);
	const { rgb: dark } = await check(ref, 'off', () => true);
	const dim = ({ rgb }) => rgb.every((v, i) => Math.abs(v - dark[i]) < 10);
	const bright =
		(i) =>
		({ rgb }) =>
			rgb[i] > dark[i] + 45 && rgb.every((v, j) => j === i || v < dark[j] + 15);
	await check(depthRef, 'depthBefore', ({ rgb }) => Math.max(...rgb) - Math.min(...rgb) < 4);
	async function lamp(shape, color) {
		await choose(shape + ' light');
		const id = shape.toLowerCase() + '1';
		await edit(id, 'position', { Vec3: [0, 1, -4] });
		await edit(id, 'rotation', { Vec3: [0, 0, 0] });
		await edit(id, 'color', { Color: [...color, 1] });
		return id;
	}
	const omni = await lamp('Omni', [1, 0, 0]);
	await check(ref, 'omni', bright(0));
	await edit(omni, 'reach', { Float: 1 });
	await check(ref, 'range', dim);
	await undo();
	await check(ref, 'undo', bright(0));
	await enabled(find(omni), false);
	await check(ref, 'disabled', dim);
	const spot = await lamp('Spot', [0, 1, 0]);
	await edit(spot, 'cone', { Float: 34 });
	await edit(spot, 'softness', { Float: 0.2 });
	await check(ref, 'spot', bright(1));
	await edit(spot, 'rotation', { Vec3: [-90, 0, 0] });
	await check(ref, 'turned', dim);
	await enabled(find(spot), false);
	const sun2 = await lamp('Directional', [0, 0, 1]);
	const before = await check(ref, 'directional', bright(2));
	await edit(sun2, 'position', { Vec3: [25, 9, 10] });
	const after = await check(ref, 'translated', bright(2));
	assert.deepEqual(before.rgb, after.rgb);
	await edit(sun2, 'power', { Float: 0 });
	await check(ref, 'zero', dim);
	await edit(sun2, 'power', { Float: 0.6 });
	await enabled(find(omni), true);
	await enabled(find(spot), true);
	await edit(spot, 'rotation', { Vec3: [0, 0, 0] });
	await edit(spot, 'position', { Vec3: [0.52, 1, -4] });
	await edit(omni, 'position', { Vec3: [-2, 2, -2] });
	await check(ref, 'combined', ({ rgb }) => rgb.every((v, i) => v > dark[i] + 20));
	await check(depthRef, 'depthAfter', () => true);
	const jpg = (name) => readFile(path.join(root, name + '.jpg'));
	assert((await jpg('depthBefore')).equals(await jpg('depthAfter')));
	await panel.locator('aside.outliner').screenshot({ path: path.join(root, 'lights.png') });
	const { focusRows, guard } = await operation('mediaGenerationInputs', { media, focus: true });
	proof.lights = focusRows
		.filter((n) => n.name !== 'subject')
		.map((n) => ({ name: n.name, shape: n.context.shape.Int, power: n.values.power.Float }));
	assert.deepEqual(
		proof.lights.map((n) => n.shape),
		[12, 13, 14]
	);
	proposal.objects[0].position = [0, 1, 0];
	for (const camera of proposal.cameras) camera.eye = [0, 1, -7];
	proposal.objects[0].color = gray;
	proposal.objects.push({
		id: 'keyLight',
		shape: 'spot',
		color: [1, 0, 0],
		position: [0, 1, -4],
		rotation: [0, 0, 0],
		size: [0.35, 0.35, 0.35]
	});
	proposal.actions = [
		{ target: 'keyLight', channel: 'power', from: [0, 0, 0], to: [18, 0, 0], start: 6, end: 18 }
	];
	await operation('applyExtensionPatch', {
		media,
		guard,
		...groupedPatch(proposal, input, input.fps)
	});
	await refresh();
	assert.equal(field('keyLight', 'power').data.param.value.Float, 0);
	await seek(ref, 360);
	await check(ref, 'start', dim);
	async function midpoint(label) {
		await seek(ref, 720);
		const { motion } = await operation('spatialScene', { media: node(media).node_id });
		const power = motion.pose[field('keyLight', 'power').node_id].Float;
		assert.equal(power, 9);
		await check(ref, label, bright(0));
		return power;
	}
	proof.power = await midpoint('midpoint');
	const project = path.join(root, 'lighting.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await post('project-load', { path: project });
	await refresh();
	proof.reopened = await midpoint('reopened');
	proof.cases.push(
		'menu presets',
		'range and undo',
		'disable',
		'rotate spot',
		'translate directional',
		'zero power',
		'combined lighting',
		'identical depth JPEG',
		'focus context',
		'animated power',
		'reopen'
	);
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
