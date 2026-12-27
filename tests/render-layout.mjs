import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
import { manualScene } from '../../../apps/mapgyver/tests/browser/previs-evaluation-scenes.mjs';

const [output, archive] = process.argv.slice(2);
assert(output && archive, 'Supply an evidence directory and the Previs archive');
const root = resolve(output);
await mkdir(root);
const open = (file, profile) =>
	openInstalledMedia(
		[{ name: 'previs-scene', packageId: 'studio.previs', archive: resolve(file) }],
		{
			outputDirectory: join(root, profile)
		}
	);
const op = (host, operation, payload) =>
	host.intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const pick = (host, object, ...path) => path.reduce((parent, id) => host.child(parent, id), object);
const settings = (host, media) => pick(host, host.node(media), 'parameters', 'extension_settings');
const cameraFields = (host, media) => pick(host, settings(host, media), 'camera');
const cameraIdentity = (host, media) =>
	['eye', 'target', 'fov'].map((id) => host.child(cameraFields(host, media), id).uuid);
const extent = { width: 640, height: 360 };
const metersPerUnit = 0.02;
const nearDistance = 4.9 * metersPerUnit;
const farDistance = 12.9 * metersPerUnit;
const project = join(root, 'Render layout.mapgyver');
const baselineHost = await open(archive, 'authoring');
let media, originalCamera;
try {
	await baselineHost.session();
	({
		reference: { media }
	} = await op(baselineHost, 'edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Layout qualification'
	}));
	await op(baselineHost, 'edit', {
		kind: 'ConfigureMediaResolution',
		media,
		size: { kind: 'Fixed', extent }
	});
	await baselineHost.refresh();
	assert.equal(
		baselineHost.child(cameraFields(baselineHost, media), 'optics_enabled').data.param.value.Bool,
		false
	);
	originalCamera = cameraIdentity(baselineHost, media);
	assert((await baselineHost.post('project-save', { path: project })).ok);
	await baselineHost.verifyHost();
} finally {
	await baselineHost.native.close();
}

