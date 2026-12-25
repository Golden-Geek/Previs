import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';

const [output, archive, baseline] = process.argv.slice(2);
assert(output && archive, 'Supply a fresh evidence directory and a packed Previs Scene archive');
const root = resolve(output);
await mkdir(root);
const sceneArchive = (archive) => ({
	name: 'previs-scene',
	packageId: 'studio.previs',
	archive: resolve(archive)
});
const operation = (host, op, payload) =>
	host.intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation: op, payload });
const add = async (host, label) =>
	(
		await operation(host, 'edit', {
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.previs:source',
			label
		})
	).reference;
const settings = (host, media) =>
	host.child(host.child(host.node(media), 'parameters'), 'extension_settings');
const world = (host, media) => host.child(settings(host, media), 'world');
const background = (host, media) => host.child(world(host, media), 'background');
const control = (host, media, id) => host.child(background(host, media), id);
const get = (host, media, id) => control(host, media, id).data.param.value;
const set = (host, media, id, value) => host.set(control(host, media, id), value);
const zero = '00000000-0000-0000-0000-000000000000';
const project = join(root, 'Backgrounds.mapgyver');
const identity = (host, media) =>
	['enabled', 'kind', 'top', 'bottom', 'resource'].map((id) => control(host, media, id).uuid);
const gradientPaint = [0.68, 0.015, 0.02, 1];
let prior;

if (baseline) {
	const old = await openInstalledMedia([sceneArchive(baseline)], {
		outputDirectory: join(root, 'previous')
	});
	try {
		await old.session();
		const clear = (await add(old, 'Saved clear')).media;
		const gradient = (await add(old, 'Saved gradient')).media;
		await old.refresh();
		await set(old, clear, 'kind', { Enum: 'clear' });
		await set(old, clear, 'enabled', { Bool: false });
		await set(old, gradient, 'top', { Color: gradientPaint });
		await set(old, gradient, 'bottom', { Color: gradientPaint });
		await old.refresh();
		assert.equal(old.child(world(old, gradient), 'meters_per_unit'), undefined);
		assert((await old.post('project-save', { path: project })).ok);
		prior = {
			host: old.proof.host,
			archive: old.proof.archives['studio.previs'],
			clear,
			gradient,
			clearFields: identity(old, clear),
			gradientFields: identity(old, gradient),
			clearImage: control(old, clear, 'image')?.uuid,
			gradientImage: control(old, gradient, 'image')?.uuid
		};
	} finally {
		await old.native.close();
	}
}

