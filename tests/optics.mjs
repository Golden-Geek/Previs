// Run from the repository root with a fresh evidence directory and a built Windows host.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
import { collectionRows } from './rows.mjs';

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
	{
		name: 'previs',
		directory: 'extensions/previs',
		archive: process.env.MAPGYVER_TEST_PREVIS_ARCHIVE
	}
]);
const { page, base } = native;
const mediaOp = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const settingsFor = (media) => child(child(node(media), 'parameters'), 'extension_settings');
const extent = { width: 640, height: 360 };
let token;

async function sample(reference, label, accepts = () => true) {
	const deadline = Date.now() + 12000;
	let result;
	do {
		const response = await fetch(base + '/api/ui/browser-preview', {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
			body: JSON.stringify({
				source: JSON.stringify({ kind: 'Channel', reference }),
				quality: 'high',
				refresh: true
			}),
			signal: AbortSignal.timeout(6000)
		});
		assert(response.ok, 'Preview request failed ' + response.status);
		if (response.status === 200) {
			const bytes = Buffer.from(await response.arrayBuffer());
			result = await page.evaluate(async (data) => {
				const bitmap = await createImageBitmap(
					new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
				);
				const canvas = document.createElement('canvas');
				canvas.width = 640;
				canvas.height = 360;
				const ctx = canvas.getContext('2d');
				ctx.drawImage(bitmap, 0, 0, 640, 360);
				bitmap.close();
				const { data: pixels } = ctx.getImageData(0, 0, 640, 360);
				let left = 0,
					right = 0,
					redArea = 0,
					checksum = 0;
				for (let y = 0; y < 360; y++) {
					for (let x = 1; x < 640; x++) {
						const i = 4 * (y * 640 + x);
						const red = pixels[i],
							green = pixels[i + 1],
							blue = pixels[i + 2];
						if (red > 110 && red > 2 * green && red > 2 * blue) redArea++;
						checksum = (Math.imul(checksum, 31) + red + 2 * green + 3 * blue) >>> 0;
						if (y < 165 || y >= 195) continue;
						if (x > 65 && x < 290) {
							const chroma = Math.max(0, red - Math.max(green, blue));
							const previous = Math.max(0, pixels[i - 4] - Math.max(pixels[i - 3], pixels[i - 2]));
							left += (chroma - previous) ** 2;
						}
						if (x > 350 && x < 575) {
							const chroma = Math.max(0, blue - Math.max(red, green));
							const previous = Math.max(0, pixels[i - 2] - Math.max(pixels[i - 4], pixels[i - 3]));
							right += (chroma - previous) ** 2;
						}
					}
				}
				return { left, right, redArea, checksum };
			}, bytes.toString('base64'));
			if (accepts(result)) {
				await writeFile(path.join(root, label + '.jpg'), bytes);
				proof.cases.push({ label, ...result });
				return result;
			}
		}
		await delay(120);
	} while (Date.now() < deadline);
	assert.fail(label + ' ' + JSON.stringify(result));
}

