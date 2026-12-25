import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';

assert(process.argv[3], 'Supply the packed Previs Scene archive');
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
	{ name: 'previs-scene', packageId: 'studio.previs', archive: resolve(process.argv[3]) }
]);
const { page } = native;
let stage = 'create a manual assembly';

async function until(test) {
	const deadline = Date.now() + 10000;
	do {
		await refresh();
		if (await test()) return;
		await delay(80);
	} while (Date.now() < deadline);
	assert.fail('Timed out during ' + stage);
}

const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const value = (row, key) => child(node(row.uuid), key).data.param.value;
const position = (row) => value(row, 'position').Vec3;
async function add(parent, nodeType, label) {
	await intent({
		kind: 'createUserItem',
		parent: parent.node_id,
		node_type: nodeType,
		label,
		initial_params: []
	});
	await refresh();
	return children(node(parent.uuid)).find((item) => !parent.children?.includes(item.node_id));
}

try {
	await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Arrange scene'
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = child(child(media(), 'parameters'), 'extension_settings');
	const entities = child(settings, 'entities');
	const make = async (label, coordinates, parent) => {
		const row = await add(node(entities.uuid), 'golden.extension.row', label);
		await set(child(row, 'position'), { Vec3: coordinates });
		if (parent) await set(child(row, 'parent'), { Reference: { uuid: parent.uuid } });
		return row;
	};
	const carrier = await make('Carrier', [0, 0, 0]);
	await set(child(carrier, 'rotation'), { Vec3: [0, 0, 90] });
	await set(child(carrier, 'scale'), { Float: 2 });
	const left = await make('Left', [0, 0, 1], carrier);
	const middle = await make('Middle', [3, 7, 2], carrier);
	const right = await make('Right', [10, -1, 3], carrier);
	const leaf = await make('Leaf', [1, 0, 0], middle);
	const timeline = child(media(), 'timeline');
	const layer = await add(timeline, 'golden.timeline.clips', 'Motion');
	const clip = await add(layer, 'golden.timeline.clip', 'Traverse');
	const tracks = () => child(child(node(clip.uuid), 'extension_settings'), 'tracks');
	const track = await add(tracks(), 'golden.extension.row', 'Root translation');
	await set(child(track, 'target'), { Reference: { uuid: carrier.uuid } });
	await set(child(track, 'property'), { Str: 'position' });
	await set(child(track, 'channel'), { Enum: 'vector' });
	await set(child(track, 'unit'), { Enum: 'm' });
	await set(child(track, 'interpolation'), { Enum: 'linear' });
	await set(child(track, 'to_vector'), { Vec3: [10, 0, 0] });
	await refresh();
	const curve = child(node(track.uuid), 'progress');
	const curveKeys = () =>
		children(node(curve.uuid))
			.filter(({ node_type }) => node_type === 'animation_curve_key')
			.map(({ uuid }) => uuid);
	const originalKeys = curveKeys();
	assert.equal(originalKeys.length, 2);
	const verifyMotion = () => {
		assert.deepEqual(
			children(tracks()).map(({ uuid }) => uuid),
			[track.uuid]
		);
		assert.equal(value(track, 'target').Reference.uuid, carrier.uuid);
		assert.deepEqual(curveKeys(), originalKeys);
		assert.deepEqual(position(leaf), [1, 0, 0]);
		for (const sibling of [left, middle, right]) {
			assert.equal(value(sibling, 'parent').Reference.uuid, carrier.uuid);
		}
	};
	const manager = page.locator('section[data-panel-id="media-manager"]');
	const selector = (id) => '[data-tree-node-id="' + id + '"]';
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await manager
			.locator(selector(media().node_id))
			.first()
			.getByRole('button', { name: label, exact: true })
			.click();
	};
	await open('Open 3D Editor');
	await open('Open Scene tools');
	const editor = page.locator('[data-panel-id="scene-editor"]');
	const outliner = (row) => editor.locator('[role="treeitem"]' + selector(node(row.uuid).node_id));
	const select = async (...rows) => {
		for (const [index, row] of rows.entries()) {
			await outliner(row)
				.locator('.outliner-item-label')
				.click({
					modifiers: index ? ['ControlOrMeta'] : []
				});
			assert.equal(await outliner(row).getAttribute('aria-selected'), 'true');
		}
	};
	const tool = (label) => page.getByRole('button', { name: label, exact: true });
	const review = async (label) => {
		await tool(label).click();
		const dialog = page.getByRole('dialog', { name: label });
		await dialog.getByRole('button', { name: 'Apply changes' }).waitFor();
		return dialog;
	};
	const apply = async (dialog) => {
		await dialog.getByRole('button', { name: 'Apply changes' }).click();
		await dialog.waitFor({ state: 'hidden' });
	};
	const positions = () => [left, middle, right].map(position);
	const initial = [
		[0, 0, 1],
		[3, 7, 2],
		[10, -1, 3]
	];

	stage = 'review, discard and apply local alignment';
	await select(left, middle, right);
	let dialog = await review('Align Y');
	await refresh();
	assert.deepEqual(positions(), initial);
	await dialog.getByRole('button', { name: 'Discard' }).click();
	await dialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.deepEqual(positions(), initial);
	await apply(await review('Align Y'));
	const aligned = [
		[0, 0, 1],
		[3, 0, 2],
		[10, 0, 3]
	];
	await until(() => position(middle)[1] === 0);
	assert.deepEqual(positions(), aligned);
	await intent({ kind: 'undo' });
	await until(() => position(middle)[1] === 7);
	assert.deepEqual(positions(), initial);
	await intent({ kind: 'redo' });
	await until(() => position(middle)[1] === 0);
	assert.deepEqual(positions(), aligned);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'distribute between extrema in reverse selection order';
	await select(right, middle, left);
	await apply(await review('Distribute X'));
	await until(() => position(middle)[0] === 5);
	assert.deepEqual(positions(), [
		[0, 0, 1],
		[5, 0, 2],
		[10, 0, 3]
	]);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'mirror local pivot positions about a selected sibling';
	await select(middle, right, left);
	await apply(await review('Mirror positions on Z'));
	const arranged = [
		[0, 0, 3],
		[5, 0, 2],
		[10, 0, 1]
	];
	await until(() => position(right)[2] === 1);
	assert.deepEqual(positions(), arranged);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'reject a selection across attachment parents';
	await select(left, leaf);
	await tool('Align X').click();
	await page
		.getByText('The extension action did not return a valid result.', { exact: false })
		.waitFor();
	await refresh();
	assert.deepEqual(positions(), arranged);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'save and reopen arranged siblings with the original root motion';
	const project = join(root, 'Arrangement.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => node(leaf.uuid) && node(track.uuid));
	assert.deepEqual(positions(), arranged);
	verifyMotion();
	await open('Open 3D Editor');
	const frame = editor.getByLabel('Scene frame');
	await frame.press('Home');
	const sample = () => edit('spatialScene', { media: media().node_id });
	const start = await sample();
	assert.equal(start.motion.links.length, 1);
	await frame.press('ArrowRight');
	let step;
	await until(async () => {
		step = await sample();
		return Number(step.at) > Number(start.at);
	});
	const origin = (scene, row) => scene.graph.find(({ id }) => id === row.uuid).origin;
	const shift = origin(step, carrier).map((value, axis) => value - origin(start, carrier)[axis]);
	assert(shift[0] > 0);
	for (const row of [left, middle, leaf, right]) {
		const before = origin(start, row);
		for (const [axis, coordinate] of origin(step, row).entries()) {
			assert(Math.abs(coordinate - before[axis] - shift[axis]) < 1e-8);
		}
	}
	verifyMotion();
	proof.cases.push(stage);

	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
	await page.screenshot({ path: join(root, 'failed.png') }).catch(() => {});
	await writeFile(
		join(root, 'failure.log'),
		stage + '\n' + errors.join('\n') + '\n' + native.log()
	);
	throw Error(stage, { cause: error });
} finally {
	await native.close();
}