const current = await openInstalledMedia([sceneArchive(archive)], {
	outputDirectory: join(root, 'candidate')
});
const { native, proof, errors, refresh, children, child, node, post } = current;
const { page, base } = native;
let stage = 'create textured scene';
try {
	const token = await current.session();
	const outputFor = (media, id = 'color') => ({
		media,
		channel: children(child(node(media), 'channels')).find(
			(channel) => channel.decl_id === 'view/' + id
		).uuid
	});
	const decode = (data) =>
		page.evaluate(async (data) => {
			const image = await createImageBitmap(
				new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
			);
			const canvas = document.createElement('canvas');
			canvas.width = image.width;
			canvas.height = image.height;
			const ctx = canvas.getContext('2d');
			ctx.drawImage(image, 0, 0);
			image.close();
			const pixel = (x, y) =>
				[
					...ctx.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1)
						.data
				].slice(0, 3);
			return {
				extent: [canvas.width, canvas.height],
				top: pixel(0.5, 0.1),
				edge: pixel(0.05, 0.1),
				center: pixel(0.5, 0.5)
			};
		}, data);
	async function sample(label, reference, matches) {
		stage = label;
		const deadline = Date.now() + 12000;
		let pixels;
		do {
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
			if (response.status === 200) {
				pixels = await decode(Buffer.from(await response.arrayBuffer()).toString('base64'));
				if (matches(pixels)) {
					proof.cases.push({ label, pixels });
					return pixels;
				}
			}
			await delay(120);
		} while (Date.now() < deadline);
		assert.fail('Unexpected frame ' + JSON.stringify(pixels));
	}
	const black = (rgb) => rgb.every((x) => x < 12);
	const red = ([r, g, b]) => r > 165 && g < 75 && b < 75;
	const green = ([r, g, b]) => g > 220 && r < 35 && b < 35;
	const covered = ({ top, center, edge }) => green(top) && green(center) && red(edge);
	let media;
	if (prior) {
		assert.equal(prior.host, proof.host);
		assert.notEqual(prior.archive, proof.archives['studio.previs']);
		assert.equal((await post('project-load', { path: project })).path, project);
		await refresh();
		media = prior.gradient;
		assert.deepEqual(identity(current, media), prior.gradientFields);
		assert.deepEqual(identity(current, prior.clear), prior.clearFields);
		assert.equal(get(current, media, 'image').Reference.uuid, zero);
		assert.equal(get(current, prior.clear, 'image').Reference.uuid, zero);
		for (const [scene, savedImage] of [
			[media, prior.gradientImage],
			[prior.clear, prior.clearImage]
		]) {
			if (savedImage) assert.equal(control(current, scene, 'image').uuid, savedImage);
			assert.equal(child(world(current, scene), 'meters_per_unit').data.param.value.Float, 1);
		}
		assert.deepEqual(get(current, media, 'top').Color, gradientPaint);
		await sample(
			'saved clear scene opens after the upgrade',
			outputFor(prior.clear),
			({ center }) => black(center)
		);
		await sample('saved gradient scene opens after the upgrade', outputFor(media), ({ top }) =>
			red(top)
		);
		proof.baseline = prior;
	} else {
		media = (await add(current, 'Texture')).media;
		await refresh();
		await set(current, media, 'top', { Color: gradientPaint });
		await set(current, media, 'bottom', { Color: gradientPaint });
	}

	await operation(current, 'edit', {
		kind: 'ConfigureMediaResolution',
		media,
		size: { kind: 'Fixed', extent: { width: 320, height: 128 } }
	});
	const picturePath = join(root, 'Backdrop.png');
	const data = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = 120;
		canvas.height = 90;
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = '#00ff00';
		ctx.fillRect(22, 16, 76, 58);
		return canvas.toDataURL('image/png').split(',')[1];
	});
	await writeFile(picturePath, Buffer.from(data, 'base64'));
	const { reference: picture } = await operation(current, 'edit', {
		kind: 'CreateMedia',
		media_kind: 'Picture',
		label: 'Backdrop picture'
	});
	await operation(current, 'edit', {
		kind: 'ImportPicture',
		target: picture,
		locator: { kind: 'absolute', path: picturePath }
	});
	await set(current, media, 'image', { Reference: { uuid: picture.media } });
	const color = outputFor(media);
	await sample('Gradient uses the authored colors with a linked image', color, ({ center }) =>
		red(center)
	);
	await set(current, media, 'kind', { Enum: 'texture' });
	await sample('Texture fills the wide view with a centered crop', color, covered);
	assert.equal(children(child(settings(current, media), 'entities')).length, 0);
	await sample('Depth still reports the far background', outputFor(media, 'depth'), ({ center }) =>
		center.every((v) => v > 242)
	);

	stage = 'Freeze Frame samples the same image';
	const spatial = await operation(current, 'spatialScene', { media: node(media).node_id });
	const frozen = await page.evaluate(
		(request) =>
			window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|freeze_frame', { request }),
		{ id: crypto.randomUUID(), media, guard: spatial.guard }
	);
	const pixels = await decode(frozen.image);
	assert.deepEqual(pixels.extent, [320, 128]);
	assert(covered(pixels), JSON.stringify(pixels));
	assert.equal(frozen.reviewView, 'color');
	assert.deepEqual(frozen.guides.items, []);
	proof.cases.push({ label: stage, pixels });

	await set(current, media, 'enabled', { Bool: false });
	await sample('Show background switches off the textured sky', color, ({ top }) => black(top));
	await set(current, media, 'enabled', { Bool: true });
	await set(current, media, 'kind', { Enum: 'clear' });
	await sample('Clear works with an assigned image', color, ({ center }) => black(center));
	await set(current, media, 'kind', { Enum: 'texture' });
	await set(current, media, 'image', { Reference: { uuid: zero } });
	await sample(
		'Texture falls back to the authored gradient while unassigned',
		color,
		({ center }) => red(center)
	);
	await set(current, media, 'image', { Reference: { uuid: picture.channel } });
	stage = 'save and reopen the texture and mode';
	const textured = join(root, 'Textured.mapgyver');
	assert((await post('project-save', { path: textured })).ok);
	await post('project-new', {});
	assert.equal((await post('project-load', { path: textured })).path, textured);
	await refresh();
	assert.equal(get(current, media, 'kind').Enum, 'texture');
	assert.equal(get(current, media, 'image').Reference.uuid, picture.channel);
	await sample(stage, color, covered);
	assert.deepEqual(errors, []);
	await current.verifyHost();
	await writeFile(join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
	await writeFile(
		join(root, 'failure.log'),
		stage + '\n' + errors.join('\n') + '\n' + native.log()
	);
	throw Error(stage, { cause: error });
} finally {
	await native.close();
}
