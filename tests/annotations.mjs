import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function checkAnnotations({
	media,
	tile,
	root,
	open,
	button,
	draw,
	done,
	dialog,
	cancel,
	undo,
	refresh,
	snapshot,
	calls,
	post,
	node,
	child,
	local,
	set,
	operation
}) {
	const count = calls.length;
	const original = (await snapshot(media)).focusRows;
	const begin = async (id) => {
		await open(id);
		await button('Add references').click();
	};
	const freeze = async () => {
		await button('Freeze frame').click();
		await dialog.locator('canvas').waitFor({ timeout: 8000 });
	};
	const pixels = () =>
		dialog.locator('canvas').evaluate((canvas) => {
			const { width: w, height: h } = canvas;
			const rgba = canvas.getContext('2d').getImageData(0, 0, w, h).data;
			let n = 0,
				x = 0,
				y = 0,
				left = w,
				right = 0;
			for (let i = 0; i < rgba.length; i += 4) {
				const [r, g, b] = rgba.subarray(i, i + 3);
				if (r < 65 || r < g * 1.6 || r < b * 1.6) continue;
				const px = (i / 4) % w;
				x += px;
				y += Math.floor(i / 4 / w);
				left = Math.min(px, left);
				right = Math.max(px, right);
				n++;
			}
			return { red: n, x: x / n / w, y: y / n / h, width: (right - left + 1) / w };
		});
	const apply = async () => {
		await button('Apply locally').click();
		await dialog.getByText(/Projection verified/).waitFor({ timeout: 8000 });
	};
	const close = async () => {
		await button('Done').click();
		await cancel();
	};
	await begin(tile.media);
	await freeze();
	assert.match(await dialog.innerText(), /Frame 0 /);
	await close();
	await begin(media);
	await dialog.getByLabel('Frame', { exact: true }).fill('720');
	await freeze();
	assert.match(await dialog.innerText(), /Frame 720 .*12 s/);
	const initial = await pixels();
	console.log('frame 720', initial);
	assert(initial.red > 500 && Math.abs(initial.x - 0.5) < 0.03);
	const target = dialog.getByLabel('Mark target');
	await draw('Move arrow', [
		[0.5, 0.5],
		[0.68, 0.4]
	]);
	assert.match(await target.locator('option:checked').innerText(), /ball/);
	await dialog.getByLabel('Key at frame').check();
	await dialog.screenshot({ path: path.join(root, 'move.png') });
	await apply();
	const moved = await pixels();
	console.log('moved', moved);
	assert(
		Math.abs(moved.x - initial.x - 0.18) < 0.025 && Math.abs(moved.y - initial.y + 0.1) < 0.025
	);
	await draw('Scale box', [
		[0.63, 0.32],
		[0.73, 0.48]
	]);
	await dialog.getByLabel('Key at frame').check();
	await dialog.screenshot({ path: path.join(root, 'scale.png') });
	await apply();
	const scaled = await pixels();
	assert(Math.abs(scaled.x - moved.x) < 0.025 && scaled.width < moved.width * 0.85);
	assert.equal(calls.length, count);
	await close();
	await undo();
	await refresh();
	await undo();
	await refresh();
	assert.deepEqual((await snapshot(media)).focusRows, original);
	await begin(media);
	await dialog.getByLabel('Snapshot source').selectOption('6');
	await freeze();
	const cue = await pixels();
	assert(cue.x < initial.x - 0.045);
	await draw('Move arrow', [
		[0.08, 0.1],
		[0.22, 0.19]
	]);
	assert.equal(await target.inputValue(), '-1');
	assert(await button('Apply locally').isDisabled());
	await target.selectOption('0');
	await dialog.getByLabel('Depth').fill('9');
	const expected = await done();
	assert.equal(calls.length, count);
	const caption = await dialog.locator('figcaption').innerText();
	assert.match(caption, /Camera eye/);
	assert.match(caption, /move @ball to camera depth 9/);
	await button('Send with 1 image').click();
	await button('Apply changes').waitFor({ timeout: 8000 });
	const sent = calls.at(-1);
	assert.deepEqual(sent.images, expected);
	assert.equal(sent.input.references[0].at, 6);
	assert(caption.includes(sent.input.references[0].caption));
	assert(!JSON.stringify(sent).includes(original[0].id));
	await cancel();
	// A fresh user should be able to work locally before choosing a provider model.
	await set(child(local, 'model'), { Str: '' });
	await refresh();
	await begin(media);
	await freeze();
	await draw('Move arrow', [
		[cue.x, cue.y],
		[cue.x + 0.08, cue.y]
	]);
	await target.selectOption('0');
	const orig = await snapshot(media);
	await operation('applyExtensionPatch', {
		media,
		guard: orig.guard,
		settings: {},
		item: { add: 'cube' }
	});
	await refresh();
	await button('Apply locally').click();
	await dialog.getByText(/scene changed. Capture a new frame/).waitFor();
	await close();
	const cube = (await snapshot(media)).focusRows.find((r) => r.name === 'cube1');
	assert(cube);
	await set(child(node(cube.id), 'rotation'), { Vec3: [0, 28, 12] });
	await refresh();
	await begin(media);
	await dialog.getByLabel('Frame', { exact: true }).fill('720');
	await freeze();
	await draw('Scale box', [
		[0.46, 0.425],
		[0.54, 0.575]
	]);
	assert.equal(await target.inputValue(), '-1');
	assert(await button('Apply locally').isDisabled());
	await target.selectOption({ label: '@cube1' });
	await apply();
	const edited = (await snapshot(media)).focusRows.find((r) => r.id === cube.id);
	assert(edited.values.size.Vec3[0] < cube.values.size.Vec3[0]);
	assert.deepEqual(edited.values.rotation.Vec3, [0, 28, 12]);
	await close();
	await undo();
	await refresh();
	assert.deepEqual(
		(await snapshot(media)).focusRows.find((r) => r.id === cube.id).values.size,
		cube.values.size
	);
	const examplePath = path.resolve(
		process.env.MAPGYVER_TEST_PREVIS_EXAMPLE ??
			'extensions/previs/examples/Carriage-100kmh-optics.mapgyver'
	);
	const example = JSON.parse(await readFile(examplePath, 'utf8')).root.children.find(
		(n) => n.type === 'mapgyver.media.manager'
	).children[0].uuid;
	await post('project-load', { path: examplePath });
	await refresh();
	await begin(example);
	await dialog.getByLabel('Frame', { exact: true }).fill('865');
	await freeze();
	await dialog.screenshot({ path: path.join(root, 'carriage.png') });
	const carriage = await dialog
		.locator('canvas')
		.evaluate((canvas) => [canvas.width, canvas.height]);
	assert.deepEqual(carriage, [1024, 384]);
	await close();
	assert.equal(calls.length, count + 1);
	return {
		initial,
		moved,
		scaled,
		cue,
		frame: 720,
		keyed: true,
		undo: true,
		localCalls: 0,
		enamel: true,
		caption,
		carriage,
		staleRejected: true,
		overlapRequiresSelection: true,
		rotatedCube: edited.values.size,
		modelOptional: true
	};
}
