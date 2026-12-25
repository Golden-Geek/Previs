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
const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
let stage = 'create a scene';

async function greenSilhouette(data) {
	const jpeg = new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], {
		type: 'image/jpeg'
	});
	const image = await createImageBitmap(jpeg);
	const canvas = document.createElement('canvas');
	const { width, height } = image;
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	context.drawImage(image, 0, 0);
	image.close();
	const pixels = context.getImageData(0, 0, width, height).data;
	const green = (pixel) =>
		pixels[4 * pixel + 1] > Math.max(pixels[4 * pixel], pixels[4 * pixel + 2]) + 35;
	const counts = Array(height).fill(0);
	let left = width;
	let right = -1;
	let top = height;
	let bottom = -1;
	let area = 0;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (!green(y * width + x)) continue;
			left = Math.min(left, x);
			right = Math.max(right, x);
			top = Math.min(top, y);
			bottom = Math.max(bottom, y);
			counts[y]++;
			area++;
		}
	}
	const wide = right - left + 1;
	const tall = bottom - top + 1;
	return {
		area,
		fill: area ? area / (wide * tall) : 0,
		upper: area ? counts[top + Math.floor(tall * 0.22)] / wide : 0,
		lower: area ? counts[top + Math.floor(tall * 0.78)] / wide : 0,
		center: green(Math.floor(height / 2) * width + Math.floor(width / 2))
	};
}

try {
	const token = await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Primitive scene'
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const channel = children(child(media(), 'channels')).find(
		(entry) => entry.decl_id === 'view/color'
	);
	const color = { media: reference.media, channel: channel.uuid };
	const sample = async (test) => {
		let mask;
		const deadline = Date.now() + 12000;
		do {
			const response = await fetch(base + '/api/ui/browser-preview', {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
				body: JSON.stringify({
					source: JSON.stringify({ kind: 'Channel', reference: color }),
					quality: 'low',
					refresh: true
				}),
				signal: AbortSignal.timeout(6000)
			});
			assert(response.ok, 'Preview request failed ' + response.status);
			if (response.status === 200) {
				const jpg = Buffer.from(await response.arrayBuffer());
				mask = await page.evaluate(greenSilhouette, jpg.toString('base64'));
				if (test(mask)) {
					await writeFile(join(root, stage + '.jpg'), jpg);
					proof.cases.push({ stage, mask });
					return mask;
				}
			}
			await delay(150);
		} while (Date.now() < deadline);
		assert.fail('Unexpected rendered silhouette ' + JSON.stringify(mask));
	};
	const first = (collection) => children(child(settings(), collection))[0];
	const camera = child(settings(), 'camera');
	await set(child(camera, 'eye'), { Vec3: [0, 0, -6] });
	await set(child(camera, 'target'), { Vec3: [0, 0, 0] });
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	await page
		.locator('section[data-panel-id="media-manager"] [data-tree-node-id="' + media().node_id + '"]')
		.first()
		.getByRole('button', { name: 'Open Scene tools', exact: true })
		.click();
	await page.getByRole('button', { name: 'Add box', exact: true }).click();
	const review = page.getByRole('dialog', { name: 'Add box' });
	await review.getByRole('button', { name: 'Apply changes' }).click();
	await review.waitFor({ state: 'hidden' });
	await refresh();
	const entity = first('entities');
	const geometry = first('geometries');
	const surface = first('surfaces');
	const material = first('materials');
	const shape = (variant) => set(child(node(geometry.uuid), 'shape'), { Enum: variant });
	const dimensions = (size) => set(child(node(surface.uuid), 'dimensions'), { Vec3: size });
	const bounds = async () => {
		const scene = await edit('spatialScene', { media: media().node_id });
		return scene.guides.items.find((item) => item.id === entity.uuid);
	};
	await set(child(material, 'color'), { Color: [0.02, 0.95, 0.03, 1] });
	await dimensions([2.2, 3.1, 2.2]);
	assert.deepEqual((await bounds()).size, [2.2, 3.1, 2.2]);
	stage = 'Box fills the rectangular silhouette';
	const box = await sample((m) => m.area > 100 && m.center && m.fill > 0.9);

	stage = 'Sphere has a curved silhouette';
	await shape('sphere');
	await sample((m) => m.center && m.fill > 0.69 && m.fill < 0.86);

	stage = 'Cone narrows toward its tip';
	await shape('cone');
	await sample((m) => m.center && m.upper < 0.48 && m.lower > 0.65);

	stage = 'Capsule has cylindrical sides and two rounded ends';
	await dimensions([1.5, 3.8, 1.5]);
	await shape('capsule');
	const capsule = await sample((m) => m.center && m.fill > 0.84 && m.upper > 0.9 && m.lower > 0.9);

	stage = 'Rounded body uses the typed corner radius';
	await dimensions([2.2, 3.1, 2.2]);
	await set(child(geometry, 'radius'), { Float: 1.0 });
	await shape('rounded');
	const rounded = await sample(
		(m) =>
			m.center &&
			m.area > 1.05 * capsule.area &&
			m.area < 0.96 * box.area &&
			m.fill < capsule.fill - 0.02
	);
	stage = 'Smaller radius fills the outer corners';
	await set(child(geometry, 'radius'), { Float: 0.12 });
	await sample((m) => m.center && m.area > 1.04 * rounded.area);

	stage = 'Cylinder has a circular cap';
	await set(child(camera, 'eye'), { Vec3: [0, 6, 0] });
	await dimensions([2.2, 1.2, 2.2]);
	await shape('cylinder');
	await sample((m) => m.center && m.fill > 0.71 && m.fill < 0.85);

	stage = 'Plane draws with zero height';
	await dimensions([2.2, 0, 2.2]);
	await shape('plane');
	assert.deepEqual((await bounds()).size, [2.2, 0, 2.2]);
	await sample((m) => m.center && m.fill > 0.9);

	stage = 'Ring keeps an open center';
	await dimensions([2.2, 0.42, 2.2]);
	await set(child(geometry, 'thickness'), { Float: 0.22 });
	await shape('ring');
	const thin = await sample((m) => !m.center && m.area > 100 && m.fill < 0.55);
	stage = 'Ring thickness edits increase the visible wall';
	await set(child(geometry, 'thickness'), { Float: 0.64 });
	await sample((m) => !m.center && m.area > thin.area * 1.3);

	stage = 'Surface visibility removes the draw and guide';
	await set(child(surface, 'visible'), { Bool: false });
	assert.equal(await bounds(), undefined);
	await sample((m) => m.area === 0);
	await intent({ kind: 'undo' });
	assert.deepEqual((await bounds()).size, [2.2, 0.42, 2.2]);

	stage = 'Reopened ring retains its authored controls';
	const project = join(root, 'Primitives.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	assert.equal((await post('project-load', { path: project })).path, project);
	await refresh();
	assert.equal(first('entities').uuid, entity.uuid);
	assert.equal(first('surfaces').uuid, surface.uuid);
	assert.equal(first('materials').uuid, material.uuid);
	assert.equal(first('geometries').uuid, geometry.uuid);
	assert.deepEqual(child(first('geometries'), 'shape').data.param.value, { Enum: 'ring' });
	assert.deepEqual(child(first('geometries'), 'thickness').data.param.value, { Float: 0.64 });
	await sample((m) => !m.center && m.area > thin.area * 1.3);
	await verifyHost();
	assert.deepEqual(errors, []);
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
