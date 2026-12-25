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
const editor = page.locator('[data-panel-id="scene-editor"]');
const playhead = editor.getByRole('slider', { name: 'Scene frame' });
let reference;
let stage;

const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const media = () => node(reference.media);
const settings = () => child(child(media(), 'parameters'), 'extension_settings');
const camera = () => child(settings(), 'camera');
const world = () => child(settings(), 'world');
const timeline = () => child(media(), 'timeline');
const rows = (name) => children(child(settings(), name));
const value = (row, key) => child(node(row.uuid), key).data.param.value;
const put = (row, key, next) => set(child(node(row.uuid), key), next);
const pose = (frame, row) => frame.graph.find(({ id }) => id === row.uuid);
const close = (a, b) => {
	assert.equal(a.length, b.length);
	assert(
		a.every((value, i) => Math.abs(value - b[i]) < 0.0001),
		JSON.stringify({ a, b })
	);
};
const relative = (a, b) => a.map((value, i) => value - b[i]);
const distance = (a, b) => Math.hypot(...relative(a, b));
const orientation = (a, b) => Math.abs(a.reduce((dot, item, i) => dot + item * b[i], 0));
function product([x, y, z, w], [a, b, c, d]) {
	return [
		w * a + x * d + y * c - z * b,
		w * b - x * c + y * d + z * a,
		w * c + x * b - y * a + z * d,
		w * d - x * a - y * b - z * c
	];
}
const inverse = ([x, y, z, w]) => [-x, -y, -z, w];
const rotationIn = (frame, row, parent) =>
	product(inverse(pose(frame, parent).rotation), pose(frame, row).rotation);

async function until(test) {
	const deadline = Date.now() + 15000;
	do {
		await refresh();
		const result = await test();
		if (result) return result;
		await delay(80);
	} while (Date.now() < deadline);
	assert.fail('Timed out during ' + stage);
}

async function open(label) {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	await page
		.locator(`section[data-panel-id="media-manager"] [data-tree-node-id="${media().node_id}"]`)
		.first()
		.getByRole('button', { name: 'Open ' + label, exact: true })
		.click();
}

async function apply(label) {
	const dialog = page.getByRole('dialog', { name: label, exact: true });
	const error = page.locator('[aria-label="Proposal tools"]').getByRole('alert');
	await page.getByRole('button', { name: label, exact: true }).click();
	await dialog.or(error).first().waitFor({ timeout: 45000 });
	if (await error.isVisible()) assert.fail(label + ' · ' + (await error.innerText()));
	const button = dialog.getByRole('button', { name: 'Apply changes' });
	assert(await button.isEnabled(), await dialog.innerText());
	await button.click();
	await dialog.waitFor({ state: 'hidden' });
	await refresh();
}

async function select(...parts) {
	for (const [index, part] of parts.entries()) {
		const row = editor.locator(`[role="treeitem"][data-tree-node-id="${node(part.uuid).node_id}"]`);
		await row.locator('.outliner-item-label').click({ modifiers: index ? ['ControlOrMeta'] : [] });
		assert.equal(await row.getAttribute('aria-selected'), 'true');
	}
}

async function at(frame) {
	const sample = () => edit('spatialScene', { media: media().node_id });
	const matches = (pose) => Math.abs(Number(pose.at) - (frame * 1e9) / fps) <= 1;
	const current = await sample();
	if (matches(current)) return current;
	await playhead.fill(String(frame));
	return until(async () => {
		const result = await sample();
		return matches(result) && result;
	});
}

async function create(label, eye, aim) {
	({ reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label
	}));
	await refresh();
	await put(timeline(), 'fps', { Int: fps });
	await put(timeline(), 'duration_ms', { Float: 2000 });
	await put(camera(), 'eye', { Vec3: eye });
	await put(camera(), 'target', { Vec3: aim });
	await put(camera(), 'fov', { Float: 47 });
	await put(child(world(), 'lighting'), 'enabled', { Bool: false });
	await edit('edit', {
		kind: 'ConfigureMediaResolution',
		media: reference.media,
		size: { kind: 'Fixed', extent: { width: 640, height: 360 } }
	});
	await open('3D Editor');
	await open('World');
	await apply('Clear environment');
	await open('Scene tools');
}

