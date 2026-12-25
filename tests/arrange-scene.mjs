import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
import { action } from '../scene/stage/actions.ts';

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
let stage = 'create a manual assembly';

async function until(test) {
	const deadline = Date.now() + 10000;
	do {
		await refresh();
		if (await test()) return;
		await delay(80);
	} while (Date.now() < deadline);
	assert.fail('Timed out during ' + stage);
}

const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const value = (row, key) => child(node(row.uuid), key).data.param.value;
const position = (row) => value(row, 'position').Vec3;
async function add(parent, nodeType, label) {
	await intent({
		kind: 'createUserItem',
		parent: parent.node_id,
		node_type: nodeType,
		label,
		initial_params: []
	});
	await refresh();
	return children(node(parent.uuid)).find((item) => !parent.children?.includes(item.node_id));
}

try {
	const token = await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Arrange scene'
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = child(child(media(), 'parameters'), 'extension_settings');
	const entities = child(settings, 'entities');
	const make = async (label, coordinates, parent) => {
		const row = await add(node(entities.uuid), 'golden.extension.row', label);
		await set(child(row, 'position'), { Vec3: coordinates });
		if (parent) await set(child(row, 'parent'), { Reference: { uuid: parent.uuid } });
		return row;
	};
	const carrier = await make('Carrier', [0, 0, 0]);
	await set(child(carrier, 'rotation'), { Vec3: [0, 0, 90] });
	await set(child(carrier, 'scale'), { Float: 2 });
	const left = await make('Left', [0, 0, 1], carrier);
	const middle = await make('Middle', [3, 7, 2], carrier);
	const right = await make('Right', [10, -1, 3], carrier);
	const leaf = await make('Leaf', [1, 0, 0], middle);
	const timeline = child(media(), 'timeline');
	const layer = await add(timeline, 'golden.timeline.clips', 'Motion');
	const clip = await add(layer, 'golden.timeline.clip', 'Traverse');
	const tracks = () => child(child(node(clip.uuid), 'extension_settings'), 'tracks');
	const track = await add(tracks(), 'golden.extension.row', 'Root translation');
	await set(child(track, 'target'), { Reference: { uuid: carrier.uuid } });
	await set(child(track, 'property'), { Str: 'position' });
	await set(child(track, 'channel'), { Enum: 'vector' });
	await set(child(track, 'unit'), { Enum: 'm' });
	await set(child(track, 'interpolation'), { Enum: 'linear' });
	await set(child(track, 'to_vector'), { Vec3: [10, 0, 0] });
	await refresh();
	const curve = child(node(track.uuid), 'progress');
	const curveKeys = () =>
		children(node(curve.uuid))
			.filter(({ node_type }) => node_type === 'animation_curve_key')
			.map(({ uuid }) => uuid);
	const originalKeys = curveKeys();
	assert.equal(originalKeys.length, 2);
	const verifyMotion = () => {
		assert.deepEqual(
			children(tracks()).map(({ uuid }) => uuid),
			[track.uuid]
		);
		assert.equal(value(track, 'target').Reference.uuid, carrier.uuid);
		assert.deepEqual(curveKeys(), originalKeys);
		assert.deepEqual(position(leaf), [1, 0, 0]);
		for (const sibling of [left, middle, right]) {
			assert.equal(value(sibling, 'parent').Reference.uuid, carrier.uuid);
		}
	};
	const manager = page.locator('section[data-panel-id="media-manager"]');
	const selector = (id) => '[data-tree-node-id="' + id + '"]';
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await manager
			.locator(selector(media().node_id))
			.first()
			.getByRole('button', { name: label, exact: true })
			.click();
	};
	await open('Open 3D Editor');
	await open('Open Scene tools');
	const editor = page.locator('[data-panel-id="scene-editor"]');
	const outliner = (row) => editor.locator('[role="treeitem"]' + selector(node(row.uuid).node_id));
	const select = async (...rows) => {
		for (const [index, row] of rows.entries()) {
			await outliner(row)
				.locator('.outliner-item-label')
				.click({
					modifiers: index ? ['ControlOrMeta'] : []
				});
			assert.equal(await outliner(row).getAttribute('aria-selected'), 'true');
		}
	};
	const tool = (label) => page.getByRole('button', { name: label, exact: true });
	const review = async (label) => {
		await tool(label).click();
		const dialog = page.getByRole('dialog', { name: label });
		await dialog.getByRole('button', { name: 'Apply changes' }).waitFor();
		return dialog;
	};
	const apply = async (dialog) => {
		await dialog.getByRole('button', { name: 'Apply changes' }).click();
		await dialog.waitFor({ state: 'hidden' });
	};
	const positions = () => [left, middle, right].map(position);
	const initial = [
		[0, 0, 1],
		[3, 7, 2],
		[10, -1, 3]
	];

	stage = 'review, discard and apply local alignment';
	await select(left, middle, right);
	let dialog = await review('Align Y');
	await refresh();
	assert.deepEqual(positions(), initial);
	await dialog.getByRole('button', { name: 'Discard' }).click();
	await dialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.deepEqual(positions(), initial);
	await apply(await review('Align Y'));
	const aligned = [
		[0, 0, 1],
		[3, 0, 2],
		[10, 0, 3]
	];
	await until(() => position(middle)[1] === 0);
	assert.deepEqual(positions(), aligned);
	await intent({ kind: 'undo' });
	await until(() => position(middle)[1] === 7);
	assert.deepEqual(positions(), initial);
	await intent({ kind: 'redo' });
	await until(() => position(middle)[1] === 0);
	assert.deepEqual(positions(), aligned);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'distribute between extrema in reverse selection order';
	await select(right, middle, left);
	await apply(await review('Distribute X'));
	await until(() => position(middle)[0] === 5);
	assert.deepEqual(positions(), [
		[0, 0, 1],
		[5, 0, 2],
		[10, 0, 3]
	]);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'mirror local pivot positions about a selected sibling';
	await select(middle, right, left);
	await apply(await review('Mirror positions on Z'));
	const arranged = [
		[0, 0, 3],
		[5, 0, 2],
		[10, 0, 1]
	];
	await until(() => position(right)[2] === 1);
	assert.deepEqual(positions(), arranged);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'reject a selection across attachment parents';
	await select(left, leaf);
	await tool('Align X').click();
	await page
		.getByText('The extension action did not return a valid result.', { exact: false })
		.waitFor();
	await refresh();
	assert.deepEqual(positions(), arranged);
	verifyMotion();
	proof.cases.push(stage);

	stage = 'save and reopen arranged siblings with the original root motion';
	const project = join(root, 'Arrangement.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => node(leaf.uuid) && node(track.uuid));
	assert.deepEqual(positions(), arranged);
	verifyMotion();
	await open('Open 3D Editor');
	const frame = editor.getByLabel('Scene frame');
	await frame.press('Home');
	const sample = () => edit('spatialScene', { media: media().node_id });
	const start = await sample();
	assert.equal(start.motion.links.length, 1);
	await frame.press('ArrowRight');
	let step;
	await until(async () => {
		step = await sample();
		return Number(step.at) > Number(start.at);
	});
	const origin = (scene, row) => scene.graph.find(({ id }) => id === row.uuid).origin;
	const shift = origin(step, carrier).map((value, axis) => value - origin(start, carrier)[axis]);
	assert(shift[0] > 0);
	for (const row of [left, middle, leaf, right]) {
		const before = origin(start, row);
		for (const [axis, coordinate] of origin(step, row).entries()) {
			assert(Math.abs(coordinate - before[axis] - shift[axis]) < 1e-8);
		}
	}
	verifyMotion();
	proof.cases.push(stage);

	const scope = (request, selected = []) =>
		page.evaluate(
			(payload) =>
				window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|media_proposal', payload),
			{ media: reference.media, request, selected }
		);
	const referenceTo = (row, field) => value(row, field).Reference.uuid;
	const pins = async (...rows) => {
		const { graph } = await sample();
		return rows.map((row) => graph.find(({ id }) => id === row.uuid).pin);
	};
	const coincide = async (socket, part) => {
		const [a, b] = await pins(socket, part);
		assert(a.every((value, axis) => Math.abs(value - b[axis]) < 1e-8));
	};
	const frames = () =>
		children(node(entities.uuid)).filter(
			(row) => child(row, 'socket_frame')?.data.param.value.Bool
		);

	stage = 'create a socket at the owner pivot in a reviewed edit';
	await set(child(node(carrier.uuid), 'pivot'), { Vec3: [1, 0, 0] });
	const part = await make('Payload', [-2, 1, 0]);
	await set(child(part, 'pivot'), { Vec3: [0.5, 0, 0] });
	await set(child(part, 'scale'), { Float: 1.5 });
	await set(child(part, 'rotation'), { Vec3: [25, 0, 0] });
	const payloadLeaf = await make('Payload tip', [0, 1, 0], part);
	await open('Open Scene tools');
	await select(carrier);
	const addSocket = await review('Add socket');
	await refresh();
	assert.equal(frames().length, 0);
	await apply(addSocket);
	await until(() => frames().length === 1);
	const [socket] = frames();
	assert.equal(referenceTo(socket, 'parent'), carrier.uuid);
	assert.deepEqual(position(socket), [1, 0, 0]);
	await coincide(socket, carrier);
	proof.cases.push(stage);

	stage = 'attach the payload and preserve its own pivot and child';
	await select(socket, part);
	const attach = await review('Attach to socket');
	await refresh();
	assert.deepEqual(position(part), [-2, 1, 0]);
	await apply(attach);
	await until(() => referenceTo(part, 'parent') === socket.uuid);
	assert.deepEqual(position(part), [0, 0, 0]);
	assert.deepEqual(value(part, 'rotation').Vec3, [0, 0, 0]);
	assert.deepEqual(value(part, 'pivot').Vec3, [0.5, 0, 0]);
	assert.equal(value(part, 'scale').Float, 1.5);
	assert.equal(referenceTo(payloadLeaf, 'parent'), part.uuid);
	await coincide(socket, part);
	await intent({ kind: 'undo' });
	await until(() => position(part)[0] === -2);
	assert.deepEqual(value(part, 'rotation').Vec3, [25, 0, 0]);
	await intent({ kind: 'redo' });
	await until(() => referenceTo(part, 'parent') === socket.uuid);
	const [, before] = await pins(socket, payloadLeaf);
	await set(child(node(socket.uuid), 'rotation'), { Vec3: [0, 0, 90] });
	await set(child(node(socket.uuid), 'position'), { Vec3: [3, 0, 0] });
	await until(() => position(socket)[0] === 3);
	await coincide(socket, part);
	const [, after] = await pins(socket, payloadLeaf);
	assert(Math.hypot(...after.map((value, axis) => value - before[axis])) > 1);
	assert.deepEqual(position(part), [0, 0, 0]);
	assert.deepEqual(
		children(tracks()).map(({ uuid }) => uuid),
		[track.uuid]
	);
	proof.cases.push(stage);

	stage = 'reject a cyclic socket attachment';
	await select(socket, carrier);
	await tool('Attach to socket').click();
	await page
		.getByText('The extension action did not return a valid result.', { exact: false })
		.waitFor();
	await refresh();
	assert.equal(referenceTo(socket, 'parent'), carrier.uuid);
	await coincide(socket, part);
	proof.cases.push(stage);

	stage = 'materialize a frame from an existing socket record';
	const socketRows = child(node(settings.uuid), 'sockets');
	const record = await add(socketRows, 'golden.extension.row', 'Recipe mount');
	await set(child(record, 'owner'), { Reference: { uuid: carrier.uuid } });
	await set(child(record, 'position'), { Vec3: [1, 2, 3] });
	await set(child(record, 'rotation'), { Vec3: [0, 35, 0] });
	const capture = await scope({ kind: 'begin' }, [record.uuid]);
	const proposal = action({ id: 'add-socket', input: capture.snapshot });
	const { review: receipt } = await scope({
		kind: 'preview',
		session: capture.session,
		changes: proposal.changes
	});
	assert((await scope({ kind: 'inspect', review: receipt })).canApply);
	assert((await scope({ kind: 'apply', review: receipt })).applied);
	await until(() => frames().length === 2);
	const materialized = frames().find((row) => row.uuid !== socket.uuid);
	assert.deepEqual(position(materialized), [1, 2, 3]);
	assert.deepEqual(value(materialized, 'rotation').Vec3, [0, 35, 0]);
	assert.equal(referenceTo(materialized, 'parent'), carrier.uuid);
	assert.equal(referenceTo(record, 'owner'), carrier.uuid);
	proof.cases.push(stage);

	stage = 'duplicate a socket subtree and reopen its live attachments';
	await outliner(socket).locator('.outliner-item-label').click();
	await editor.getByRole('button', { name: 'Duplicate subtree', exact: true }).click();
	await until(() => frames().length === 3);
	const copy = frames().find((row) => row.uuid !== socket.uuid && row.uuid !== materialized.uuid);
	const copyPart = children(node(entities.uuid)).find(
		(row) => referenceTo(row, 'parent') === copy.uuid
	);
	assert(copyPart);
	assert.equal(referenceTo(copy, 'parent'), carrier.uuid);
	await coincide(copy, copyPart);
	const withSockets = join(root, 'Socket assemblies.mapgyver');
	assert((await post('project-save', { path: withSockets })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: withSockets })).path, withSockets);
	await until(() => node(copyPart.uuid) && node(part.uuid));
	assert.equal(referenceTo(copyPart, 'parent'), copy.uuid);
	assert.equal(value(copy, 'socket_frame').Bool, true);
	assert.equal(referenceTo(part, 'parent'), socket.uuid);
	await set(child(node(copy.uuid), 'position'), { Vec3: [4, 0, 0] });
	await until(() => position(copy)[0] === 4);
	await coincide(copy, copyPart);
	await coincide(socket, part);
	assert.deepEqual(position(socket), [3, 0, 0]);
	assert.deepEqual(
		children(tracks()).map(({ uuid }) => uuid),
		[track.uuid]
	);
	proof.cases.push(stage);

	stage = 'detach a socket payload while keeping its current world pose';
	await open('Open 3D Editor');
	await outliner(copyPart).locator('.outliner-item-label').click();
	const savedPose = await pins(copyPart);
	await editor.getByLabel('Attachment parent').selectOption('');
	await editor.getByRole('button', { name: 'Keep world pose here', exact: true }).click();
	await until(
		async () => (await sample()).graph.find(({ id }) => id === copyPart.uuid).parent === null
	);
	const [detached] = await pins(copyPart);
	assert(detached.every((value, axis) => Math.abs(value - savedPose[0][axis]) < 1e-8));
	await intent({ kind: 'undo' });
	await until(() => referenceTo(copyPart, 'parent') === copy.uuid);
	await coincide(copy, copyPart);
	proof.cases.push(stage);

	const sceneRows = (id) => children(child(node(settings.uuid), id));
	const byName = (id, label) => sceneRows(id).find((row) => row.meta.label === label);
	const descendants = (parent) =>
		sceneRows('entities').filter((row) => referenceTo(row, 'parent') === parent.uuid);
	const ownedSurface = (owner) =>
		sceneRows('surfaces').find((row) => referenceTo(row, 'entity') === owner.uuid);
	const close = (point, expected) => {
		assert(
			Math.hypot(...point.map((v, axis) => v - expected[axis])) < 1e-8,
			JSON.stringify({ point, expected })
		);
	};
	const checkSegment = (scene, segment, a, b) => {
		const pose = scene.graph.find(({ id }) => id === segment.uuid);
		const guide = scene.guides.items.find(({ id }) => id === segment.uuid);
		const [x, y, z, w] = pose.rotation;
		const forward = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
		const ends = [-1, 1].map((sign) =>
			guide.center.map((v, axis) => v + sign * forward[axis] * guide.size[2] * 0.5)
		);
		close(ends[0], scene.graph.find(({ id }) => id === a.uuid).pin);
		close(ends[1], scene.graph.find(({ id }) => id === b.uuid).pin);
	};

	stage = 'review an exact beam between two pivots under a scaled parent';
	const a = await make('Path A', [0, 0, 0], carrier);
	const b = await make('Path B', [0, 3, 0], carrier);
	const c = await make('Path C', [1, 4, -2], carrier);
	await open('Open Scene tools');
	await select(a, b);
	const beamReview = await review('Sweep through pivots');
	await refresh();
	assert.equal(byName('entities', 'Beam'), undefined);
	await apply(beamReview);
	await until(() => byName('entities', 'Beam'));
	const beam = byName('entities', 'Beam');
	const [span] = descendants(beam);
	assert.equal(referenceTo(beam, 'parent'), carrier.uuid);
	assert.deepEqual(value(ownedSurface(span), 'dimensions').Vec3, [0.18, 0.18, 3]);
	checkSegment(await sample(), span, a, b);
	proof.cases.push(stage);

	stage = 'reject coincident pivots without creating an assembly';
	const colocated = await make('Coincident', [0, 0, 0], carrier);
	const beforeInvalid = sceneRows('entities').length;
	await select(a, colocated);
	await tool('Sweep through pivots').click();
	await page
		.getByText('The extension action did not return a valid result.', { exact: false })
		.waitFor();
	await refresh();
	assert.equal(sceneRows('entities').length, beforeInvalid);
	proof.cases.push(stage);

	stage = 'sweep a bent path in selection order with editable spans and an elbow';
	await select(c, a, b);
	await apply(await review('Sweep through pivots'));
	await until(() => byName('entities', 'Sweep assembly'));
	const sweep = byName('entities', 'Sweep assembly');
	const segments = descendants(sweep);
	const segmentA = segments.find((row) => value(row, 'key').Str.endsWith('/span-1'));
	const segmentB = segments.find((row) => value(row, 'key').Str.endsWith('/span-2'));
	const elbow = segments.find((row) => value(row, 'key').Str.endsWith('/elbow-1'));
	assert.equal(segments.length, 3);
	checkSegment(await sample(), segmentA, c, a);
	checkSegment(await sample(), segmentB, a, b);
	await coincide(elbow, a);
	const [surfaceA, surfaceB, elbowSurface] = [segmentA, segmentB, elbow].map(ownedSurface);
	assert.equal(referenceTo(surfaceA, 'geometry'), referenceTo(surfaceB, 'geometry'));
	assert.equal(referenceTo(surfaceA, 'material'), referenceTo(elbowSurface, 'material'));
	assert.equal(value(node(referenceTo(elbowSurface, 'geometry')), 'shape').Enum, 'sphere');
	proof.cases.push(stage);

	stage = 'repeat a typed surface at ordered pivots using shared geometry and paint';
	await apply(await review('Add box'));
	await until(() => byName('entities', 'Box'));
	const prototype = byName('entities', 'Box');
	const originalSurface = ownedSurface(prototype);
	const profile = referenceTo(originalSurface, 'geometry');
	const paint = referenceTo(originalSurface, 'material');
	await set(child(prototype, 'parent'), { Reference: { uuid: carrier.uuid } });
	await set(child(prototype, 'scale'), { Float: 1.3 });
	await set(child(prototype, 'pivot'), { Vec3: [0.25, 0, 0] });
	await set(child(prototype, 'rotation'), { Vec3: [15, 20, 30] });
	await set(child(node(profile), 'shape'), { Enum: 'capsule' });
	await set(child(originalSurface, 'dimensions'), { Vec3: [1, 3, 1] });
	await select(prototype, b, c, a);
	await apply(await review('Repeat surface at pivots'));
	await until(() => byName('entities', 'Repeat assembly'));
	const repetition = byName('entities', 'Repeat assembly');
	const group = byName('groups', 'Repeated surfaces');
	const repeats = descendants(repetition).sort((a, b) => a.meta.label.localeCompare(b.meta.label));
	const verifyRepeats = async () => {
		assert.equal(referenceTo(repetition, 'parent'), carrier.uuid);
		assert.equal(referenceTo(group, 'prototype'), prototype.uuid);
		assert.deepEqual(
			children(child(node(group.uuid), 'members')).map((row) => referenceTo(row, 'entity')),
			repeats.map(({ uuid }) => uuid)
		);
		assert.deepEqual(
			children(child(node(group.uuid), 'points')).map((row) => position(row)),
			[
				[0, 0, 0],
				[1, 1, -2],
				[0, -3, 0]
			]
		);
		for (const [i, marker] of [b, c, a].entries()) {
			const part = repeats[i];
			const surface = ownedSurface(part);
			assert.equal(referenceTo(surface, 'geometry'), profile);
			assert.equal(referenceTo(surface, 'material'), paint);
			assert.equal(value(part, 'scale').Float, 1.3);
			assert.deepEqual(value(part, 'rotation').Vec3, [15, 20, 30]);
			assert.deepEqual(value(part, 'pivot').Vec3, [0.25, 0, 0]);
			await coincide(part, marker);
		}
	};
	await verifyRepeats();
	proof.cases.push(stage);

	stage = 'undo and redo the repeat atomically, then size a copy independently';
	await intent({ kind: 'undo' });
	await until(() => !node(repetition.uuid) && !node(group.uuid));
	assert(repeats.every((row) => !node(row.uuid)));
	assert(node(prototype.uuid) && node(profile) && node(paint));
	await intent({ kind: 'redo' });
	await until(() => repeats.every((row) => node(row.uuid)));
	await verifyRepeats();
	const resized = ownedSurface(repeats[0]);
	await set(child(resized, 'dimensions'), { Vec3: [1, 2, 1] });
	await refresh();
	assert.deepEqual(value(resized, 'dimensions').Vec3, [1, 2, 1]);
	assert.deepEqual(value(originalSurface, 'dimensions').Vec3, [1, 3, 1]);
	assert.deepEqual(value(ownedSurface(repeats[1]), 'dimensions').Vec3, [1, 3, 1]);
	proof.cases.push(stage);

	stage = 'render a sweep span from the active package';
	const sweepCenter = (await sample()).guides.items.find(({ id }) => id === segmentA.uuid).center;
	const camera = child(node(settings.uuid), 'camera');
	await set(child(camera, 'eye'), {
		Vec3: [sweepCenter[0], sweepCenter[1] + 2, sweepCenter[2] - 4]
	});
	await set(child(camera, 'target'), { Vec3: sweepCenter });
	await set(child(node(referenceTo(surfaceA, 'material')), 'color'), {
		Color: [0.02, 0.95, 0.03, 1]
	});
	const colors = children(child(media(), 'channels'));
	const color = {
		media: media().uuid,
		channel: colors.find(({ decl_id }) => decl_id === 'view/color').uuid
	};
	let pixel;
	await until(async () => {
		const response = await fetch(native.base + '/api/ui/browser-preview', {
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
		if (response.status !== 200) return false;
		const jpeg = Buffer.from(await response.arrayBuffer());
		pixel = await page.evaluate(async (data) => {
			const image = await createImageBitmap(
				new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
			);
			const context = document.createElement('canvas').getContext('2d');
			context.drawImage(image, -Math.floor(image.width / 2), -Math.floor(image.height / 2));
			image.close();
			return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
		}, jpeg.toString('base64'));
		if (pixel[1] <= Math.max(pixel[0], pixel[2]) + 35) return false;
		await writeFile(join(root, 'sweep.jpg'), jpeg);
		return true;
	});
	proof.cases.push({ stage, pixel });

	stage = 'inherit root motion and reopen the construction with its original keys';
	await frame.press('Home');
	let rest;
	await until(async () => {
		rest = await sample();
		return Number(rest.at) === 0;
	});
	await frame.press('PageUp');
	let drawn;
	let motion;
	await until(async () => {
		drawn = await sample();
		motion = origin(drawn, carrier).map((value, i) => value - origin(rest, carrier)[i]);
		return Number(drawn.at) > 0 && Math.hypot(...motion) > 0.01;
	});
	for (const row of [beam, span, sweep, ...segments, repetition, ...repeats]) {
		close(
			origin(drawn, row).map((value, i) => value - origin(rest, row)[i]),
			motion
		);
	}
	verifyMotion();
	const constructionProject = join(root, 'Construction.mapgyver');
	assert((await post('project-save', { path: constructionProject })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal(
		(await post('project-load', { path: constructionProject })).path,
		constructionProject
	);
	await until(() => node(span.uuid) && node(group.uuid));
	await verifyRepeats();
	verifyMotion();
	checkSegment(await sample(), span, a, b);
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
