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
const fps = 24;
const zero = '00000000-0000-0000-0000-000000000000';
let stage = 'prepare a moving assembly and a second subject';
const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const similar = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 0.0001);

async function until(test) {
	const deadline = Date.now() + 12000;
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
	let { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Moving camera'
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const world = () => child(settings(), 'world');
	const camera = () => child(settings(), 'camera');
	const timeline = () => child(media(), 'timeline');
	const collection = (name) => children(child(settings(), name));
	const layers = () =>
		children(timeline()).filter(({ node_type }) => node_type === 'golden.timeline.clips');
	const clips = (layer) =>
		children(node(layer.uuid)).filter(({ node_type }) => node_type === 'golden.timeline.clip');
	const tracks = (clip) => children(child(child(node(clip.uuid), 'extension_settings'), 'tracks'));
	const layersNamed = (label) => layers().filter(({ meta }) => meta.label === label);
	const cameraClips = () =>
		layers()
			.flatMap(clips)
			.filter((clip) =>
				tracks(clip).some((track) => child(track, 'role').data.param.value.Enum === 'camera')
			);
	const timing = (clip) => {
		const block = child(node(clip.uuid), 'timing');
		return [
			child(block, 'start_ms').data.param.value.Float,
			child(block, 'length_ms').data.param.value.Float
		].map((ms) => Math.round((ms * fps) / 1000));
	};
	const spatial = () => edit('spatialScene', { media: media().node_id });
	const editor = page.locator('[data-panel-id="scene-editor"]');
	const playhead = editor.getByRole('slider', { name: 'Scene frame' });
	const at = async (frame) => {
		const matches = (pose) => Math.abs(Number(pose.at) - (frame * 1e9) / fps) <= 1;
		const current = await spatial();
		if (matches(current)) return current;
		await playhead.fill(String(frame));
		return until(async () => {
			const pose = await spatial();
			return matches(pose) ? pose : undefined;
		});
	};
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await page
			.locator(`section[data-panel-id="media-manager"] [data-tree-node-id="${media().node_id}"]`)
			.first()
			.getByRole('button', { name: 'Open ' + label, exact: true })
			.click();
	};
	const select = async (part) => {
		const row = editor.locator(`[role="treeitem"][data-tree-node-id="${node(part.uuid).node_id}"]`);
		await row.locator('.outliner-item-label').click();
		assert.equal(await row.getAttribute('aria-selected'), 'true');
	};
	const review = async (label) => {
		const dialog = page.getByRole('dialog', { name: label, exact: true });
		const error = page.locator('[aria-label="Proposal tools"]').getByRole('alert');
		await page.getByRole('button', { name: label, exact: true }).click();
		await dialog.or(error).first().waitFor({ timeout: 45000 });
		if (await error.isVisible()) assert.fail(await error.innerText());
		return dialog;
	};
	const close = async (dialog, label) => {
		await dialog.getByRole('button', { name: label, exact: true }).click();
		await dialog.waitFor({ state: 'hidden' });
	};
	const apply = async (label) => close(await review(label), 'Apply changes');

	await set(child(timeline(), 'fps'), { Int: fps });
	await set(child(timeline(), 'duration_ms'), { Float: 6000 });
	await set(child(camera(), 'eye'), { Vec3: [0, 0, -12] });
	await set(child(camera(), 'target'), { Vec3: [0, 0, 0] });
	await set(child(camera(), 'fov'), { Float: 60 });
	await set(child(camera(), 'screen_offset'), { Vec2: [0.18, -0.2] });
	await set(child(child(world(), 'lighting'), 'enabled'), { Bool: false });
	await edit('edit', {
		kind: 'ConfigureMediaResolution',
		media: reference.media,
		size: { kind: 'Fixed', extent: { width: 240, height: 480 } }
	});
	await open('Scene tools');
	await apply('Add box');
	const body = await until(() => collection('entities')[0]);
	await apply('Add box');
	const second = await until(() => collection('entities').find(({ uuid }) => uuid !== body.uuid));
	await intent({
		kind: 'createUserItem',
		parent: child(settings(), 'entities').node_id,
		node_type: 'golden.extension.row',
		label: 'Subject rig',
		initial_params: []
	});
	const rig = await until(() =>
		collection('entities').find(({ meta }) => meta.label === 'Subject rig')
	);
	await set(child(node(body.uuid), 'parent'), { Reference: { uuid: rig.uuid } });
	await set(child(node(second.uuid), 'position'), { Vec3: [11, 1, 1] });
	const surface = await until(() =>
		collection('surfaces').find(
			(entry) => child(entry, 'entity').data.param.value.Reference.uuid === body.uuid
		)
	);
	await set(child(surface, 'dimensions'), { Vec3: [2, 1, 1] });
	await set(child(node(child(surface, 'material').data.param.value.Reference.uuid), 'color'), {
		Color: [0.02, 0.95, 0.03, 1]
	});
	await open('3D Editor');
	await open('Animate');
	await select(rig);
	await apply('Translate X');
	const local = clips(await until(() => layersNamed('Local motion')[0]))[0];
	const localTrack = tracks(local)[0];
	await set(child(localTrack, 'to_vector'), { Vec3: [4, 0, 0] });

	stage = 'review and bake camera follow on native camera lanes';
	await open('Frame');
	await select(rig);
	let dialog = await review('Follow with camera');
	await dialog.getByText('Follow with camera 1', { exact: true }).waitFor();
	assert.equal(cameraClips().length, 0);
	await close(dialog, 'Discard');
	await select(rig);
	await apply('Follow with camera');
	const follow = clips(await until(() => layersNamed('Follow with camera')[0]));
	assert.equal(follow.length, 12);
	for (const clip of follow) {
		assert.deepEqual(
			tracks(clip).map((track) => child(track, 'property').data.param.value.Str),
			['eye', 'target', 'fov_y_deg', 'focus']
		);
		assert(
			tracks(clip).every((track) => child(track, 'target').data.param.value.Reference.uuid === zero)
		);
	}
	assert.equal(tracks(local).length, 1);
	assert.equal(child(localTrack, 'target').data.param.value.Reference.uuid, rig.uuid);
	assert.equal(child(node(body.uuid), 'parent').data.param.value.Reference.uuid, rig.uuid);
	const first = (await at(0)).guides;
	const middlePose = await at(12);
	const final = (await at(24)).guides;
	assert(Math.abs(middlePose.guides.eye[0] - first.eye[0] - 2) < 0.0001);
	assert(Math.abs(final.eye[0] - first.eye[0] - 4) < 0.0001);
	assert(Math.abs(first.focus - final.focus) < 0.0001);
	assert.equal(final.fov, 60);
	proof.cases.push({ stage, clips: follow.length, eye: final.eye, focus: final.focus });

	stage = 'freeze the followed subject and reject an overlapping camera clip';
	const sampled = await at(12);
	const frozen = await page.evaluate(
		(request) =>
			window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|freeze_frame', { request }),
		{ id: crypto.randomUUID(), media: reference.media, guard: sampled.guard }
	);
	const pixel = await page.evaluate(async (data) => {
		const image = await createImageBitmap(
			new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])
		);
		const canvas = document.createElement('canvas');
		canvas.width = image.width;
		canvas.height = image.height;
		const context = canvas.getContext('2d');
		context.drawImage(image, 0, 0);
		image.close();
		return [
			...context.getImageData(
				Math.floor(canvas.width * 0.59),
				Math.floor(canvas.height * 0.6),
				1,
				1
			).data
		].slice(0, 3);
	}, frozen.image);
	assert(pixel[1] > 170 && pixel[1] > Math.max(pixel[0], pixel[2]) + 90, JSON.stringify(pixel));
	assert(similar(frozen.guides.eye, sampled.guides.eye));
	dialog = await review('Cut to selection');
	await dialog
		.getByText('An enabled camera clip overlaps this shot.', { exact: true })
		.first()
		.waitFor();
	assert(await dialog.getByRole('button', { name: 'Apply changes' }).isDisabled());
	await close(dialog, 'Discard');
	assert.equal(cameraClips().length, follow.length);
	proof.cases.push({ stage, pixel });

	stage = 'orbit around the evaluated assembly with editable chords';
	await at(48);
	await apply('Orbit camera');
	const orbit = clips(await until(() => layersNamed('Orbit camera')[0]));
	assert.equal(orbit.length, 16);
	const turn = [];
	for (const frame of [48, 60, 72, 84, 96]) {
		const { guides } = await at(frame);
		turn.push([guides.eye[0] - guides.target[0], guides.eye[2] - guides.target[2]]);
	}
	const radius = -turn[0][1];
	assert(radius > 1);
	assert(
		similar(turn[1], [-radius, 0]) &&
			similar(turn[2], [0, radius]) &&
			similar(turn[3], [radius, 0]) &&
			similar(turn[4], turn[0]),
		JSON.stringify(turn)
	);
	proof.cases.push({ stage, clips: orbit.length, turn });

	stage = 'apply a hard cut at one frame and hold its new composition';
	const prior = (await at(107)).guides;
	await at(108);
	await select(second);
	await apply('Cut to selection');
	const [cut] = clips(await until(() => layersNamed('Cut to selection')[0]));
	assert.deepEqual(timing(cut), [108, 1]);
	assert(similar((await at(107)).guides.eye, prior.eye));
	const cutPose = (await at(108)).guides;
	assert(Math.abs(cutPose.eye[0] - prior.eye[0]) > 5);
	assert(similar((await at(109)).guides.eye, cutPose.eye));
	await intent({ kind: 'undo' });
	await until(() => !node(cut.uuid));
	assert(similar((await at(108)).guides.eye, prior.eye));
	await intent({ kind: 'redo' });
	await until(() => node(cut.uuid));
	assert(similar((await at(108)).guides.eye, cutPose.eye));
	proof.cases.push({ stage, frame: 108, eye: cutPose.eye });

	stage = 'trim a follow at the sequence end and reopen the same camera keys';
	await at(136);
	const existingLayers = new Set(layers().map(({ uuid }) => uuid));
	await apply('Follow with camera');
	const terminal = clips(await until(() => layers().find(({ uuid }) => !existingLayers.has(uuid))));
	assert.equal(timing(terminal[0])[0], 136);
	const [start, length] = timing(terminal.at(-1));
	assert.equal(start + length, 144);
	const project = join(root, 'Camera motion.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => node(cut.uuid) && node(terminal[0].uuid));
	await open('3D Editor');
	assert(similar((await at(114)).guides.eye, cutPose.eye));
	assert.equal(tracks(local).length, 1);
	proof.cases.push({ stage, endFrame: start + length });

	stage = 'review the audited carrier at the requested 10° vertical field of view';
	await post('project-new', {});
	await until(() => !media());
	({ reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Carrier framing audit'
	}));
	await until(media);
	await set(child(timeline(), 'fps'), { Int: fps });
	await set(child(timeline(), 'duration_ms'), { Float: 2000 });
	await set(child(camera(), 'eye'), { Vec3: [0, 40, -900] });
	await set(child(camera(), 'target'), { Vec3: [0, 40, 0] });
	await set(child(camera(), 'fov'), { Float: 10 });
	await set(child(camera(), 'safe_margin'), { Float: 0.1 });
	await set(child(camera(), 'screen_offset'), { Vec2: [0, 0] });
	await set(child(world(), 'meters_per_unit'), { Float: 1 });
	const resolution = (width, height) =>
		edit('edit', {
			kind: 'ConfigureMediaResolution',
			media: reference.media,
			size: { kind: 'Fixed', extent: { width, height } }
		});
	await resolution(384, 480);
	await open('Scene tools');
	await apply('Add box');
	const carrier = await until(() => collection('entities')[0]);
	const carrierSurface = await until(() => collection('surfaces')[0]);
	await set(child(node(carrier.uuid), 'position'), { Vec3: [0, 40, 0] });
	await set(child(node(carrierSurface.uuid), 'dimensions'), { Vec3: [150, 50, 60] });
	await open('3D Editor');
	await open('Frame');
	await select(carrier);
	dialog = await review('Follow with camera');
	const conflict = dialog.getByText(/The far clip allows less than 970\.00 m/).first();
	await conflict.waitFor();
	assert(await dialog.getByRole('button', { name: 'Apply changes' }).isDisabled());
	const message = await conflict.innerText();
	await close(dialog, 'Discard');
	assert.equal(cameraClips().length, 0);
	await resolution(480, 270);
	await select(carrier);
	await apply('Follow with camera');
	assert.equal(
		(await until(() => layersNamed('Follow with camera')[0])).meta.label,
		'Follow with camera'
	);
	const { guides: carrierPose } = await at(12);
	assert.equal(carrierPose.fov, 10);
	assert(carrierPose.focus >= 30 && carrierPose.focus + 30 < 1000);
	assert(similar(carrierPose.target, [0, 40, 0]));
	proof.cases.push({ stage, message, eye: carrierPose.eye, focus: carrierPose.focus });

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