async function part(label, { parent, position, dimensions, shape, color, pivot, rotation } = {}) {
	const before = new Set(rows('entities').map(({ uuid }) => uuid));
	await apply(dimensions ? 'Add box' : 'Add transform');
	const entity = await until(() => rows('entities').find(({ uuid }) => !before.has(uuid)));
	await intent({ kind: 'patchMeta', node: entity.node_id, patch: { label } });
	if (parent) await put(entity, 'parent', { Reference: { uuid: parent.uuid } });
	if (position) await put(entity, 'position', { Vec3: position });
	if (pivot) await put(entity, 'pivot', { Vec3: pivot });
	if (rotation) await put(entity, 'rotation', { Vec3: rotation });
	if (dimensions) {
		const surface = rows('surfaces').find(
			(row) => value(row, 'entity').Reference.uuid === entity.uuid
		);
		await put(surface, 'dimensions', { Vec3: dimensions });
		if (shape) {
			const geometry = node(value(surface, 'geometry').Reference.uuid);
			await put(geometry, 'shape', { Enum: shape });
		}
		if (color) {
			await put(node(value(surface, 'material').Reference.uuid), 'color', { Color: color });
		}
	}
	await refresh();
	assert.equal(node(entity.uuid).meta.label, label);
	return entity;
}

function tracks() {
	return children(timeline())
		.filter(({ node_type }) => node_type === 'golden.timeline.clips')
		.flatMap((layer) =>
			children(layer).filter(({ node_type }) => node_type === 'golden.timeline.clip')
		)
		.flatMap((clip) => children(child(child(clip, 'extension_settings'), 'tracks')));
}

function motionOwners(expected) {
	const local = tracks().filter((track) => value(track, 'role').Enum === 'row');
	assert.deepEqual(
		new Set(local.map((track) => value(track, 'target').Reference.uuid)),
		new Set(expected.map(({ uuid }) => uuid))
	);
	for (const track of local) {
		assert.equal(value(track, 'property').Str, 'rotation');
		assert.equal(value(track, 'channel').Enum, 'rotation');
		assert.equal(
			children(child(track, 'progress')).filter(
				({ node_type }) => node_type === 'animation_curve_key'
			).length,
			2
		);
	}
	return local;
}

async function freeze(file, frame) {
	const sample = await at(frame);
	const frozen = await page.evaluate(
		(request) =>
			window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|freeze_frame', { request }),
		{ id: crypto.randomUUID(), media: reference.media, guard: sample.guard }
	);
	close(frozen.guides.eye, sample.guides.eye);
	const coverage = await page.evaluate(async (data) => {
		const binary = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		const image = await createImageBitmap(new Blob([binary]));
		const canvas = document.createElement('canvas');
		canvas.width = image.width;
		canvas.height = image.height;
		const context = canvas.getContext('2d');
		context.drawImage(image, 0, 0);
		const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
		let painted = 0;
		for (let i = 3; i < pixels.length; i += 4) {
			if (pixels[i] > 200 && Math.max(pixels[i - 1], pixels[i - 2], pixels[i - 3]) > 50) painted++;
		}
		return { width: image.width, height: image.height, painted };
	}, frozen.image);
	assert.deepEqual([coverage.width, coverage.height], [640, 360]);
	assert(coverage.painted > 1000 && coverage.painted < 200000, JSON.stringify(coverage));
	await writeFile(join(root, file + '.png'), Buffer.from(frozen.image, 'base64'));
	return { frame, image: file + '.png', paintedPixels: coverage.painted };
}

async function reopen(title) {
	const project = join(root, title + '.mapgyver');
	const before = tracks().map(({ uuid }) => uuid);
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => media());
	assert.deepEqual(
		tracks().map(({ uuid }) => uuid),
		before
	);
	await open('3D Editor');
	return title + '.mapgyver';
}

const worldClear = () => {
	for (const key of ['ground', 'fog', 'grid', 'background']) {
		assert.equal(value(child(world(), key), 'enabled').Bool, false, key);
	}
	assert.equal(value(world(), 'horizon').Bool, false);
};
const palette = {
	blue: [0.12, 0.33, 0.65, 1],
	silver: [0.48, 0.56, 0.66, 1],
	gold: [0.95, 0.45, 0.08, 1],
	green: [0.15, 0.47, 0.26, 1],
	pale: [0.5, 0.72, 0.32, 1],
	red: [0.63, 0.15, 0.14, 1],
	stone: [0.71, 0.59, 0.42, 1],
	slate: [0.23, 0.32, 0.39, 1]
};

