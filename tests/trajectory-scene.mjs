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
let stage = 'set up two different authored guide frames';
const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const value = (row, key) => child(node(row.uuid), key).data.param.value;
const close = (actual, expected, tolerance = 1e-6) => {
	assert.equal(actual.length, expected.length);
	assert(
		actual.every((n, i) => Math.abs(n - expected[i]) < tolerance),
		JSON.stringify({ actual, expected })
	);
};
const subtract = (a, b) => a.map((n, i) => n - b[i]);
const forward = ([x, y, z, w]) => [
	2 * (x * z + w * y),
	2 * (y * z - w * x),
	1 - 2 * (x * x + y * y)
];

async function until(test) {
	const deadline = Date.now() + 10000;
	do {
		await refresh();
		const result = await test();
		if (result) return result;
		await delay(80);
	} while (Date.now() < deadline);
	assert.fail('Timed out during ' + stage);
}

try {
	await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Trajectory scene'
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const entities = () => child(settings(), 'entities');
	const timeline = () => child(media(), 'timeline');
	const clips = () =>
		children(timeline())
			.filter(({ node_type }) => node_type === 'golden.timeline.clips')
			.flatMap((layer) =>
				children(layer).filter(({ node_type }) => node_type === 'golden.timeline.clip')
			);
	const tracks = (clip) => children(child(child(node(clip.uuid), 'extension_settings'), 'tracks'));
	const forTool = (label) => clips().filter(({ meta }) => meta.label.startsWith(label + ' '));
	const timing = (clip) => {
		const fields = child(node(clip.uuid), 'timing');
		return ['start_ms', 'length_ms'].map((key) => child(fields, key).data.param.value.Float);
	};
	const add = async (label, position, { rotation, scale, pivot, parent } = {}) => {
		await intent({
			kind: 'createUserItem',
			parent: entities().node_id,
			node_type: 'golden.extension.row',
			label,
			initial_params: []
		});
		const item = await until(() => children(entities()).find(({ meta }) => meta.label === label));
		const assign = (name, data) => set(child(node(item.uuid), name), data);
		await assign('position', { Vec3: position });
		if (rotation) await assign('rotation', { Vec3: rotation });
		if (scale !== undefined) await assign('scale', { Float: scale });
		if (pivot) await assign('pivot', { Vec3: pivot });
		if (parent) await assign('parent', { Reference: { uuid: parent.uuid } });
		return item;
	};
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await page
			.locator(`section[data-panel-id="media-manager"] [data-tree-node-id="${media().node_id}"]`)
			.first()
			.getByRole('button', { name: 'Open ' + label, exact: true })
			.click();
	};
	const editor = page.locator('[data-panel-id="scene-editor"]');
	const frame = editor.getByRole('slider', { name: 'Scene frame' });
	const sample = () => edit('spatialScene', { media: media().node_id });
	const fps = 24;
	const at = async (number) => {
		const matches = (pose) => Math.abs(Number(pose.at) - (number * 1e9) / fps) <= 1;
		const current = await sample();
		if (matches(current)) return current;
		await frame.fill(String(number));
		return until(async () => {
			const pose = await sample();
			return matches(pose) ? pose : undefined;
		});
	};
	const poseOf = (pose, row) => pose.graph.find(({ id }) => id === row.uuid);
	const select = async (...rows) => {
		for (const [index, row] of rows.entries()) {
			const item = editor.locator(
				`[role="treeitem"][data-tree-node-id="${node(row.uuid).node_id}"]`
			);
			await item
				.locator('.outliner-item-label')
				.click({ modifiers: index ? ['ControlOrMeta'] : [] });
			assert.equal(await item.getAttribute('aria-selected'), 'true');
		}
	};
	const tool = (label) => page.getByRole('button', { name: label, exact: true });
	const alert = page.locator('[aria-label="Proposal tools"]').getByRole('alert');
	const review = async (label) => {
		await tool(label).click();
		const dialog = page.getByRole('dialog', { name: label, exact: true });
		await dialog.or(alert).first().waitFor({ timeout: 45000 });
		if (await alert.isVisible()) assert.fail(await alert.innerText());
		return dialog;
	};
	const apply = async (dialog) => {
		await dialog.getByRole('button', { name: 'Apply changes' }).click();
		await dialog.waitFor({ state: 'hidden' });
	};
	await set(child(timeline(), 'fps'), { Int: fps });
	await set(child(timeline(), 'duration_ms'), { Float: 10000 });
	const carrier = await add('Carrier', [5, 0, 1], {
		pivot: [1, 0, 0],
		rotation: [0, 90, 0],
		scale: 2
	});
	const mover = await add('Mover', [1, 0, 0], { pivot: [0.2, 0, 0], parent: carrier });
	const panel = await add('Child', [0.5, 0, 0], { parent: mover });
	const first = await add('Inside guide', [1, 0, 2], { parent: carrier });
	const marker = await add('Other guide frame', [7, 2, -3], { rotation: [0, 0, 90], scale: 2 });
	const second = await add('Other guide', [0, -1, 0], { parent: marker });
	const origin = await add('Start guide', [1, 0, 0], { parent: carrier });
	const center = await add('Orbit center', [1, -0.5, 2], { parent: carrier });
	await open('3D Editor');
	await open('Animate');
	proof.cases.push(stage);

	stage = 'preview and apply a path between differently attached authored guides';
	await select(mover, first, second);
	const start = await at(0);
	const dialog = await review('Follow path');
	await dialog.getByText('Follow path 2', { exact: true }).waitFor();
	await refresh();
	assert.equal(clips().length, 0);
	await apply(dialog);
	const path = await until(() => {
		const result = forTool('Follow path');
		return result.length === 2 && result;
	});
	for (const clip of path) {
		const rows = tracks(clip);
		assert.equal(rows.length, 1);
		assert.equal(value(rows[0], 'target').Reference.uuid, mover.uuid);
		assert.equal(value(rows[0], 'property').Str, 'position');
	}
	close(timing(path[0]), [0, 23000 / fps]);
	close(timing(path[1]), [23000 / fps, 25000 / fps]);
	close(value(tracks(path[1])[0], 'to_vector').Vec3, [3, 1, 2]);
	const corner = await at(23);
	const end = await at(48);
	close(poseOf(corner, mover).pin, poseOf(corner, first).pin);
	close(poseOf(end, mover).pin, poseOf(end, second).pin);
	close(poseOf(start, mover).rotation, poseOf(end, mover).rotation);
	close(
		subtract(poseOf(end, panel).pin, poseOf(start, panel).pin),
		subtract(poseOf(end, mover).pin, poseOf(start, mover).pin)
	);
	proof.cases.push(stage);

	stage = 'face each outgoing three-dimensional tangent while retaining the mover pivot';
	await select(mover, first, origin);
	await apply(await review('Follow and face path'));
	const faced = await until(() => {
		const result = forTool('Follow and face path');
		return result.length === 2 && result;
	});
	assert(faced.every((clip) => tracks(clip).length === 2));
	const returning = await at(60);
	const returningLast = await at(84);
	close(forward(poseOf(returning, mover).rotation), [0, -1 / Math.sqrt(5), 2 / Math.sqrt(5)]);
	close(forward(poseOf(returningLast, mover).rotation), [-1, 0, 0]);
	const orbiterStart = await at(96);
	close(poseOf(orbiterStart, mover).pin, poseOf(orbiterStart, origin).pin);
	proof.cases.push(stage);

	stage = 'reject a moving descendant as a guide';
	await select(mover, panel);
	await tool('Follow path').click();
	await alert.waitFor();
	await refresh();
	assert.equal(clips().length, 4);
	proof.cases.push(stage);

	stage = 'bake an editable full orbit with bounded radial error';
	await select(mover, center);
	await apply(await review('Orbit Y'));
	const orbit = await until(() => {
		const result = forTool('Orbit Y');
		return result.length === 16 && result;
	});
	assert(orbit.every((clip) => tracks(clip).length === 1));
	const firstChord = await at(97);
	const a = poseOf(firstChord, mover).pin;
	const b = poseOf(firstChord, center).pin;
	assert(Math.abs(Math.hypot(a[0] - b[0], a[2] - b[2]) - 4) < 0.02 * 4);
	close([a[1] - b[1]], [1]);
	const quarter = await at(108);
	close(poseOf(quarter, mover).pin, [9, 0, 5]);
	close(forward(poseOf(quarter, mover).rotation), [-1, 0, 0]);
	const complete = await at(144);
	close(poseOf(complete, mover).pin, poseOf(orbiterStart, mover).pin);
	const [orbitTrack] = tracks(orbit[0]);
	const keys = () =>
		children(child(node(orbitTrack.uuid), 'progress'))
			.filter(({ node_type }) => node_type === 'animation_curve_key')
			.map(({ uuid }) => uuid);
	const originalKeys = keys();
	assert.equal(originalKeys.length, 2);
	proof.cases.push(stage);

	stage = 'restore the orbit in one undo and keep it in the live attachment frame';
	await intent({ kind: 'undo' });
	await until(() => orbit.every((clip) => !node(clip.uuid)));
	assert(!node(orbitTrack.uuid));
	await intent({ kind: 'redo' });
	await until(() => orbit.every((clip) => node(clip.uuid)));
	assert.deepEqual(keys(), originalKeys);
	await at(96);
	await select(carrier);
	await apply(await review('Translate X'));
	await until(() => forTool('Translate').length === 1);
	const moved = await at(108);
	const relative = (pose, relativeTo) =>
		subtract(poseOf(pose, mover).pin, poseOf(pose, relativeTo).pin);
	assert(Math.hypot(...subtract(poseOf(moved, carrier).pin, poseOf(quarter, carrier).pin)) > 0.1);
	close(relative(moved, center), relative(quarter, center));
	close(relative(moved, panel), relative(quarter, panel));
	proof.cases.push(stage);

	stage = 'reopen the baked paths and orbit with guide and child identities intact';
	const project = join(root, 'Trajectory scene.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => node(orbitTrack.uuid) && node(second.uuid) && node(panel.uuid));
	await open('3D Editor');
	const reopened = await at(108);
	close(relative(reopened, center), relative(moved, center));
	assert.deepEqual(keys(), originalKeys);
	assert.equal(value(panel, 'parent').Reference.uuid, mover.uuid);
	assert(
		clips()
			.flatMap(tracks)
			.every((track) => [mover.uuid, carrier.uuid].includes(value(track, 'target').Reference.uuid))
	);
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
