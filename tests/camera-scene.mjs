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
const { page, base } = native;
let stage = 'create a visible nested assembly';
const zero = '00000000-0000-0000-0000-000000000000';
const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const closePoint = (left, right) => left.every((value, i) => Math.abs(value - right[i]) < 0.00001);

async function until(test) {
	const deadline = Date.now() + 12000;
	do {
		await refresh();
		const result = await test();
		if (result) return result;
		await delay(100);
	} while (Date.now() < deadline);
	assert.fail('Timed out during ' + stage);
}

async function outline(data) {
	const picture = await createImageBitmap(
		new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])
	);
	const { width, height } = picture;
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	context.drawImage(picture, 0, 0);
	picture.close();
	const pixels = context.getImageData(0, 0, width, height).data;
	let left = width,
		right = -1,
		top = height,
		bottom = -1;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const index = 4 * (y * width + x);
			if (pixels[index + 1] <= Math.max(pixels[index], pixels[index + 2]) + 60) continue;
			left = Math.min(left, x);
			right = Math.max(right, x);
			top = Math.min(top, y);
			bottom = Math.max(bottom, y);
		}
	}
	return {
		width,
		height,
		left: left / width,
		right: right / width,
		centerX: (left + right) / (2 * width),
		centerY: (top + bottom) / (2 * height)
	};
}