try {
	token = await session();
	const { reference: color } = await mediaOp('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Lens test'
	});
	await mediaOp('edit', {
		kind: 'ConfigureMediaResolution',
		media: color.media,
		size: { kind: 'Fixed', extent }
	});
	await refresh();
	const settings = settingsFor(color.media);
	const camera = child(settings, 'camera');
	const optics = child(camera, 'optics');
	const fov = child(camera, 'fov');
	const enabled = child(optics, 'enabled');
	const focus = child(optics, 'focus');
	const amount = child(optics, 'aperture');
	assert.equal(fov.meta.label, 'Field of View');
	assert.equal(enabled.data.param.value.Bool, false);
	const saved = path.join(root, 'Lens test.mapgyver');
	const collection = child(settings, 'objects');
	const [left] = collectionRows(children, collection);
	await intent({
		kind: 'createUserItem',
		parent: collection.node_id,
		node_type: 'golden.extension.row',
		initial_params: []
	});
	await refresh();
	const right = collectionRows(children, node(collection.uuid)).find((n) => n.uuid !== left.uuid);
	async function cube(row, position, size, tint) {
		await set(child(row, 'shape'), { Int: 0 });
		await set(child(row, 'position'), { Vec3: position });
		await set(child(row, 'size'), { Vec3: [size, size, size] });
		await set(child(row, 'color'), { Color: tint });
	}
	await cube(left, [-2, 2, 5], 1.5, [1, 0, 0, 1]);
	await cube(right, [4, 2, 10], 3, [0, 0, 1, 1]);
	await set(child(camera, 'eye'), { Vec3: [0, 2, 0] });
	await set(child(camera, 'target'), { Vec3: [0, 2, 8] });
	await set(child(child(settings, 'render'), 'style'), { Int: 1 });
	await set(fov, { Float: 60 });
	const baseline = await sample(
		color,
		'both-sharp',
		({ left, right }) => left > 100000 && right > 90000
	);
	await set(fov, { Float: 80 });
	await sample(color, 'wide-lens', (pixels) => pixels.redArea < baseline.redArea * 0.65);
	await intent({ kind: 'undo' });
	await sample(color, 'undo-lens', (pixels) => pixels.checksum === baseline.checksum);

	const depth = {
		media: color.media,
		channel: child(child(node(color.media), 'channels'), 'view/depth').uuid
	};
	await intent({ kind: 'patchMeta', node: node(depth.channel).node_id, patch: { enabled: true } });
	const depthBefore = await sample(depth, 'depth-before');
	await set(amount, { Float: 1 });
	await set(focus, { Float: 4.25 });
	await set(enabled, { Bool: true });
	await sample(
		color,
		'near-focus',
		(pixels) => pixels.left > baseline.left * 0.75 && pixels.right < baseline.right * 0.6
	);
	await set(focus, { Float: 8.5 });
	const far = await sample(
		color,
		'far-focus',
		(pixels) => pixels.right > baseline.right * 0.75 && pixels.left < baseline.left * 0.6
	);
	await sample(depth, 'depth-with-optics', (pixels) => pixels.checksum === depthBefore.checksum);
	assert((await post('project-save', { path: saved })).ok);
	await post('project-new', {});
	await post('project-load', { path: saved });
	await sample(color, 'reopened-focus', (pixels) => pixels.checksum === far.checksum);
	await refresh();
	await set(child(child(child(settingsFor(color.media), 'camera'), 'optics'), 'enabled'), {
		Bool: false
	});
	await sample(color, 'optics-disabled', (pixels) => pixels.checksum === baseline.checksum);

	const carriage = path.resolve('extensions/previs/examples/Carriage-100kmh-optics.mapgyver');
	const document = JSON.parse(await readFile(carriage, 'utf8'));
	const carriageId = document.root.children.find((n) => n.type === 'mapgyver.media.manager')
		.children[0].uuid;
	const projectTitle = page.locator('.project-title');
	const carriageTitle = projectTitle.getByText(path.basename(carriage), { exact: true });
	await post('project-load', { path: carriage });
	await carriageTitle.waitFor();
	await post('project-new', {});
	await projectTitle.getByText('Untitled', { exact: true }).waitFor();
	await page.getByRole('button', { name: 'Open File menu' }).click();
	await page.getByRole('menuitem', { name: 'Open Recent...', exact: true }).click();
	await page.getByTitle(carriage, { exact: true }).click();
	await carriageTitle.waitFor();
	await page.locator('.gc-loading-overlay').waitFor({ state: 'detached' });
	await refresh();
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	const carriageRow = page
		.locator(`[data-panel-id="media-manager"] [data-tree-node-id="${node(carriageId).node_id}"]`)
		.first();
	await carriageRow.getByRole('button', { name: 'Generate with AI', exact: true }).click();
	const generation = page.getByRole('dialog', { name: 'Generate · previs', exact: true });
	await generation.getByRole('button', { name: 'Generate', exact: true }).waitFor();
	await generation.getByRole('button', { name: 'Cancel', exact: true }).click();
	const lens = child(child(settingsFor(carriageId), 'camera'), 'fov');
	const carriageColor = {
		media: carriageId,
		channel: child(child(node(carriageId), 'channels'), 'view/color').uuid
	};
	const timeline = children(node(carriageId)).find(
		(n) => n.node_type === 'golden.timeline.sequence'
	);
	const descendants = (parent) => children(parent).flatMap((node) => [node, ...descendants(node)]);
	const cameras = descendants(timeline).filter(
		(node) => node.node_type === 'golden.timeline.clip' && node.meta.label.startsWith('Camera ')
	);
	const track = (clip, property) =>
		children(child(child(clip, 'extension_settings'), 'tracks')).find(
			(row) => child(row, 'property').data.param.value.Enum === property
		);
	const fovTrack = track(
		cameras.find((clip) => clip.meta.label === 'Camera 3'),
		'Fov'
	);
	const from = child(fovTrack, 'scalar_from');
	const to = child(fovTrack, 'scalar_to');
	const blend = child(fovTrack, 'blend');
	assert.deepEqual(from.data.param.value, { Float: 41 });
	assert.deepEqual(to.data.param.value, { Float: 41 });
	assert.deepEqual(blend.data.param.value, { Enum: 'Override' });
	const controls = await mediaOp('geometryTrack', { row: fovTrack.node_id });
	assert.equal(controls.label, 'Camera · Field of View');
	assert(controls.hidden.includes(child(fovTrack, 'from').node_id));
	assert(!controls.hidden.includes(from.node_id));
	assert(!controls.hidden.includes(to.node_id));
	const target = child(fovTrack, 'target');
	const property = child(fovTrack, 'property');
	await set(target, { Str: 'world' });
	await set(property, { Enum: 'Sky' });
	const colorControls = await mediaOp('geometryTrack', { row: fovTrack.node_id });
	const colorFrom = child(fovTrack, 'color_from');
	assert(Array.isArray(colorFrom.data.param.value.Color));
	assert(!colorControls.hidden.includes(colorFrom.node_id));
	assert(colorControls.hidden.includes(from.node_id));
	await set(target, { Str: 'camera' });
	await set(property, { Enum: 'Eye' });
	const vectorControls = await mediaOp('geometryTrack', { row: fovTrack.node_id });
	assert(!vectorControls.hidden.includes(child(fovTrack, 'from').node_id));
	assert(vectorControls.hidden.includes(colorFrom.node_id));
	await set(property, { Enum: 'Fov' });
	const position = child(timeline, 'position_ms');
	const sampled = async (ms) => {
		await set(position, { Float: ms });
		const scene = await mediaOp('spatialScene', { media: node(carriageId).node_id });
		return scene.motion.pose[lens.node_id].Float;
	};
	const before = [await sampled(4000), await sampled(15000)];
	assert.deepEqual(before, [73, 41]);
	const base = lens.data.param.value.Float;
	await set(lens, { Float: 60 });
	assert.deepEqual([await sampled(4000), await sampled(15000)], before);
	await set(from, { Float: 25 });
	assert.equal(await sampled(18000), 41);
	await set(to, { Float: 50 });
	assert.equal(await sampled(18000), 50);
	await sampled(15000);
	const originalShot = await sample(carriageColor, 'carriage-override');
	await set(from, { Float: 2 });
	await set(to, { Float: 8 });
	await set(blend, { Enum: 'Add' });
	assert.equal(await sampled(18000), 68);
	await set(from, { Float: -2 });
	assert.equal(await sampled(18000), 68);
	await set(lens, { Float: 50 });
	assert.equal(await sampled(18000), 58);
	await sampled(15000);
	await sample(
		carriageColor,
		'carriage-additive',
		(pixels) => pixels.checksum !== originalShot.checksum
	);
	await set(blend, { Enum: 'Override' });
	await set(from, { Float: 41 });
	await set(to, { Float: 41 });
	await set(lens, { Float: base });
	proof.carriage = { before, overrideEnd: 50, additiveEnd: 58 };

	await carriageRow.getByRole('button', { name: 'Open 3D Editor', exact: true }).click();
	const panel = page.locator('[data-panel-id="scene-editor"]');
	const guide = panel.locator('[data-camera-guide]');
	await guide.waitFor();
	const slider = panel.getByRole('slider', { name: 'Scene frame' });
	await set(position, { Float: (980 * 1000) / 60 });
	await page.waitForFunction(
		() =>
			document.querySelector('[data-panel-id="scene-editor"] [aria-label="Scene frame"]')?.value ===
			'980'
	);
	const layout = await slider.evaluate(async (input) => {
		const samples = [];
		const deadline = performance.now() + 4000;
		const sample = () => {
			const { x, width } = input.getBoundingClientRect();
			samples.push({ frame: input.valueAsNumber, x, width });
		};
		sample();
		input.closest('.motion-controls').querySelector('[aria-label="Play scene"]').click();
		while (input.valueAsNumber < 1010 && performance.now() < deadline) {
			await new Promise(requestAnimationFrame);
			sample();
		}
		return samples;
	});
	await panel.getByRole('button', { name: 'Pause scene' }).click();
	assert(layout.at(-1).frame >= 1010, 'Playback must cross the four-digit frame boundary');
	const changed = layout.find(({ x, width }) => x !== layout[0].x || width !== layout[0].width);
	assert(!changed, `Slider moved during playback: ${JSON.stringify([layout[0], changed])}`);
	proof.carriage.sliderWidth = layout[0].width;

	// Give the paused transport's last sampled position time to settle before seeking.
	const seekDeadline = Date.now() + 4000;
	while ((await slider.inputValue()) !== '600') {
		assert(Date.now() < seekDeadline, 'The paused scene did not seek to frame 600');
		await set(position, { Float: 10000 });
		await delay(100);
	}
	const playback = await guide.locator('path.wire').evaluate(async (wire) => {
		let previous = wire.getAttribute('d');
		const updates = [];
		const start = performance.now();
		const observer = new MutationObserver(() => {
			const next = wire.getAttribute('d');
			if (next !== previous) updates.push(Math.round(performance.now() - start));
			previous = next;
		});
		observer.observe(wire, { attributeFilter: ['d'] });
		wire.closest('.editor-canvas').querySelector('[aria-label="Play scene"]').click();
		await new Promise((resolve) => setTimeout(resolve, 1700));
		observer.disconnect();
		return updates;
	});
	await panel.getByRole('button', { name: 'Pause scene' }).click();
	proof.carriage.gizmoUpdatesMs = playback;
	assert(
		playback.length >= 24,
		'Expected continuous camera gizmo playback ' + JSON.stringify(playback)
	);
	assert(
		playback.slice(1).every((time, index) => time - playback[index] < 250),
		'Camera gizmo stalled ' + JSON.stringify(playback)
	);
	const view = panel.getByRole('button', { name: 'Preview output camera' });
	await view.click();
	assert.equal(await view.getAttribute('aria-pressed'), 'true');
	await guide.waitFor({ state: 'detached' });
	await view.click();
	await guide.waitFor();
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
	await page.screenshot({ path: path.join(root, 'failed.png') }).catch(() => {});
	await writeFile(path.join(root, 'app.log'), native.log());
	throw error;
} finally {
	await native.close();
}
