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
const { base, page } = native;
let stage = 'create an environment-only scene';
const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });

async function until(test, timeout = 10000) {
	const deadline = Date.now() + timeout;
	do {
		await refresh();
		const result = await test();
		if (result) return result;
		await delay(80);
	} while (Date.now() < deadline);
	assert.fail('Timed out during ' + stage);
}

async function readPixels(data) {
	const image = await createImageBitmap(
		new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
	);
	const { width, height } = image;
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	context.drawImage(image, 0, 0);
	image.close();
	const pixels = context.getImageData(0, 0, width, height).data;
	const pixel = (x, y) => {
		const offset = 4 * (Math.floor(x * width) + Math.floor(y * height) * width);
		return [...pixels.subarray(offset, offset + 3)];
	};
	const top = pixel(0.5, 0.2);
	let dark = 0,
		neutral = 0,
		grid = 0,
		horizon = 0,
		shadow = 0;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const index = (y * width + x) * 4;
			const r = pixels[index],
				g = pixels[index + 1],
				b = pixels[index + 2];
			const brightness = (r + g + b) / 3;
			const gray = Math.max(r, g, b) - Math.min(r, g, b) < 14;
			if (brightness < 10) dark++;
			if (gray && brightness > 145) {
				neutral++;
				if (Math.abs(y - height * 0.5) <= 3) horizon++;
			}
			if (y > height * 0.6 && r > top[0] + 20 && g > top[1] + 13) grid++;
			if (gray && brightness > 80 && brightness < 130) shadow++;
		}
	}
	const area = width * height;
	return {
		width,
		height,
		dark: dark / area,
		neutral,
		grid,
		horizon,
		shadow,
		top,
		center: pixel(0.5, 0.5),
		bottom: pixel(0.5, 0.8)
	};
}