const host = await open(archive, 'candidate');
const { native, proof, errors, refresh, set, node, child, children, intent, post } = host;
const { page, base } = native;
let stage = 'reopen the saved camera with its original field identities';
try {
	const token = await host.session();
	assert.equal((await post('project-load', { path: project })).path, project);
	await refresh();
	assert.equal(proof.host, baselineHost.proof.host);
	proof.baseline = baselineHost.proof.archives['studio.previs'];
	assert.deepEqual(cameraIdentity(host, media), originalCamera);
	const cfg = () => settings(host, media);
	const lens = () => cameraFields(host, media);
	const entities = () => child(cfg(), 'entities');
	const world = (...path) => pick(host, cfg(), 'world', ...path);
	const spatial = () => op(host, 'spatialScene', { media: node(media).node_id });
	const optics = (enabled) => set(child(lens(), 'optics_enabled'), { Bool: enabled });
	const focus = (distance) => set(child(lens(), 'focus_m'), { Float: distance });
	const channel = (id) => ({
		media,
		channel: children(child(node(media), 'channels')).find(
			(entry) => entry.decl_id === 'view/' + id
		).uuid
	});
	assert.equal(child(lens(), 'optics_enabled').data.param.value.Bool, false);
	await set(child(lens(), 'eye'), { Vec3: [0, 0, -10] });
	await set(child(lens(), 'target'), { Vec3: [0, 0, 0] });
	await set(child(lens(), 'fov'), { Float: 42 });
	await set(child(lens(), 'optics_amount'), { Float: 1 });
	await set(world('lighting', 'enabled'), { Bool: false });
	await set(world('meters_per_unit'), { Float: metersPerUnit });
	for (const end of ['top', 'bottom'])
		await set(world('background', end), { Color: [0.06, 0.06, 0.06, 1] });
	proof.cases.push(stage);

	const decode = (data) =>
		page.evaluate(async (data) => {
			const bitmap = await createImageBitmap(
				new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])
			);
			const canvas = document.createElement('canvas');
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			const ctx = canvas.getContext('2d');
			ctx.drawImage(bitmap, 0, 0);
			bitmap.close();
			const { width, height } = canvas;
			const { data: pixels } = ctx.getImageData(0, 0, width, height);
			const rgb = (x, y) => [...pixels.slice(4 * (y * width + x), 4 * (y * width + x) + 3)];
			const center = (x, y) => rgb(Math.floor(width * x), Math.floor(height * y));
			const edge = (lo, hi, axis) => {
				let sum = 0;
				const saturation = (p) =>
					Math.max(0, p[axis] - Math.max(p[(axis + 1) % 3], p[(axis + 2) % 3]));
				for (let y = Math.floor(height * 0.45); y < height * 0.55; y++) {
					for (let x = Math.floor(width * lo); x < width * hi; x++) {
						sum += (saturation(rgb(x, y)) - saturation(rgb(x - 1, y))) ** 2;
					}
				}
				return sum / (height * 0.1);
			};
			return {
				extent: [width, height],
				corner: center(0.06, 0.06),
				near: center(0.25, 0.5),
				far: center(0.71, 0.5),
				nearEdge: edge(0.13, 0.4, 0),
				farEdge: edge(0.58, 0.84, 2)
			};
		}, data);
	const close = (a, b, delta = 4) =>
		assert(
			a.every((value, i) => Math.abs(value - b[i]) <= delta),
			JSON.stringify({ a, b })
		);
	async function freeze(file, expected) {
		const source = await spatial();
		const result = await page.evaluate(
			(request) =>
				window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|freeze_frame', {
					request
				}),
			{ id: crypto.randomUUID(), media, guard: source.guard }
		);
		assert.equal(result.reviewView, 'color');
		assert.deepEqual(result.guides, source.guides);
		assert.deepEqual(
			result.guides.items.map(({ id }) => id),
			expected
		);
		assert.deepEqual(
			result.targets.map(({ id }) => id),
			expected
		);
		assert.deepEqual((await spatial()).guard, source.guard);
		const metrics = await decode(result.image);
		assert.deepEqual(metrics.extent, [extent.width, extent.height]);
		await writeFile(join(root, file + '.jpg'), Buffer.from(result.image, 'base64'));
		return metrics;
	}
	async function live(id, accepts) {
		const deadline = Date.now() + 12000;
		let result;
		do {
			const response = await fetch(base + '/api/ui/browser-preview', {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
				body: JSON.stringify({
					source: JSON.stringify({ kind: 'Channel', reference: channel(id) }),
					quality: 'high',
					refresh: true
				}),
				signal: AbortSignal.timeout(6000)
			});
			assert(response.ok, 'Preview request failed ' + response.status);
			if (response.status === 200) {
				const bytes = Buffer.from(await response.arrayBuffer());
				result = await decode(bytes.toString('base64'));
				if (accepts(result)) return result;
			}
			await delay(100);
		} while (Date.now() < deadline);
		assert.fail(JSON.stringify(result));
	}

	stage = 'freeze an environment-only view with the resolve off and on';
	const worldOff = await freeze('world-sharp', []);
	assert(worldOff.corner[0] > 45);
	await optics(true);
	const worldOn = await freeze('world-optics', []);
	close(worldOff.corner, worldOn.corner);
	proof.cases.push({ stage, off: worldOff.corner, on: worldOn.corner });

	stage = 'open the Previs and Sequence editors from the media row';
	const manager = page.locator('section[data-panel-id="media-manager"]');
	const row = manager.locator(`[data-tree-node-id="${node(media).node_id}"]`).first();
	const openView = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await row.getByRole('button', { name: 'Open ' + label, exact: true }).click();
	};
	await openView('Sequence Editor');
	await page
		.locator(
			`[data-panel-id="timeline"][data-editor-sequence="${child(node(media), 'timeline').uuid}"]`
		)
		.waitFor();
	await page.getByRole('button', { name: 'Add panel in this group' }).first().click();
	await page.getByRole('menuitem', { name: 'Media Editors', exact: true }).hover();
	assert.equal(await page.getByRole('menuitem', { name: '3D', exact: true }).count(), 0);
	const previsEditor = page.getByRole('menuitem', { name: 'Previs Editor', exact: true });
	const icon = await previsEditor.locator('img').getAttribute('src');
	assert.match(icon, /^data:image\/png;base64,/);
	assert.equal(await page.getByRole('menuitem', { name: '3D Editor', exact: true }).count(), 0);
	await previsEditor.click();
	const panelId = 'scene-editor:studio.previs:scene';
	await page.locator(`[data-panel-id="${panelId}"]`).waitFor();
	const tab = page.locator(`.gc-dv-tab[data-content-panel-id="${panelId}"]`);
	assert.equal(await tab.locator('img').getAttribute('src'), icon);
	await openView('Previs Editor');
	await page.locator(`[data-panel-id="${panelId}"]`).waitFor();
	for (const label of ['World', 'Scene tools', 'Frame', 'Animate']) {
		assert.equal(await row.getByRole('button', { name: 'Open ' + label, exact: true }).count(), 0);
	}
	proof.cases.push({ stage });

	stage = 'author near and far drawables alongside an empty transform';
	const review = (request) =>
		page.evaluate(
			({ media, request }) =>
				window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|media_proposal', {
					media,
					request
				}),
			{ media, request }
		);
	const { session, snapshot } = await review({ kind: 'begin' });
	const { changes } = manualScene(
		{
			id: 'Anchor',
			parts: [
				{
					label: 'Near',
					shape: 'box',
					position: [-1.65, 0, -5],
					size: [0.92, 1.35, 0.2],
					color: [0.97, 0.02, 0.03, 1]
				},
				{
					label: 'Far',
					shape: 'box',
					position: [3.65, 0, 3],
					size: [2.4, 3.5, 0.2],
					color: [0.02, 0.04, 0.97, 1]
				}
			]
		},
		snapshot,
		snapshot.timeline.fps
	);
	const settingsHandle = snapshot.items.find(({ root }) => root === 'settings').handle;
	const { review: draft } = await review({
		kind: 'preview',
		session,
		changes: changes.map((change) =>
			change.kind === 'create' && change.handle === 'entity1'
				? { ...change, parent: { handle: settingsHandle, fields: ['entities'] } }
				: change
		)
	});
	const inspected = await review({ kind: 'inspect', review: draft });
	assert(inspected.canApply, JSON.stringify(inspected.diff.diagnostics));
	assert.deepEqual(await review({ kind: 'apply', review: draft }), { applied: true });
	await refresh();
	const entity = (label) => children(entities()).find((row) => row.meta.label === label);
	const anchor = entity('Anchor');
	const near = { part: children(anchor).find((row) => row.meta.label === 'Near') };
	const far = {
		part: entity('Far'),
		surface: children(child(cfg(), 'surfaces')).find((row) => row.meta.label === 'Far')
	};
	let order = [near.part.uuid, far.part.uuid];
	await optics(false);
	const direct = await freeze('parts-sharp', order);
	assert(
		direct.near[0] > 200 && direct.far[2] > 200 && direct.nearEdge > 4000 && direct.farEdge > 4000,
		JSON.stringify(direct)
	);
	const initial = await spatial();
	assert.equal(initial.graph.find(({ id }) => id === anchor.uuid).drawable, false);
	assert.equal(initial.graph.find(({ id }) => id === near.part.uuid).parent, anchor.uuid);
	assert.equal(initial.nodeHierarchy, true);
	const tree = page.getByRole('tree', { name: 'Scene objects' });
	const nearRow = tree.locator(`[data-tree-node-id="${near.part.node_id}"]`);
	await nearRow.waitFor();
	assert.equal(await nearRow.getAttribute('aria-level'), '2');
	assert.equal(await page.getByLabel('Scene hierarchy').count(), 0);
	const depthReady = ({ near, far }) => near[0] > 232 && far[0] > near[0] + 4 && far[0] <= 254;
	const directDepth = await live('depth', depthReady);
	proof.cases.push({ stage, direct, depth: directDepth });

	stage = 'move the physical focus plane and compare live and frozen Color';
	await optics(true);
	await set(child(lens(), 'optics_amount'), { Float: 0 });
	assert.deepEqual(await freeze('zero-amount', order), direct);
	await set(child(lens(), 'optics_amount'), { Float: 1 });
	await focus(farDistance);
	const farFocus = await freeze('focus-far', order);
	assert(
		farFocus.nearEdge < direct.nearEdge * 0.75 && farFocus.farEdge > direct.farEdge * 0.85,
		JSON.stringify({ direct, farFocus })
	);
	const liveFar = await live(
		'color',
		(sample) => sample.nearEdge < direct.nearEdge * 0.8 && sample.farEdge > direct.farEdge * 0.8
	);
	close(liveFar.near, farFocus.near, 12);
	close(liveFar.far, farFocus.far, 12);
	const resolvedDepth = await live('depth', depthReady);
	close(resolvedDepth.near, directDepth.near, 1);
	close(resolvedDepth.far, directDepth.far, 1);
	await focus(nearDistance);
	const nearFocus = await freeze('focus-near', order);
	assert(
		nearFocus.nearEdge > direct.nearEdge * 0.85 && nearFocus.farEdge < direct.farEdge * 0.75,
		JSON.stringify({ direct, nearFocus })
	);
	proof.cases.push({ stage, nearFocus, farFocus, liveFar });

	stage = 'reorder native rows and keep each guide tied to its rendered bounds';
	const originalGuides = new Map((await spatial()).guides.items.map((item) => [item.id, item]));
	await intent({
		kind: 'moveNode',
		node: node(far.part.uuid).node_id,
		new_parent: entities().node_id,
		new_prev_sibling: null
	});
	await refresh();
	order = [far.part.uuid, near.part.uuid];
	const reordered = await freeze('reordered', order);
	assert.deepEqual(reordered, nearFocus);
	for (const item of (await spatial()).guides.items)
		assert.deepEqual(item, originalGuides.get(item.id));
	const outlinerOrder = await tree
		.getByRole('treeitem')
		.evaluateAll((rows) => rows.map((row) => Number(row.getAttribute('data-tree-node-id'))));
	const ids = [far.part.node_id, anchor.node_id, near.part.node_id];
	assert.deepEqual(
		outlinerOrder.filter((id) => ids.includes(id)),
		ids
	);
	proof.cases.push({ stage, orderedIds: order });

	stage = 'omit a disabled part and a hidden surface from the rendered rows';
	await intent({
		kind: 'patchMeta',
		node: node(near.part.uuid).node_id,
		patch: { enabled: false }
	});
	const disabled = await freeze('disabled', [far.part.uuid]);
	close(disabled.near, worldOn.corner);
	assert(disabled.far[2] > 200);
	await set(child(node(far.surface.uuid), 'visible'), { Bool: false });
	const worldAgain = await freeze('hidden', []);
	assert.deepEqual(worldAgain, worldOn);
	proof.cases.push({ stage, disabled, worldAgain });

	stage = 'reopen with the same optics setting, row order and guide identities';
	await intent({ kind: 'patchMeta', node: node(near.part.uuid).node_id, patch: { enabled: true } });
	await set(child(node(far.surface.uuid), 'visible'), { Bool: true });
	const authored = join(root, 'Optics and draw order.mapgyver');
	assert((await post('project-save', { path: authored })).ok);
	await post('project-new', {});
	assert.equal((await post('project-load', { path: authored })).path, authored);
	await refresh();
	assert.deepEqual(cameraIdentity(host, media), originalCamera);
	assert.equal(child(lens(), 'optics_enabled').data.param.value.Bool, true);
	assert.equal(child(lens(), 'focus_m').data.param.value.Float, nearDistance);
	assert.deepEqual(await freeze('reopened', order), reordered);
	proof.cases.push(stage);

	await host.verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
	await page.screenshot({ path: join(root, 'failed.png') }).catch(() => {});
	await writeFile(
		join(root, 'failure.log'),
		stage + '\n' + errors.join('\n') + '\n' + native.log()
	);
	throw new Error(stage, { cause: error });
} finally {
	await native.close();
}
