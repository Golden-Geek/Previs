import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// Measure the GPU output, independently of the TypeScript projection helper.
// The red and green markers share a speed and differ in depth by a factor of four.
export async function measureParallax(scene, ref, cameras) {
	const { operation, page, root } = scene;
	const { guard } = await operation('mediaGenerationInputs', { media: ref.media });
	const objects = [
		[1.5, 4, 0.28],
		[-9, 16, 1.12]
	].map(([x, depth, w], i) => ({
		id: 'marker' + i,
		shape: 'box',
		position: [x, 1.58, depth - 0.2],
		size: [w, 4 * w, 0.02],
		color: i ? [0, 1, 0] : [1, 0, 0],
		rotation: [0, 0, 0]
	}));
	const actions = objects.map(({ id }) => ({
		target: id,
		channel: 'passing',
		start: 0,
		end: 18,
		from: [0, 0, 0],
		to: [-150, 0, 0]
	}));
	const frames = [0, 6];
	const images = await page.evaluate(
		(request) =>
			window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|stage_frames', {
				request: { ...request, id: crypto.randomUUID() }
			}),
		{ media: ref.media, guard, proposal: { objects, actions, cameras, script: '' }, frames }
	);
	for (const [i, image] of images.entries())
		await writeFile(path.join(root, 'markers-' + frames[i] + '.jpg'), Buffer.from(image, 'base64'));
	const measurements = await page.evaluate(
		async (images) =>
			Promise.all(
				images.map(async (jpeg) => {
					const image = await createImageBitmap(
						new Blob([Uint8Array.from(atob(jpeg), (x) => x.charCodeAt(0))], { type: 'image/jpeg' })
					);
					const { width, height } = image;
					const ctx = new OffscreenCanvas(width, height).getContext('2d');
					ctx.drawImage(image, 0, 0);
					const data = ctx.getImageData(0, 0, width, height).data;
					const centers = [0, 1].map((k) => {
						let sum = 0,
							count = 0;
						for (let y = Math.floor(height * 0.44); y < height * 0.56; y++)
							for (let x = 0; x < width; x++) {
								const i = 4 * (y * width + x);
								if (data[i + k] > Math.max(data[i + 1 - k], data[i + 2]) + 65) {
									sum += x + 0.5;
									count++;
								}
							}
						return count ? sum / count : null;
					});
					return { width, height, centers };
				})
			),
		images
	);
	assert(
		measurements.every((m) => m.centers.every(Number.isFinite)),
		JSON.stringify(measurements)
	);
	const shifts = measurements[0].centers.map((x, i) => x - measurements[1].centers[i]);
	const focal = measurements[0].height / (2 * Math.tan((cameras[0].fov * Math.PI) / 360));
	const metresPerSecond = shifts.map((distance, i) => (distance * (i ? 16 : 4)) / (focal * 0.1));
	const ratio = shifts[0] / shifts[1];
	const result = { measurements, shifts, metresPerSecond, ratio };
	console.log('Parallax', result);
	assert(Math.abs(metresPerSecond[0] - 100 / 3.6) < 0.6);
	assert(Math.abs(metresPerSecond[1] - 100 / 3.6) < 1.5);
	assert(Math.abs(ratio - 4) < 0.25);
	return result;
}

export async function checkScenery(scene, ref, settings, sample) {
	const { child, seq, refresh, set, check, root, page, undo, enabled, items, post } = scene;
	const world = () => child(child(settings(), 'world'), 'background_speed');
	const shake = () => child(child(settings(), 'camera'), 'shake');
	const bytes = (label) => readFile(path.join(root, label + '.jpg'));
	async function compare(a, b) {
		const pair = await Promise.all(
			[a, b].map(async (label) => (await bytes(label)).toString('base64'))
		);
		return page.evaluate(async (pair) => {
			const [first, second] = await Promise.all(
				pair.map(async (jpeg) => {
					const image = await createImageBitmap(
						new Blob([Uint8Array.from(atob(jpeg), (x) => x.charCodeAt(0))], { type: 'image/jpeg' })
					);
					const { width, height } = image;
					const ctx = new OffscreenCanvas(width, height).getContext('2d');
					ctx.drawImage(image, 0, 0);
					return ctx.getImageData(0, 0, width, height).data;
				})
			);
			let changed = 0;
			for (let i = 0; i < first.length; i += 4)
				if (Math.max(...[0, 1, 2].map((k) => Math.abs(first[i + k] - second[i + k]))) > 18)
					changed++;
			return changed;
		}, pair);
	}
	const still = async (label) => {
		let attempts = 0;
		await check(ref, label, () => ++attempts >= 3);
	};
	const exact = async (a, b) =>
		assert((await bytes(a)).equals(await bytes(b)), a + ' differed from ' + b);
	assert.equal(world().data.param.value.Float, 100);
	await set(shake(), { Float: 0 });
	await sample(120, 'cruise');
	await set(world(), { Float: 0 });
	await still('frozen');
	await undo();
	await still('undo-speed');
	await exact('cruise', 'undo-speed');
	const moving = await compare('cruise', 'frozen');
	assert(moving > 100);
	await set(world(), { Float: 0 });
	await sample(330, 'later');
	await exact('frozen', 'later');
	await set(world(), { Float: 50 });
	await sample(240, 'half');
	const halfDifference = await compare('half', 'cruise');
	assert(
		halfDifference < 50,
		'Half speed for twice the time should match. Difference ' + halfDifference
	);
	const half = path.join(root, 'Half.mapgyver');
	assert((await post('project-save', { path: half })).ok);
	await set(world(), { Float: 100 });
	await sample(10, 'poles');
	const layer = items(seq(ref), 'clips').find(
		(l) => child(child(l, 'extension_settings'), 'group').data.param.value.Str === 'pole0'
	);
	const block = items(layer, 'clip')[0];
	await enabled(block, false);
	await still('disabled');
	const disabled = await compare('poles', 'disabled');
	assert(disabled > 50);
	await undo();
	await still('undo-disabled');
	await exact('poles', 'undo-disabled');
	await sample(120, 'backward');
	await exact('cruise', 'backward');
	await set(child(seq(ref), 'play'), { Trigger: [] });
	await delay(450);
	await set(child(seq(ref), 'pause'), { Trigger: [] });
	await refresh();
	const at = () => child(seq(ref), 'position_ms').data.param.value.Float;
	const pausedAtMs = at();
	assert(pausedAtMs > 2000);
	await still('pause');
	await still('pause-repeat');
	await refresh();
	assert.equal(at(), pausedAtMs);
	await exact('pause', 'pause-repeat');
	const coverage = {};
	for (const n of [600, 660, 720, 865, 1079]) {
		await sample(n, 'moving-' + n);
		await set(world(), { Float: 0 });
		await still('stopped-' + n);
		await set(world(), { Float: 100 });
		coverage[n] = await compare('moving-' + n, 'stopped-' + n);
		assert(coverage[n] > 50, 'No passing scenery at ' + n);
	}
	await post('project-new', {});
	await post('project-load', { path: half });
	await refresh();
	assert.equal(world().data.param.value.Float, 50);
	assert.equal(shake().data.param.value.Float, 0);
	await sample(240, 'half-reopened');
	await exact('half', 'half-reopened');
	return { moving, halfDifference, disabled, pausedAtMs, coverage, reopenedKmh: 50 };
}