try {
	const token = await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'World scene'
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const world = () => child(settings(), 'world');
	const entities = () => children(child(settings(), 'entities'));
	const value = (owner, key) => child(owner, key).data.param.value;
	const channels = children(child(media(), 'channels'));
	const referenceFor = (id) => ({
		media: reference.media,
		channel: channels.find(({ decl_id }) => decl_id === 'view/' + id).uuid
	});
	const color = referenceFor('color');
	const depth = referenceFor('depth');
	const read = async (reference) => {
		const response = await fetch(base + '/api/ui/browser-preview', {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
			body: JSON.stringify({
				source: JSON.stringify({ kind: 'Channel', reference }),
				quality: 'low',
				refresh: true
			}),
			signal: AbortSignal.timeout(6000)
		});
		assert(response.ok, 'Preview request failed ' + response.status);
		if (response.status !== 200) return;
		return Buffer.from(await response.arrayBuffer());
	};
	const image = async (matches, reference = color) => {
		let metrics;
		let bytes;
		try {
			await until(async () => {
				bytes = await read(reference);
				if (!bytes) return;
				metrics = await page.evaluate(readPixels, bytes.toString('base64'));
				return matches(metrics);
			}, 12000);
		} catch (error) {
			if (bytes) await writeFile(join(root, 'last-frame.jpg'), bytes);
			throw Error('Unexpected image ' + JSON.stringify(metrics), { cause: error });
		}
		await writeFile(join(root, stage + '.jpg'), bytes);
		proof.cases.push({ stage, metrics });
		return metrics;
	};
	const control = (...path) => path.reduce(child, world());
	const flag = (path, enabled) => set(control(...path), { Bool: enabled });
	const paint = (path, rgb) => set(control(...path), { Color: [...rgb, 1] });
	const scalar = (path, number) => set(control(...path), { Float: number });
	const camera = () => child(settings(), 'camera');
	const look = async (eye, target) => {
		await set(child(camera(), 'eye'), { Vec3: eye });
		await set(child(camera(), 'target'), { Vec3: target });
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
	await look([0, 3, -6], [0, 3, 0]);
	await image(({ width, height, top }) => width > height && top[2] > top[0] + 25);
	assert.equal(entities().length, 0);

	stage = 'preview and clear the environment without adding rows';
	await open('World');
	let dialog = await review('Clear environment');
	await refresh();
	assert.equal(value(child(world(), 'background'), 'enabled').Bool, true);
	await apply(dialog);
	await image(({ dark }) => dark > 0.99);
	assert.equal(entities().length, 0);
	assert.equal(value(child(world(), 'background'), 'kind').Enum, 'clear');

	stage = 'render a ground plane and background with no drawables';
	await apply(await review('Studio environment'));
	await paint(['background', 'top'], [0.02, 0.04, 0.28]);
	await paint(['background', 'bottom'], [0.02, 0.04, 0.28]);
	await paint(['ground', 'color'], [0.04, 0.54, 0.04]);
	await image(({ top, bottom }) => top[2] > top[1] + 50 && bottom[1] > bottom[0] + 80);
	assert.equal(entities().length, 0);

	stage = 'move the ground height while the empty scene retains its background';
	await scalar(['ground', 'height'], 4);
	await image(({ top, bottom }) => top[1] > top[0] + 80 && bottom[2] > bottom[1] + 50);
	await scalar(['ground', 'height'], 0);

	stage = 'draw the grid with an independently disabled ground';
	await flag(['ground', 'enabled'], false);
	await scalar(['grid', 'spacing'], 1);
	await flag(['grid', 'enabled'], true);
	await image(
		({ top, bottom, grid }) => top[2] > top[1] + 50 && bottom[2] > bottom[1] + 50 && grid > 500
	);
	assert.equal(value(child(world(), 'ground'), 'enabled').Bool, false);

	stage = 'show the horizon through a clear background';
	await flag(['grid', 'enabled'], false);
	await flag(['background', 'enabled'], false);
	await flag(['horizon'], true);
	await image(({ dark, horizon }) => dark > 0.96 && horizon > 40);

	stage = 'edit the drawable and light it from the authored world controls';
	await apply(await review('Studio environment'));
	await open('Scene tools');
	await apply(await review('Add box'));
	const box = await until(() => entities()[0]);
	const surface = children(child(settings(), 'surfaces'))[0];
	const material = children(child(settings(), 'materials'))[0];
	await set(child(node(box.uuid), 'position'), { Vec3: [0, 1.3, 0.4] });
	await set(child(node(material.uuid), 'color'), { Color: [0.85, 0.03, 0.03, 1] });
	await paint(['ground', 'color'], [0.36, 0.36, 0.36]);
	await look([0, 4, -8], [0, 1.3, 0.4]);
	await flag(['shadows'], false);
	await scalar(['lighting', 'intensity'], 0);
	await paint(['lighting', 'ambient'], [0.25, 0.25, 0.25]);
	const dim = await image(({ center }) => center[0] > 45 && center[0] < 130 && center[1] < 45);
	await flag(['lighting', 'enabled'], false);
	stage = 'disable lighting without changing the box material';
	const clear = await image(({ center }) => center[0] > dim.center[0] + 80 && center[1] < 65);
	assert.deepEqual(value(node(material.uuid), 'color').Color, [0.85, 0.03, 0.03, 1]);

	stage = 'project the surface silhouette onto the ground';
	await flag(['shadows'], true);
	const shadow = await image(({ shadow }) => shadow > clear.shadow + 120);
	assert(value(node(surface.uuid), 'casts_shadow').Bool);
	stage = 'stop the shadow using the owned surface flag';
	await set(child(node(surface.uuid), 'casts_shadow'), { Bool: false });
	await image(({ shadow: count }) => count < shadow.shadow - 120);
	assert(value(world(), 'shadows').Bool);

	stage = 'restore the surface shadow and apply distance fog';
	await set(child(node(surface.uuid), 'casts_shadow'), { Bool: true });
	await scalar(['fog', 'density'], 0.25);
	await paint(['fog', 'color'], [0.03, 0.6, 0.72]);
	await flag(['fog', 'enabled'], true);
	const fog = await image(
		({ center }) => center[2] > center[0] + 55 && center[1] > clear.center[1] + 80
	);
	stage = 'measure the near surface in the Depth view through fog';
	await look([0, 1.3, -0.165], [0, 1.3, 0.4]);
	const depthWithFog = await image(
		({ center }) =>
			Math.max(...center) - Math.min(...center) < 4 && center[0] > 200 && center[0] < 249,
		depth
	);
	stage = 'keep the same Depth sample with fog and shadows turned off';
	await flag(['fog', 'enabled'], false);
	await flag(['shadows'], false);
	await image(
		({ center }) => center.every((n, i) => Math.abs(n - depthWithFog.center[i]) <= 2),
		depth
	);
	await flag(['fog', 'enabled'], true);
	await flag(['shadows'], true);
	await look([0, 4, -8], [0, 1.3, 0.4]);

	stage = 'reopen a scene with the same rendered environment';
	const project = join(root, 'World scene.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => node(surface.uuid));
	assert.equal(value(child(world(), 'fog'), 'density').Float, 0.25);
	assert(value(node(surface.uuid), 'casts_shadow').Bool);
	await image(({ center }) => center.every((n, i) => Math.abs(n - fog.center[i]) <= 4));

	stage = 'review the exterior preset and undo it as one authored change';
	await open('World');
	dialog = await review('Exterior environment');
	await apply(dialog);
	await until(() => value(world(), 'horizon').Bool === true);
	assert.equal(value(child(world(), 'fog'), 'density').Float, 0.025);
	assert.equal(entities().length, 1);
	await intent({ kind: 'undo' });
	await until(() => value(child(world(), 'fog'), 'density').Float === 0.25);
	assert.equal(value(world(), 'horizon').Bool, false);
	proof.cases.push(stage);

	stage = 'render the same world at an odd non-square media resolution';
	await edit('edit', {
		kind: 'ConfigureMediaResolution',
		media: reference.media,
		size: { kind: 'Fixed', extent: { width: 257, height: 163 } }
	});
	await image(
		({ width, height, center }) =>
			Math.abs(width / height - 257 / 163) < 0.01 && center[2] > center[0] + 55
	);

	stage = 'calibrate fog with the scene units';
	const units = control('meters_per_unit');
	const position = child(node(box.uuid), 'position');
	assert.equal(units.data.param.value.Float, 1);
	await scalar(['meters_per_unit'], 0.1);
	const thinFog = await image(
		({ center }) => center[0] > fog.center[0] + 80 && center[2] < fog.center[2]
	);
	assert.equal(control('meters_per_unit').uuid, units.uuid);
	assert.deepEqual(child(node(box.uuid), 'position').data.param.value, position.data.param.value);

	stage = 'capture the same calibrated fog in Freeze Frame';
	const spatial = await edit('spatialScene', { media: media().node_id });
	const frozen = await page.evaluate(
		(request) =>
			window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|freeze_frame', { request }),
		{ id: crypto.randomUUID(), media: reference.media, guard: spatial.guard }
	);
	const frozenMetrics = await page.evaluate(readPixels, frozen.image);
	assert.deepEqual([frozenMetrics.width, frozenMetrics.height], [257, 163]);
	assert(frozenMetrics.center.every((n, i) => Math.abs(n - thinFog.center[i]) < 8));
	proof.cases.push({ stage, metrics: frozenMetrics });

	stage = 'reopen a scene with its calibrated scale';
	const scaled = join(root, 'Calibrated scene.mapgyver');
	assert((await post('project-save', { path: scaled })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: scaled })).path, scaled);
	await until(() => control('meters_per_unit')?.uuid === units.uuid);
	assert.equal(value(world(), 'meters_per_unit').Float, 0.1);
	await image(({ center }) => center.every((n, i) => Math.abs(n - thinFog.center[i]) < 8));

	stage = 'enforce the authored range for metres per unit';
	for (const [number, expected] of [
		[0.001, 0.001],
		[1000, 1000],
		[0.0009, 0.001],
		[1001, 1000]
	]) {
		await scalar(['meters_per_unit'], number);
		assert.equal((await until(() => value(world(), 'meters_per_unit'))).Float, expected);
	}
	proof.cases.push(stage);

	stage = 'scale the physical depth of the near surface';
	await flag(['ground', 'enabled'], false);
	await flag(['fog', 'enabled'], false);
	await look([0, 1.3, -0.165], [0, 1.3, 0.4]);
	await scalar(['meters_per_unit'], 8);
	await image(
		({ center }) =>
			Math.max(...center) - Math.min(...center) < 4 && center[0] > depthWithFog.center[0] + 7,
		depth
	);

	stage = 'clip the assembly beyond the physical far plane';
	await paint(['background', 'top'], [0.02, 0.04, 0.6]);
	await paint(['background', 'bottom'], [0.02, 0.04, 0.6]);
	await look([0, 4, -8], [0, 1.3, 0.4]);
	await scalar(['meters_per_unit'], 200);
	await image(({ center }) => center[2] > center[0] + 120);
	assert.equal(child(node(box.uuid), 'position').uuid, position.uuid);
	assert.deepEqual(value(node(box.uuid), 'position'), position.data.param.value);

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
