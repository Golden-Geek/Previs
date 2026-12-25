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
let stage = 'create a linked hinge through the installed Scene tools';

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

const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const value = (row, field) => child(node(row.uuid), field).data.param.value;
const close = (actual, expected) =>
	assert(
		actual.every((value, i) => Math.abs(value - expected[i]) < 1e-6),
		JSON.stringify({ actual, expected })
	);
const subtract = (a, b) => a.map((value, i) => value - b[i]);
const orientation = (a, b) => Math.abs(a.reduce((dot, value, i) => dot + value * b[i], 0));

try {
	await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Local motion'
	});
	await refresh();
	const media = () => node(reference.media);
	const timeline = () => child(media(), 'timeline');
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const entities = () => children(child(settings(), 'entities'));
	const layers = () =>
		children(timeline()).filter(({ node_type }) => node_type === 'golden.timeline.clips');
	const clips = () =>
		layers().flatMap((layer) =>
			children(layer).filter(({ node_type }) => node_type === 'golden.timeline.clip')
		);
	const tracks = (clip) => children(child(child(node(clip.uuid), 'extension_settings'), 'tracks'));
	const find = (label) => clips().find(({ meta }) => meta.label === label);
	const timing = (clip) => {
		const fields = child(node(clip.uuid), 'timing');
		return ['start_ms', 'length_ms'].map((key) => child(fields, key).data.param.value.Float);
	};
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await page
			.locator(`section[data-panel-id="media-manager"] [data-tree-node-id="${media().node_id}"]`)
			.first()
			.getByRole('button', { name: 'Open ' + label, exact: true })
			.click();
	};
	const review = async (label) => {
		await page.getByRole('button', { name: label, exact: true }).click();
		const dialog = page.getByRole('dialog', { name: label, exact: true });
		await dialog.waitFor();
		return dialog;
	};
	const apply = async (dialog) => {
		await dialog.getByRole('button', { name: 'Apply changes' }).click();
		await dialog.waitFor({ state: 'hidden' });
	};
	const discard = async (dialog) => {
		await dialog.getByRole('button', { name: 'Discard' }).click();
		await dialog.waitFor({ state: 'hidden' });
	};
	const editor = page.locator('[data-panel-id="scene-editor"]');
	const select = async (row, multiple = false) => {
		const item = editor.locator(`[role="treeitem"][data-tree-node-id="${node(row.uuid).node_id}"]`);
		await item
			.locator('.outliner-item-label')
			.click({ modifiers: multiple ? ['ControlOrMeta'] : [] });
		assert.equal(await item.getAttribute('aria-selected'), 'true');
	};
	const frame = editor.getByRole('slider', { name: 'Scene frame' });
	const sample = () => edit('spatialScene', { media: media().node_id });
	const fps = 24;
	const at = async (number) => {
		await frame.fill(String(number));
		return until(async () => {
			const pose = await sample();
			return Math.abs(Number(pose.at) - (number * 1e9) / fps) <= 1 ? pose : undefined;
		});
	};
	const poseOf = (pose, row) => pose.graph.find(({ id }) => id === row.uuid);
	await set(child(timeline(), 'fps'), { Int: fps });
	await set(child(timeline(), 'duration_ms'), { Float: 3500 });
	await open('Scene tools');
	await apply(await review('Add linked hinge'));
	const hinge = await until(() => entities().find(({ meta }) => meta.label === 'Hinge'));
	const panel = entities().find(({ meta }) => meta.label === 'Panel');
	assert(panel);
	await set(child(node(hinge.uuid), 'position'), { Vec3: [1, 2, 3] });
	await open('3D Editor');
	await open('Animate');
	proof.cases.push(stage);

	const actionError = page.getByText('The extension action did not return a valid result.', {
		exact: false
	});
	stage = 'reject multiple selected transforms and keep the timeline empty';
	await select(hinge);
	await select(panel, true);
	await page.getByRole('button', { name: 'Hold local pose', exact: true }).click();
	await actionError.waitFor();
	await refresh();
	assert.equal(clips().length, 0);
	proof.cases.push(stage);

	stage = 'preview, discard and apply a native clip holding the four local properties';
	await select(hinge);
	await at(0);
	let dialog = await review('Hold local pose');
	await dialog.getByText('[1,2,3]', { exact: true }).first().waitFor();
	await refresh();
	assert.equal(clips().length, 0);
	await discard(dialog);
	await apply(await review('Hold local pose'));
	const hold = await until(() => find('Hold local pose'));
	assert.deepEqual(timing(hold), [0, 1000]);
	assert.deepEqual(
		tracks(hold).map((track) => value(track, 'property').Str),
		['position', 'rotation', 'pivot', 'scale']
	);
	assert(tracks(hold).every((track) => value(track, 'target').Reference.uuid === hinge.uuid));
	proof.cases.push(stage);

	stage = 'translate from the previous endpoint and inherit the root motion in the panel';
	const start = await at(24);
	await apply(await review('Translate X'));
	const translation = await until(() => find('Translate X'));
	const [move] = tracks(translation);
	assert.deepEqual(timing(translation), [1000, 1000]);
	assert.deepEqual(value(move, 'from_vector').Vec3, [1, 2, 3]);
	assert.deepEqual(value(move, 'to_vector').Vec3, [2, 2, 3]);
	const middle = await at(36);
	const shift = subtract(poseOf(middle, hinge).pin, poseOf(start, hinge).pin);
	assert(shift[0] > 0 && shift[0] < 1);
	close(subtract(poseOf(middle, panel).pin, poseOf(start, panel).pin), shift);
	assert.equal(value(panel, 'parent').Reference.uuid, hinge.uuid);
	proof.cases.push(stage);

	stage = 'block overlapping overrides with an explanation';
	dialog = await review('Translate Y');
	await dialog
		.getByText('The selected position already has motion in this interval.', { exact: true })
		.waitFor();
	assert(await dialog.getByRole('button', { name: 'Apply changes' }).isDisabled());
	await discard(dialog);
	await refresh();
	assert.equal(clips().length, 2);
	proof.cases.push(stage);

	stage = 'rotate a different property concurrently and author a full signed spin';
	await at(24);
	await apply(await review('Rotate Y'));
	const turn = await until(() => find('Rotate Y'));
	const [rotation] = tracks(turn);
	assert.deepEqual(timing(turn), [1000, 1000]);
	assert.deepEqual(value(rotation, 'to_vector').Vec3, [0, 45, 0]);
	const spinStart = await at(48);
	await apply(await review('Spin Y'));
	const spin = await until(() => find('Spin Y'));
	const [rotationTrack] = tracks(spin);
	assert.deepEqual(timing(spin), [2000, 1000]);
	assert.deepEqual(value(rotationTrack, 'from_vector').Vec3, [0, 45, 0]);
	assert.deepEqual(value(rotationTrack, 'to_vector').Vec3, [0, 405, 0]);
	const midTurn = await at(60);
	const fullTurn = await at(72);
	assert(orientation(poseOf(spinStart, hinge).rotation, poseOf(midTurn, hinge).rotation) < 0.1);
	assert(orientation(poseOf(spinStart, hinge).rotation, poseOf(fullTurn, hinge).rotation) > 0.999);
	assert(orientation(poseOf(spinStart, panel).rotation, poseOf(midTurn, panel).rotation) < 0.1);
	const curveKeys = () =>
		children(child(node(rotationTrack.uuid), 'progress'))
			.filter(({ node_type }) => node_type === 'animation_curve_key')
			.map(({ uuid }) => uuid);
	const keys = curveKeys();
	assert.equal(keys.length, 2);
	proof.cases.push(stage);

	stage = 'undo and redo the spin with stable track and key identities';
	await intent({ kind: 'undo' });
	await until(() => !node(spin.uuid));
	assert(!node(rotationTrack.uuid));
	assert.equal(clips().length, 3);
	await intent({ kind: 'redo' });
	await until(() => node(rotationTrack.uuid));
	assert.deepEqual(curveKeys(), keys);
	proof.cases.push(stage);

	stage = 'shorten the final clip to the timeline and reject an empty interval';
	await at(78);
	await apply(await review('Translate Z'));
	const tail = await until(() => find('Translate Z'));
	const [tailTrack] = tracks(tail);
	assert.deepEqual(timing(tail), [3250, 250]);
	assert.deepEqual(value(tailTrack, 'from_vector').Vec3, [2, 2, 3]);
	assert.deepEqual(value(tailTrack, 'to_vector').Vec3, [2, 2, 4]);
	await at(84);
	await page.getByRole('button', { name: 'Hold local pose', exact: true }).click();
	await actionError.waitFor();
	await refresh();
	assert.equal(clips().length, 5);
	proof.cases.push(stage);

	stage = 'edit the native endpoint, play the scene and reopen with no child keys';
	await set(child(node(tailTrack.uuid), 'to_vector'), { Vec3: [2, 2, 6] });
	const last = await at(84);
	close(poseOf(last, hinge).pin, [2, 2, 6]);
	await at(48);
	await editor.getByRole('button', { name: 'Play scene' }).click();
	await until(async () => Number((await sample()).at) > 2e9);
	await editor.getByRole('button', { name: 'Pause scene' }).click();
	await at(60);
	const project = join(root, 'Local motion.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => node(panel.uuid) && node(tailTrack.uuid));
	assert.deepEqual(curveKeys(), keys);
	assert.equal(value(panel, 'parent').Reference.uuid, hinge.uuid);
	assert.deepEqual(value(tailTrack, 'to_vector').Vec3, [2, 2, 6]);
	assert.equal(clips().length, 5);
	const authoredTracks = clips().flatMap(tracks);
	assert.equal(authoredTracks.length, 8);
	assert(authoredTracks.every((track) => value(track, 'target').Reference.uuid === hinge.uuid));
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