try {
	await session();
	stage = 'verify the fresh profile has only Previs installed';
	await page.getByRole('button', { name: 'Open File menu' }).click();
	await page.getByRole('menuitem', { name: /Manage Extensions/ }).click();
	const manager = page.getByRole('dialog', { name: 'Extensions', exact: true });
	await manager.getByRole('button', { name: 'Installed', exact: true }).click();
	const installed = manager.locator('[data-extension-id]');
	await installed.first().waitFor();
	proof.installed = await installed.evaluateAll((cards) =>
		cards.map((card) => card.dataset.extensionId)
	);
	assert.deepEqual(proof.installed, ['studio.previs']);
	await manager.getByRole('button', { name: 'Close', exact: true }).click();
	stage = 'build the spacecraft and animate the bank and left landing gear';
	await create('Banking spacecraft', [4, 3, -11], [0, 0, 0]);
	const craft = await part('Spacecraft', {
		dimensions: [1.7, 0.95, 4],
		shape: 'rounded',
		color: palette.blue
	});
	await part('Canopy', {
		parent: craft,
		position: [0, 0.5, -0.65],
		dimensions: [1.05, 0.65, 1.65],
		shape: 'sphere',
		color: palette.silver
	});
	const wings = [];
	const gear = [];
	for (const [index, side] of ['Left', 'Right'].entries()) {
		const x = index ? 1 : -1;
		wings.push(
			await part(side + ' wing', {
				parent: craft,
				position: [x * 1.3, 0, 0.26],
				dimensions: [1.9, 0.16, 1.8],
				color: palette.blue
			})
		);
		gear.push(
			await part(side + ' landing gear', {
				parent: wings[index],
				position: [0, -0.08, -0.33],
				pivot: [0, 0.43, 0],
				dimensions: [0.2, 0.87, 0.23],
				color: palette.gold
			})
		);
		await part(side + ' landing foot', {
			parent: gear[index],
			position: [0, -0.43, 0.05],
			dimensions: [0.43, 0.16, 0.54],
			color: palette.silver
		});
	}
	await open('Animate');
	await select(craft);
	await apply('Rotate Z');
	await select(gear[0]);
	await apply('Rotate Z');
	const [bank, retract] = motionOwners([craft, gear[0]]);
	assert.equal(value(bank, 'target').Reference.uuid, craft.uuid);
	await put(retract, 'to_vector', { Vec3: [0, 0, -82] });
	await open('Frame');
	await select(craft);
	await apply('Follow with camera');
	const firstShot = await at(0);
	const lastShot = await at(24);
	assert(orientation(pose(firstShot, craft).rotation, pose(lastShot, craft).rotation) < 0.94);
	for (const wing of wings) {
		assert(
			orientation(rotationIn(firstShot, wing, craft), rotationIn(lastShot, wing, craft)) > 0.99999
		);
		assert(distance(pose(firstShot, wing).origin, pose(lastShot, wing).origin) > 0.7);
	}
	assert(
		orientation(rotationIn(firstShot, gear[0], wings[0]), rotationIn(lastShot, gear[0], wings[0])) <
			0.77
	);
	assert(
		orientation(rotationIn(firstShot, gear[1], wings[1]), rotationIn(lastShot, gear[1], wings[1])) >
			0.99999
	);
	assert(distance(firstShot.guides.target, lastShot.guides.target) > 0.04);
	assert(lastShot.guides.focus > 0);
	assert.equal(motionOwners([craft, gear[0]]).length, 2);
	assert(
		tracks().some(
			(track) => value(track, 'role').Enum === 'camera' && value(track, 'property').Str === 'focus'
		)
	);
	worldClear();
	const craftImages = [await freeze('spacecraft-00', 0), await freeze('spacecraft-24', 24)];
	const craftProject = await reopen('Banking spacecraft');
	close((await at(24)).guides.eye, lastShot.guides.eye);
	assert.equal(motionOwners([craft, gear[0]]).length, 2);
	await at(0);
	await editor.getByRole('button', { name: 'Play scene' }).click();
	const playing = await until(async () => {
		const frame = await edit('spatialScene', { media: media().node_id });
		return Number(frame.at) >= 300e6 && frame;
	});
	await editor.getByRole('button', { name: 'Pause scene' }).click();
	assert(orientation(pose(firstShot, craft).rotation, pose(playing, craft).rotation) < 0.995);
	proof.cases.push({
		stage,
		project: craftProject,
		images: craftImages,
		focusMetres: lastShot.guides.focus,
		playbackAtNs: Number(playing.at)
	});

	stage = 'build the six-legged rig and animate its head, jaw and alternating legs';
	await post('project-new', {});
	await until(() => !media());
	await create('Six-legged rig', [7.6, 5.7, -9], [0, 0, -0.3]);
	const torso = await part('Torso', {
		dimensions: [2.4, 1.35, 3.2],
		shape: 'rounded',
		color: palette.green
	});
	const head = await part('Head', {
		parent: torso,
		position: [0, 0.57, -1.73],
		pivot: [0, 0, 0.45],
		dimensions: [1.65, 1.12, 1.36],
		shape: 'rounded',
		color: palette.pale
	});
	const eye = await part('Eye', {
		parent: head,
		position: [0.48, 0.29, -0.59],
		dimensions: [0.42, 0.43, 0.35],
		shape: 'sphere',
		color: palette.gold
	});
	const jaw = await part('Jaw', {
		parent: head,
		position: [0, -0.46, -0.32],
		pivot: [0, 0, 0.53],
		dimensions: [1.48, 0.35, 1.34],
		shape: 'rounded',
		color: palette.red
	});
	const tripods = [[], []];
	for (const [side, x] of [
		['Left', -1],
		['Right', 1]
	]) {
		for (const [index, name] of ['front', 'middle', 'rear'].entries()) {
			const leg = await part(side + ' ' + name + ' leg', {
				parent: torso,
				position: [x * 1.05, -0.15, (index - 1) * 1.07],
				pivot: [0, 0.63, 0],
				rotation: [0, 0, x * 30],
				dimensions: [0.35, 1.5, 0.39],
				shape: 'capsule',
				color: palette.green
			});
			tripods[(index + (x > 0 ? 1 : 0)) % 2].push(leg);
		}
	}
	await open('Animate');
	await select(head);
	await apply('Rotate Y');
	await select(jaw);
	await apply('Rotate X');
	const jawTrack = tracks().find((track) => value(track, 'target').Reference.uuid === jaw.uuid);
	await put(jawTrack, 'to_vector', { Vec3: [-45, 0, 0] });
	await select(...tripods[0]);
	await apply('Repeat rotation Y');
	await at(12);
	await select(...tripods[1]);
	await apply('Repeat rotation Y');
	const legs = tripods.flat();
	const legTracks = motionOwners([head, jaw, ...legs]);
	for (const leg of legs) {
		assert.equal(value(leg, 'parent').Reference.uuid, torso.uuid);
		assert(
			legTracks.filter((track) => value(track, 'target').Reference.uuid === leg.uuid).length > 2
		);
	}
	const still = await at(0);
	const turned = await at(24);
	assert(orientation(pose(still, head).rotation, pose(turned, head).rotation) < 0.94);
	assert(distance(pose(still, eye).origin, pose(turned, eye).origin) > 0.3);
	assert(orientation(rotationIn(still, eye, head), rotationIn(turned, eye, head)) > 0.99999);
	assert(orientation(rotationIn(still, jaw, head), rotationIn(turned, jaw, head)) < 0.94);
	const jawPointInHead = (frame, field) => {
		const delta = relative(pose(frame, jaw)[field], pose(frame, head).origin);
		const rotation = pose(frame, head).rotation;
		return product(product(inverse(rotation), [...delta, 0]), rotation).slice(0, 3);
	};
	close(jawPointInHead(still, 'pin'), jawPointInHead(turned, 'pin'));
	assert(jawPointInHead(turned, 'origin')[1] < jawPointInHead(still, 'origin')[1] - 0.3);
	const [early, late] = [await at(6), await at(18)];
	assert(
		orientation(pose(early, tripods[0][0]).rotation, pose(early, tripods[1][0]).rotation) < 0.99
	);
	for (const leg of tripods[1]) {
		assert(orientation(pose(still, leg).rotation, pose(early, leg).rotation) > 0.99999);
	}
	assert(
		orientation(pose(still, tripods[1][0]).rotation, pose(late, tripods[1][0]).rotation) < 0.96
	);
	const editedLeg = tripods[0][0];
	const endpoint = legTracks.find(
		(track) => value(track, 'target').Reference.uuid === editedLeg.uuid
	);
	const [x, y, z] = value(endpoint, 'to_vector').Vec3;
	const beforeEdit = await at(3);
	await put(endpoint, 'to_vector', { Vec3: [x, y + 30, z] });
	const afterEdit = await at(3);
	assert(
		orientation(pose(beforeEdit, editedLeg).rotation, pose(afterEdit, editedLeg).rotation) < 0.995
	);
	for (const other of legs.filter(({ uuid }) => uuid !== editedLeg.uuid)) {
		close(pose(beforeEdit, other).rotation, pose(afterEdit, other).rotation);
	}
	await intent({ kind: 'undo' });
	await refresh();
	close(value(endpoint, 'to_vector').Vec3, [x, y, z]);
	close(pose(await at(3), editedLeg).rotation, pose(beforeEdit, editedLeg).rotation);
	const rigImages = [await freeze('rig-00', 0), await freeze('rig-24', 24)];
	const rigProject = await reopen('Six-legged rig');
	assert(orientation(pose(await at(24), jaw).rotation, pose(turned, jaw).rotation) > 0.99999);
	assert.equal(motionOwners([head, jaw, ...legs]).length, legTracks.length);
	proof.cases.push({
		stage,
		project: rigProject,
		images: rigImages,
		legs: legs.length,
		localTracks: legTracks.length
	});

	stage = 'build the house and animate the door and roof on their own hinge axes';
	await post('project-new', {});
	await until(() => !media());
	await create('Hinged house', [6.8, 4.7, -9], [0, 1.3, 0]);
	const home = await part('House');
	const wall = (label, position, dimensions) =>
		part(label, { parent: home, position, dimensions, color: palette.stone });
	const walls = [];
	walls.push(await wall('Back wall', [0, 1.25, 1.46], [4, 2.5, 0.15]));
	walls.push(await wall('Left wall', [-1.92, 1.25, 0], [0.15, 2.5, 2.9]));
	walls.push(await wall('Right wall', [1.92, 1.25, 0], [0.15, 2.5, 2.9]));
	walls.push(await wall('Front left wall', [-1.43, 1.25, -1.46], [1.14, 2.5, 0.15]));
	walls.push(await wall('Front right wall', [1.43, 1.25, -1.46], [1.14, 2.5, 0.15]));
	walls.push(await wall('Lintel', [0, 2.28, -1.46], [1.74, 0.44, 0.15]));
	const door = await part('Door', {
		parent: home,
		position: [-0.84, 1.02, -1.46],
		pivot: [-0.84, 0, 0],
		dimensions: [1.68, 2.04, 0.14],
		color: palette.red
	});
	const handle = await part('Door handle', {
		parent: door,
		position: [0.55, 0, -0.12],
		dimensions: [0.19, 0.12, 0.18],
		shape: 'sphere',
		color: palette.gold
	});
	const roof = await part('Roof panel', {
		parent: home,
		position: [0, 2.61, 1.55],
		pivot: [0, 0, 1.55],
		dimensions: [4.23, 0.22, 3.1],
		color: palette.slate
	});
	await open('Animate');
	await select(door);
	await apply('Rotate Y');
	await select(roof);
	await apply('Rotate X');
	assert.equal(motionOwners([door, roof]).length, 2);
	const shut = await at(0);
	const opened = await at(24);
	for (const panel of [door, roof]) {
		close(pose(shut, panel).pin, pose(opened, panel).pin);
		assert(orientation(pose(shut, panel).rotation, pose(opened, panel).rotation) < 0.94);
	}
	assert(pose(opened, roof).origin[1] > pose(shut, roof).origin[1] + 1);
	assert(distance(pose(shut, handle).origin, pose(opened, handle).origin) > 0.9);
	for (const wall of walls) {
		close(pose(shut, wall).origin, pose(opened, wall).origin);
		close(pose(shut, wall).rotation, pose(opened, wall).rotation);
	}
	worldClear();
	const houseImages = [await freeze('house-00', 0), await freeze('house-24', 24)];
	const houseProject = await reopen('Hinged house');
	close(pose(await at(24), roof).origin, pose(opened, roof).origin);
	assert.equal(motionOwners([door, roof]).length, 2);
	proof.cases.push({ stage, project: houseProject, images: houseImages, fixedWalls: walls.length });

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