try {
	const token = await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Frame a shot'
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const world = () => child(settings(), 'world');
	const camera = () => child(settings(), 'camera');
	const value = (name) => child(camera(), name).data.param.value;
	const write = (name, data) => set(child(camera(), name), data);
	const collection = (name) => children(child(settings(), name));
	const size = (width, height) =>
		edit('edit', {
			kind: 'ConfigureMediaResolution',
			media: reference.media,
			size: { kind: 'Fixed', extent: { width, height } }
		});
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await page
			.locator(`section[data-panel-id="media-manager"] [data-tree-node-id="${media().node_id}"]`)
			.first()
			.getByRole('button', { name: 'Open ' + label, exact: true })
			.click();
	};
	const review = async (label) => {
		const dialog = page.getByRole('dialog', { name: label, exact: true });
		const alert = page.locator('[aria-label="Proposal tools"]').getByRole('alert');
		await page.getByRole('button', { name: label, exact: true }).click();
		await dialog.or(alert).first().waitFor();
		if (await alert.isVisible()) assert.fail(await alert.innerText());
		return dialog;
	};
	const close = async (dialog, label) => {
		await dialog.getByRole('button', { name: label, exact: true }).click();
		await dialog.waitFor({ state: 'hidden' });
	};
	await open('Scene tools');
	await close(await review('Add box'), 'Apply changes');
	const box = await until(() => collection('entities')[0]);
	await intent({
		kind: 'createUserItem',
		parent: child(settings(), 'entities').node_id,
		node_type: 'golden.extension.row',
		label: 'Assembly root',
		initial_params: []
	});
	const rig = await until(() =>
		collection('entities').find((entry) => entry.meta.label === 'Assembly root')
	);
	await set(child(node(rig.uuid), 'position'), { Vec3: [2, 0, 0] });
	await set(child(node(box.uuid), 'parent'), { Reference: { uuid: rig.uuid } });
	await set(child(collection('surfaces')[0], 'dimensions'), { Vec3: [8, 1, 1] });
	await set(child(collection('materials')[0], 'color'), { Color: [0.02, 0.95, 0.03, 1] });
	await set(child(child(world(), 'lighting'), 'enabled'), { Bool: false });
	await write('eye', { Vec3: [2, 0, -12] });
	await write('target', { Vec3: [2, 0, 0] });
	await write('fov', { Float: 60 });
	await write('screen_offset', { Vec2: [0.18, -0.2] });
	await size(240, 480);
	const spatial = () => edit('spatialScene', { media: media().node_id });
	const initialPose = await spatial();
	assert(initialPose.graph.find(({ id }) => id === box.uuid).drawable);
	assert(initialPose.graph.find(({ id }) => id === rig.uuid).bounds);
	const openFrameTools = async () => {
		await open('3D Editor');
		await open('Frame');
		const item = page.locator(
			`[data-panel-id="scene-editor"] [role="treeitem"][data-tree-node-id="${node(rig.uuid).node_id}"]`
		);
		await item.locator('.outliner-item-label').click();
		assert.equal(await item.getAttribute('aria-selected'), 'true');
	};
	await openFrameTools();
	await refresh();
	const focusLabel = 'Focus on selection';
	const fixedLabel = 'Keep fixed composition';
	const initialEye = value('eye').Vec3;

	stage = 'block a fixed composition outside the portrait safe area';
	let dialog = await review(fixedLabel);
	await dialog
		.getByText('The current camera does not contain the requested composition.', { exact: true })
		.first()
		.waitFor();
	assert(await dialog.getByRole('button', { name: 'Apply changes' }).isDisabled());
	await close(dialog, 'Discard');
	proof.cases.push(stage);

	stage = 'fit descendants in portrait and apply as one camera edit';
	dialog = await review(focusLabel);
	await dialog.getByRole('button', { name: 'Apply changes' }).waitFor();
	await refresh();
	assert.deepEqual(value('eye').Vec3, initialEye);
	await close(dialog, 'Apply changes');
	const portrait = await until(() => value('focus_m').Float > 16 && value('focus_m').Float);
	assert.equal(value('fov').Float, 60);
	assert.equal(child(node(box.uuid), 'parent').data.param.value.Reference.uuid, rig.uuid);
	await intent({ kind: 'undo' });
	await until(() => closePoint(value('eye').Vec3, initialEye));
	await intent({ kind: 'redo' });
	await until(() => value('focus_m').Float === portrait);
	proof.cases.push({ stage, focus: portrait });

	stage = 'render and freeze the portrait framing at the authored screen offset';
	const color = children(child(media(), 'channels')).find(
		(entry) => entry.decl_id === 'view/color'
	);
	const framed = (mask) =>
		mask.left >= 0.08 &&
		mask.right <= 0.92 &&
		mask.right - mask.left > 0.5 &&
		Math.abs(mask.centerX - 0.59) < 0.03 &&
		Math.abs(mask.centerY - 0.6) < 0.03;
	const live = await until(async () => {
		const response = await fetch(base + '/api/ui/browser-preview', {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
			body: JSON.stringify({
				source: JSON.stringify({
					kind: 'Channel',
					reference: { media: reference.media, channel: color.uuid }
				}),
				quality: 'low',
				refresh: true
			}),
			signal: AbortSignal.timeout(6000)
		});
		assert(response.ok);
		if (response.status !== 200) return;
		const mask = await page.evaluate(
			outline,
			Buffer.from(await response.arrayBuffer()).toString('base64')
		);
		return framed(mask) ? mask : undefined;
	});
	const scene = await spatial();
	const frozen = await page.evaluate(
		(request) =>
			window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|freeze_frame', { request }),
		{ id: crypto.randomUUID(), media: reference.media, guard: scene.guard }
	);
	const mask = await page.evaluate(outline, frozen.image);
	assert.deepEqual([mask.width, mask.height], [240, 480]);
	assert(framed(mask), JSON.stringify(mask));
	proof.cases.push({ stage, live, frozen: mask });

	stage = 'refit the unchanged assembly at the landscape output aspect';
	await size(480, 240);
	await close(await review(focusLabel), 'Apply changes');
	const landscape = await until(() => value('focus_m').Float < 8 && value('focus_m').Float);
	proof.cases.push({ stage, focus: landscape });

	stage = 'fix the sampled eye position in world space and reopen the saved composition';
	const eye = value('eye').Vec3;
	await write('eye', { Vec3: [eye[0] - 2, eye[1], eye[2]] });
	await write('eye_parent', { Reference: { uuid: rig.uuid } });
	assert(closePoint((await spatial()).guides.eye, eye));
	await close(await review(fixedLabel), 'Apply changes');
	await until(() => value('eye_parent').Reference.uuid === zero);
	assert(closePoint(value('eye').Vec3, eye));
	const project = join(root, 'Fixed composition.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => media());
	assert(closePoint(value('eye').Vec3, eye));
	assert.equal(value('eye_parent').Reference.uuid, zero);
	const layers = children(child(media(), 'timeline')).filter(
		({ node_type }) => node_type === 'golden.timeline.clips'
	);
	assert(
		!layers.some((layer) =>
			children(layer).some(({ node_type }) => node_type === 'golden.timeline.clip')
		)
	);
	proof.cases.push(stage);

	stage = 'report a physically impossible shot with a usable correction';
	await set(child(world(), 'meters_per_unit'), { Float: 1000 });
	await openFrameTools();
	dialog = await review(focusLabel);
	await dialog
		.getByText(/Set Metres per scene unit to 10/)
		.first()
		.waitFor();
	assert(await dialog.getByRole('button', { name: 'Apply changes' }).isDisabled());
	await close(dialog, 'Discard');
	assert(closePoint(value('eye').Vec3, eye));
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
