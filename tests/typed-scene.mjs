import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
import { compile } from '../scene/compile.ts';
import { readOrigins } from '../scene/stage/read-origins.ts';
import { readScene } from '../scene/stage/read-scene.ts';
import { world } from './fixtures/scene/assemblies.ts';
import { limits } from './fixtures/scene/capture.ts';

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
let stage = 'create typed scene';

async function until(test) {
	const deadline = Date.now() + 10000;
	do {
		await refresh();
		if (await test()) return;
		await delay(80);
	} while (Date.now() < deadline);
	assert.fail('Timed out during ' + stage);
}

const value = (owner, key) => child(owner, key).data.param.value;
const referenceTo = (owner, key) => value(owner, key).Reference.uuid;
const name = (row) => row.meta.label;
const edit = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const propose = (media, request) =>
	page.evaluate(
		(payload) =>
			window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|media_proposal', payload),
		{ media, request, selected: [] }
	);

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

async function preview(reference, token, matches) {
	let rgb;
	const deadline = Date.now() + 12000;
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
			const bytes = Buffer.from(await response.arrayBuffer());
			rgb = await page.evaluate(async (data) => {
				const image = await createImageBitmap(
					new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
				);
				const context = document.createElement('canvas').getContext('2d');
				context.drawImage(image, -Math.floor(image.width / 2), -Math.floor(image.height / 2));
				image.close();
				return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
			}, bytes.toString('base64'));
			if (matches(rgb)) {
				await writeFile(join(root, stage + '.jpg'), bytes);
				proof.cases.push({ stage, rgb });
				return;
			}
		}
		await delay(150);
	} while (Date.now() < deadline);
	assert.fail('Unexpected center pixel ' + JSON.stringify(rgb));
}

try {
	const token = await session();
	const { reference } = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Scene Test'
	});
	const media = () => node(reference.media);
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const rows = (id) => children(child(settings(), id));
	const byName = (id, label) => rows(id).find((row) => name(row) === label);
	const addRow = (id, label) => add(child(settings(), id), 'golden.extension.row', label);
	const scene = () => edit('spatialScene', { media: media().node_id });
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		const row = page
			.locator(
				'section[data-panel-id="media-manager"] [data-tree-node-id="' + media().node_id + '"]'
			)
			.first();
		await row.getByRole('button', { name: label, exact: true }).click();
	};
	await refresh();
	const channels = children(child(media(), 'channels'));
	assert.deepEqual(
		channels.map((row) => row.decl_id),
		['view/depth', 'view/color']
	);
	assert.equal(reference.channel, channels[0].uuid);
	const color = { media: reference.media, channel: channels[1].uuid };

	stage = 'world only color';
	await preview(color, token, ([r, g, b]) => b > g && g > r && r > 20);
	stage = 'edit the world background through typed parameters';
	const background = child(child(settings(), 'world'), 'background');
	const backgroundColor = [0.5, 0.0625, 0.25, 1];
	for (const endpoint of ['top', 'bottom']) {
		await set(child(background, endpoint), { Color: backgroundColor });
	}
	await preview(color, token, ([r, g, b]) => r > b && b > g && b > 20);
	stage = 'review the installed hinge tool';
	await open('Open Scene tools');
	await page
		.frameLocator('iframe[title="Scene tools"]')
		.getByText(/Select siblings/)
		.waitFor();
	for (const [label, surfaceCount] of [
		['Add transform', 0],
		['Add box', 1]
	]) {
		stage = label + ' through the installed Scene Tools';
		const draft = page.getByRole('dialog', { name: label });
		await page.getByRole('button', { name: label, exact: true }).click();
		await draft.getByRole('button', { name: 'Apply changes' }).click();
		await until(() => rows('entities').length === 1);
		await draft.waitFor({ state: 'hidden' });
		assert.equal(rows('surfaces').length, surfaceCount);
		if (surfaceCount) {
			const [surface] = rows('surfaces');
			assert.equal(referenceTo(surface, 'entity'), rows('entities')[0].uuid);
			assert.equal(referenceTo(surface, 'geometry'), rows('geometries')[0].uuid);
			assert.equal(referenceTo(surface, 'material'), rows('materials')[0].uuid);
			assert.equal(value(rows('geometries')[0], 'shape').Enum, 'box');
			assert.deepEqual(value(surface, 'dimensions').Vec3, [1, 1, 1]);
		}
		await intent({ kind: 'undo' });
		await until(() => rows('entities').length === 0);
		proof.cases.push(stage);
	}
	stage = 'review the installed hinge tool';
	const tool = page.getByRole('button', { name: 'Add linked hinge', exact: true });
	const review = page.getByRole('dialog', { name: 'Add linked hinge' });
	await tool.click();
	await review.getByRole('button', { name: 'Apply changes' }).waitFor();
	await review
		.getByRole('list', { name: 'Parameter bindings' })
		.getByText(/Hinge \/ Uniform scale ↔ .*Hinge scale \/ Number value/)
		.waitFor();
	await refresh();
	assert.equal(rows('entities').length, 0);
	assert.equal(rows('controls').length, 0);
	await review.screenshot({ path: join(root, 'hinge-review.png') });
	await review.getByRole('button', { name: 'Discard' }).click();
	await review.waitFor({ state: 'hidden' });
	await tool.click();
	await review.getByRole('button', { name: 'Apply changes' }).click();
	await until(() => rows('entities').length === 2);
	const hinge = byName('entities', 'Hinge');
	const panel = byName('entities', 'Panel');
	const joint = byName('joints', 'Panel hinge');
	const socket = byName('sockets', 'Panel tip');
	const control = byName('controls', 'Hinge scale');
	const controlValue = child(control, 'number_value');
	const scale = () => child(node(hinge.uuid), 'scale');
	const binding = child(controlValue, 'reference');
	const verifyBinding = (expected) => {
		assert.equal(referenceTo(node(control.uuid), 'target'), hinge.uuid);
		assert.equal(referenceTo(node(controlValue.uuid), 'reference'), scale().uuid);
		assert.equal(child(node(controlValue.uuid), 'reference').uuid, binding.uuid);
		assert.equal(value(node(control.uuid), 'number_value').Float, expected);
		assert.equal(scale().data.param.value.Float, expected);
	};
	const verifyLinks = () => {
		assert.equal(referenceTo(node(panel.uuid), 'parent'), hinge.uuid);
		assert.equal(referenceTo(node(joint.uuid), 'owner'), hinge.uuid);
		assert.equal(referenceTo(node(joint.uuid), 'child'), panel.uuid);
		assert.equal(referenceTo(node(socket.uuid), 'owner'), panel.uuid);
		assert.deepEqual(value(node(panel.uuid), 'pivot').Vec3, [-1, 0, 0]);
	};
	verifyLinks();
	verifyBinding(1);
	const geometry = byName('geometries', 'Panel geometry');
	const material = byName('materials', 'Panel material');
	const surface = byName('surfaces', 'Panel surface');
	assert.equal(rows('surfaces').length, 1);
	assert.equal(referenceTo(surface, 'entity'), panel.uuid);
	assert.deepEqual(value(surface, 'dimensions').Vec3, [2, 1.2, 0.12]);
	await intent({ kind: 'undo' });
	await until(() =>
		['entities', 'joints', 'sockets', 'controls', 'geometries', 'materials', 'surfaces'].every(
			(id) => rows(id).length === 0
		)
	);
	await intent({ kind: 'redo' });
	await until(() => node(hinge.uuid) && node(socket.uuid));
	verifyLinks();
	verifyBinding(1);
	proof.cases.push(stage);

	stage = 'draw the typed panel';
	const camera = child(settings(), 'camera');
	await set(child(camera, 'eye'), { Vec3: [1, 0, -5] });
	await set(child(camera, 'target'), { Vec3: [1, 0, 0] });
	await preview(color, token, ([r, g, b]) => r > 60 && r > g + 15 && g > b + 12);

	stage = 'scrub an inherited local rotation';
	const light = await addRow('lights', 'Panel light');
	await set(child(light, 'entity'), { Reference: { uuid: panel.uuid } });
	await intent({ kind: 'patchMeta', node: light.node_id, patch: { enabled: false } });
	const rig = await addRow('cameras', 'Hinge camera');
	await set(child(rig, 'rig'), { Reference: { uuid: hinge.uuid } });
	const timeline = child(media(), 'timeline');
	const cue = await add(child(timeline, 'cues'), 'golden.timeline.cue', 'Inspection');
	await set(child(child(cue, 'extension_settings'), 'title'), { Str: 'Check the hinge' });
	const layer = await add(timeline, 'golden.timeline.clips', 'Assembly motion');
	const clip = await add(layer, 'golden.timeline.clip', 'Turn');
	const tracksFolder = () => child(child(node(clip.uuid), 'extension_settings'), 'tracks');
	const track = await add(tracksFolder(), 'golden.extension.row', 'Hinge turn');
	await set(child(track, 'target'), { Reference: { uuid: hinge.uuid } });
	await set(child(track, 'to_vector'), { Vec3: [0, 180, 0] });
	const progress = (track) => child(node(track.uuid), 'progress');
	const keys = (track) =>
		children(progress(track)).filter(({ node_type }) => node_type === 'animation_curve_key');
	const authoredKey = await add(progress(track), 'animation_curve_key', 'Hinge ease');
	await set(child(authoredKey, 'position'), { Float: 0.5 });
	await set(child(authoredKey, 'value'), { Float: 0.375 });
	const keyValues = (key) => [value(key, 'position').Float, value(key, 'value').Float];
	await refresh();
	const originalCurve = keys(track).map(keyValues);
	assert(originalCurve.some(([x, y]) => x === 0.5 && y === 0.375));
	await open('Open 3D Editor');
	const editor = page.locator('[data-panel-id="scene-editor"]');
	const canvas = editor.getByRole('application', { name: 'Scene 3D viewport' });
	const select = (owner) =>
		editor
			.locator('[role="treeitem"][data-tree-node-id="' + owner.node_id + '"] .outliner-item-label')
			.click();
	await select(node(panel.uuid));
	const guide = canvas.locator('[data-particle-pick="' + panel.uuid + '"] .wire');
	await guide.waitFor();
	const frame = editor.getByLabel('Scene frame');
	await frame.press('Home');
	const initial = await guide.getAttribute('d');
	await frame.press('ArrowRight');
	await until(
		async () =>
			Number(await frame.inputValue()) === 1 && (await guide.getAttribute('d')) !== initial
	);
	assert.deepEqual(value(node(panel.uuid), 'rotation').Vec3, [0, 0, 0]);
	assert.equal(children(tracksFolder()).length, 1);
	await frame.press('Home');
	await until(async () => (await guide.getAttribute('d')) === initial);
	proof.cases.push(stage);

	stage = 'duplicate the subtree with its owned rows and authored curve';
	await select(node(hinge.uuid));
	await editor.getByRole('button', { name: 'Duplicate subtree', exact: true }).click();
	await until(() => rows('entities').length === 4 && children(tracksFolder()).length === 2);
	const copies = rows('entities').filter((n) => n.uuid !== hinge.uuid && n.uuid !== panel.uuid);
	const copyRoot = copies.find((n) =>
		copies.some((entry) => referenceTo(entry, 'parent') === n.uuid)
	);
	assert(copyRoot);
	const copyPanel = copies.find((n) => referenceTo(n, 'parent') === copyRoot.uuid);
	const copyTrack = children(tracksFolder()).find(
		(n) => referenceTo(n, 'target') === copyRoot.uuid
	);
	assert(copyTrack);
	const owned = (id, field, target) =>
		rows(id).find((row) => referenceTo(row, field) === target.uuid);
	const copyJoint = owned('joints', 'owner', copyRoot);
	const copySocket = owned('sockets', 'owner', copyPanel);
	const copyControl = owned('controls', 'target', copyRoot);
	const copySurface = owned('surfaces', 'entity', copyPanel);
	const copyLight = owned('lights', 'entity', copyPanel);
	const copyRig = owned('cameras', 'rig', copyRoot);
	assert(copyJoint && copySocket && copyControl && copySurface && copyLight && copyRig);
	const copyValue = child(copyControl, 'number_value');
	const copyScale = child(copyRoot, 'scale');
	const copyBinding = child(copyValue, 'reference');
	const copyKey = keys(copyTrack).find((key) => value(key, 'position').Float === 0.5);
	assert(copyKey);
	assert.notEqual(copyKey.uuid, authoredKey.uuid);
	const copyNamespace = value(copyRoot, 'key').Str.split('/')[0];
	assert.match(copyNamespace, /^copy_[a-f0-9]{32}$/);
	const verifyCopy = () => {
		verifyLinks();
		for (const [member, suffix] of [
			[copyRoot, 'root'],
			[copyPanel, 'panel'],
			[copyJoint, 'hinge'],
			[copySocket, 'tip'],
			[copyControl, 'scale']
		]) {
			assert.equal(value(node(member.uuid), 'key').Str, copyNamespace + '/' + suffix);
		}
		assert.equal(referenceTo(node(copyPanel.uuid), 'parent'), copyRoot.uuid);
		assert.equal(referenceTo(node(copyJoint.uuid), 'owner'), copyRoot.uuid);
		assert.equal(referenceTo(node(copyJoint.uuid), 'child'), copyPanel.uuid);
		assert.equal(referenceTo(node(copySocket.uuid), 'owner'), copyPanel.uuid);
		assert.equal(referenceTo(node(copyControl.uuid), 'target'), copyRoot.uuid);
		assert.equal(referenceTo(node(copyValue.uuid), 'reference'), copyScale.uuid);
		assert.equal(child(node(copyValue.uuid), 'reference').uuid, copyBinding.uuid);
		assert.equal(
			value(node(copyControl.uuid), 'number_value').Float,
			value(node(copyRoot.uuid), 'scale').Float
		);
		assert.equal(referenceTo(node(copySurface.uuid), 'entity'), copyPanel.uuid);
		assert.equal(referenceTo(node(copySurface.uuid), 'geometry'), geometry.uuid);
		assert.equal(referenceTo(node(copySurface.uuid), 'material'), material.uuid);
		assert.equal(rows('geometries').length, 1);
		assert.equal(rows('materials').length, 1);
		assert.equal(referenceTo(node(copyLight.uuid), 'entity'), copyPanel.uuid);
		assert.equal(node(copyLight.uuid).meta.enabled, false);
		assert.equal(referenceTo(node(copyRig.uuid), 'rig'), copyRoot.uuid);
		assert.equal(referenceTo(node(copyTrack.uuid), 'target'), copyRoot.uuid);
		assert.equal(referenceTo(node(track.uuid), 'target'), hinge.uuid);
		assert.deepEqual(keys(copyTrack).map(keyValues), originalCurve);
		assert.deepEqual(keys(track).map(keyValues), originalCurve);
		assert.deepEqual(keyValues(node(copyKey.uuid)), [0.5, 0.375]);
	};
	verifyCopy();
	const copiedRows = [
		copyRoot,
		copyPanel,
		copyJoint,
		copySocket,
		copyControl,
		copySurface,
		copyLight,
		copyRig,
		copyTrack,
		copyKey
	];
	await intent({ kind: 'undo' });
	await until(() => copiedRows.every(({ uuid }) => !node(uuid)));
	assert(node(track.uuid) && node(authoredKey.uuid));
	await intent({ kind: 'redo' });
	await until(() => copiedRows.every(({ uuid }) => node(uuid)));
	verifyCopy();
	proof.cases.push(stage);

	stage = 'edit the hinge scale from either end of the reviewed binding';
	await set(scale(), { Float: 1.5 });
	await until(() => value(node(control.uuid), 'number_value').Float === 1.5);
	await set(node(controlValue.uuid), { Float: 0.75 });
	await until(() => scale().data.param.value.Float === 0.75);
	verifyBinding(0.75);
	assert.equal(value(node(copyRoot.uuid), 'scale').Float, 1);
	proof.cases.push(stage);

	const verifyCapture = async () => {
		const capture = await propose(reference.media, { kind: 'begin' });
		const { reader, records, occupied, invocations, basis } = readScene(capture.snapshot);
		assert.equal(occupied.length, new Set(occupied).size);
		assert(invocations.has('manual1'));
		assert(invocations.has(copyNamespace));
		assert.equal(basis.fps, capture.snapshot.timeline.fps);
		assert.equal(reader.value(reader.settings, 'enum', 'world', 'background', 'kind'), 'gradient');
		assert.deepEqual(
			reader.value(reader.settings, 'color', 'world', 'background', 'bottom'),
			backgroundColor
		);
		assert.deepEqual(reader.value(reader.settings, 'vec3', 'camera', 'eye'), [1, 0, -5]);
		const entities = records.get('entity');
		assert.equal(entities.length, 4);
		const originalRoot = entities.find((row) => reader.value(row, 'str', 'key') === 'manual1/root');
		const [originalPanel] = entities.filter(
			(row) => reader.reference(row, 'parent') === originalRoot
		);
		assert.deepEqual(reader.value(originalPanel, 'vec3', 'pivot'), [-1, 0, 0]);
		const exposed = records
			.get('control')
			.find((row) => reader.reference(row, 'target') === originalRoot);
		assert.equal(reader.value(exposed, 'float', 'number_value'), 0.75);
		const joint = records
			.get('joint')
			.find((row) => reader.reference(row, 'owner') === originalRoot);
		assert.equal(reader.reference(joint, 'child'), originalPanel);
		assert(records.get('socket').some((row) => reader.reference(row, 'owner') === originalPanel));
		const [cue] = records.get('cue');
		const cueRoot = reader.item(cue);
		assert.equal(cueRoot.ownerLabel, 'Inspection');
		assert.match(cueRoot.timeNs, /^\d+$/);
		assert.equal(reader.value(cue, 'str', 'title'), 'Check the hinge');
		const trackRows = records.get('track');
		assert.equal(trackRows.length, 2);
		assert.equal(new Set(trackRows).size, 2);
		assert.deepEqual(
			trackRows.map((row) => reader.value(row, 'str', 'key')),
			['', '']
		);
		assert.equal(new Set(trackRows.map((row) => reader.reference(row, 'target'))).size, 2);
		for (const row of trackRows) {
			const clip = reader.item(reader.item(row).parent.handle);
			assert.equal(clip.root, 'clip');
			assert.equal(clip.ownerLabel, 'Turn');
			assert.match(clip.startNs, /^\d+$/);
			assert(BigInt(clip.lengthNs) > 0n);
			assert.deepEqual(reader.value(row, 'vec3', 'to_vector'), [0, 180, 0]);
		}
		await propose(reference.media, { kind: 'discard', session: capture.session });
	};
	stage = 'capture authored fields and physical track rows';
	await verifyCapture();
	proof.cases.push(stage);

	stage = 'apply compiler provenance from an approved recipe receipt';
	const compiled = await edit('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Recipe output'
	});
	const recipeMedia = compiled.reference.media;
	const recipeProposal = (request) => propose(recipeMedia, request);
	await refresh();
	const recipeRoot = () => node(recipeMedia);
	const recipeSettings = () => child(child(recipeRoot(), 'parameters'), 'extension_settings');
	const recipeRows = (collection) => children(child(recipeSettings(), collection));
	const recipeLayer = await add(
		child(recipeRoot(), 'timeline'),
		'golden.timeline.clips',
		'Part motion'
	);
	const segments = [];
	for (const [index, label] of ['Raise hinge', 'Lower hinge'].entries()) {
		const slot = await add(node(recipeLayer.uuid), 'golden.timeline.clip', label);
		const timing = child(slot, 'timing');
		await set(child(timing, 'length_ms'), { Float: 1000 });
		await set(child(timing, 'start_ms'), { Float: 1000 * index });
		segments.push(slot);
	}
	const { snapshot, session: proposal } = await recipeProposal({ kind: 'begin' });
	const { reader, basis, occupied } = readScene(snapshot);
	const clipSlots = segments.map((segment) => {
		const slot = reader.roots.find(({ ownerLabel }) => ownerLabel === name(segment));
		assert(slot && slot.root === 'clip');
		return slot.handle;
	});
	const originBasis = {
		seed: 4294967295,
		buildRevision: 1,
		provider: {
			implementation: 'fixture.panel:panel',
			version: '1.2.0',
			contract: 'studio.previs.recipe@1',
			minor: 2,
			revision: 'captured-fixture'
		}
	};
	const args = [
		{ key: 'finish', input: { kind: 'enum', choices: ['warm', 'plain'], value: 'warm' } },
		{ key: 'width', input: { kind: 'number', unit: 'm', min: 1, max: 3, value: 2 } }
	];
	const approvedOrigins = [
		{ invocation: 'kit', ...originBasis, arguments: [] },
		{ invocation: 'part', parent: 'kit', ...originBasis, arguments: args }
	];
	const result = compile(
		{
			scope: 'create',
			...basis,
			world,
			placements: [
				{
					invocation: 'part',
					fragment: {
						kind: 'fragment',
						rows: [
							{
								id: 'center',
								label: 'Part',
								enabled: true,
								kind: 'entity',
								position: [0, 0, 0],
								rotation: [0, 0, 0],
								pivot: [0, 0, 0],
								scale: 1
							},
							{
								id: 'leaf',
								label: 'Fixture leaf',
								enabled: true,
								kind: 'entity',
								parent: 'center',
								position: [2, 0, 0],
								rotation: [0, 0, 0],
								pivot: [0, 0, 0],
								scale: 1
							},
							{
								id: 'mount',
								label: 'Mount',
								enabled: true,
								kind: 'socket',
								owner: 'center',
								position: [1, 0, 0],
								rotation: [0, 0, 0]
							},
							{
								id: 'turn',
								label: 'Fold',
								enabled: true,
								kind: 'track',
								target: { role: 'row', entity: 'leaf' },
								property: 'rotation',
								space: 'local',
								channel: 'rotation',
								unit: 'deg',
								interpolation: 'angular',
								blend: 'override',
								loop: false,
								interval: { startS: 0, endS: 2 },
								keys: [
									{ timeS: 0, value: [0, 0, 0] },
									{ timeS: 1, value: [0, 30, 0] },
									{ timeS: 2, value: [0, 0, 0] }
								]
							}
						]
					}
				}
			]
		},
		{
			settings: reader.settings,
			occupied,
			approvedOrigins,
			cues: new Map(),
			clips: new Map([['part/turn', clipSlots]])
		},
		limits
	);
	const { review: provenanceReview } = await recipeProposal({
		kind: 'preview',
		session: proposal,
		changes: result.proposal.changes
	});
	assert((await recipeProposal({ kind: 'inspect', review: provenanceReview })).canApply);
	assert((await recipeProposal({ kind: 'apply', review: provenanceReview })).applied);
	const readRecipe = async (check) => {
		const capture = await recipeProposal({ kind: 'begin' });
		try {
			const { reader: authored, records } = readScene(capture.snapshot);
			const origins = readOrigins(authored);
			assert.deepEqual(
				records.get('origin'),
				origins.map(({ handle }) => handle)
			);
			check(authored, origins);
		} finally {
			await recipeProposal({ kind: 'discard', session: capture.session });
		}
	};
	const verifyOrigin = (recipe) => {
		assert.deepEqual(recipe.provider, originBasis.provider);
		assert.equal(recipe.seed, originBasis.seed);
		assert.equal(recipe.buildRevision, originBasis.buildRevision);
		assert.deepEqual(recipe.arguments, args);
	};
	const verifySegments = (authored, recipe, leaf) => {
		const tracks = recipe.members.get(recipe.invocation + '/turn');
		assert.equal(tracks.length, 2);
		assert.deepEqual(
			tracks.map((row) => {
				assert.equal(authored.reference(row, 'target'), leaf);
				const clip = authored.item(authored.item(row).parent.handle);
				return [
					authored.value(row, 'int', 'segment'),
					clip.startNs,
					clip.lengthNs,
					authored.value(row, 'vec3', 'from_vector'),
					authored.value(row, 'vec3', 'to_vector')
				];
			}),
			[
				[0, '0', '1000000000', [0, 0, 0], [0, 30, 0]],
				[1, '1000000000', '1000000000', [0, 30, 0], [0, 0, 0]]
			]
		);
	};
	const verifyReceipt = () =>
		readRecipe((authored, origins) => {
			const recipe = origins.find(({ invocation }) => invocation === 'part');
			assert.equal(origins.length, 2);
			assert.equal(recipe.parent, 'kit');
			verifyOrigin(recipe);
			assert.deepEqual(recipe.outputs, ['part/center', 'part/leaf', 'part/mount', 'part/turn']);
			const [center] = recipe.members.get('part/center');
			const [leaf] = recipe.members.get('part/leaf');
			const [mount] = recipe.members.get('part/mount');
			assert.equal(authored.reference(center, 'origin'), recipe.handle);
			assert.equal(authored.reference(leaf, 'parent'), center);
			assert.equal(authored.reference(mount, 'owner'), center);
			verifySegments(authored, recipe, leaf);
		});
	await verifyReceipt();
	proof.cases.push(stage);

	stage = 'save and reopen both assemblies';
	const project = join(root, 'Assemblies.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !media());
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => copiedRows.every(({ uuid }) => node(uuid)));
	verifyCopy();
	verifyBinding(0.75);
	await verifyCapture();
	await verifyReceipt();
	const reopened = await scene();
	assert.equal(reopened.graph.length, 4);
	assert.equal(reopened.motion.links.length, 2);
	proof.cases.push(stage);

	stage = 'edit the original root independently';
	const position = () => value(node(hinge.uuid), 'position').Vec3;
	await set(child(node(hinge.uuid), 'position'), { Vec3: [3, 0, 0] });
	await until(() => position()[0] === 3);
	assert.deepEqual(value(node(copyRoot.uuid), 'position').Vec3, [0, 0, 0]);
	const edited = await scene();
	assert.deepEqual(edited.graph.find(({ id }) => id === panel.uuid).origin, [3.75, 0, 0]);
	assert.deepEqual(edited.graph.find(({ id }) => id === copyPanel.uuid).origin, [1, 0, 0]);
	verifyLinks();
	await intent({ kind: 'undo' });
	await until(() => position()[0] === 0);
	proof.cases.push(stage);

	stage = 'edit the bound control after reopening';
	await set(node(controlValue.uuid), { Float: 1.25 });
	await until(() => scale().data.param.value.Float === 1.25);
	assert.equal(value(node(copyRoot.uuid), 'scale').Float, 1);
	await intent({ kind: 'undo' });
	await until(() => scale().data.param.value.Float === 0.75);
	verifyBinding(0.75);
	proof.cases.push(stage);

	stage = 'edit the copied control and curve independently after reopening';
	await set(node(copyValue.uuid), { Float: 1.5 });
	await until(() => node(copyScale.uuid).data.param.value.Float === 1.5);
	verifyBinding(0.75);
	await set(child(node(copyKey.uuid), 'value'), { Float: 0.625 });
	await until(() => value(node(copyKey.uuid), 'value').Float === 0.625);
	assert.equal(value(node(authoredKey.uuid), 'value').Float, 0.375);
	await intent({ kind: 'undo' });
	await until(() => value(node(copyKey.uuid), 'value').Float === 0.375);
	await intent({ kind: 'undo' });
	await until(() => node(copyScale.uuid).data.param.value.Float === 1);
	verifyCopy();
	proof.cases.push(stage);

	stage = 'copy a complete recipe and a partial recipe with new origins';
	const recipeMember = (section, key) =>
		recipeRows(section).find((row) => value(row, 'key').Str === key);
	const originalCenter = recipeMember('entities', 'part/center');
	const originalLeaf = recipeMember('entities', 'part/leaf');
	const originalOrigin = recipeMember('origins', 'part');
	const earlier = await add(
		child(originalOrigin, 'removed'),
		'golden.extension.row',
		'Earlier removal'
	);
	await set(child(earlier, 'key'), { Str: 'part/earlier' });
	const duplicateRecipe = async (row) => {
		const current = await edit('spatialScene', { media: recipeRoot().node_id });
		const copy = await edit('editSpatialStructure', {
			media: recipeMedia,
			at: current.at,
			guard: current.guard,
			row: row.uuid,
			mode: 'duplicate'
		});
		await until(() => node(copy.row));
		return node(copy.row);
	};
	const full = await duplicateRecipe(originalCenter);
	const partial = await duplicateRecipe(originalLeaf);
	const fullOrigin = node(referenceTo(full, 'origin'));
	const partialOrigin = node(referenceTo(partial, 'origin'));
	const parentCopies = [fullOrigin, partialOrigin].map((row) => referenceTo(row, 'parent'));
	const segmentIds = (group) =>
		segments.map((segment) => {
			const trackRows = child(child(node(segment.uuid), 'extension_settings'), 'tracks');
			return children(trackRows).find((row) => value(row, 'key').Str === group + '/turn')?.uuid;
		});
	const [fullGroup, partialGroup] = [fullOrigin, partialOrigin].map((row) => value(row, 'key').Str);
	const fullSegments = segmentIds(fullGroup);
	const partialSegments = segmentIds(partialGroup);
	assert.equal(new Set([...fullSegments, ...partialSegments]).size, 4);
	assert([...fullSegments, ...partialSegments].every(Boolean));
	assert.notEqual(fullGroup, partialGroup);
	assert.notEqual(parentCopies[0], parentCopies[1]);
	assert(parentCopies.every((uuid) => uuid !== referenceTo(originalOrigin, 'parent')));
	const verifyRecipeCopies = () =>
		readRecipe((authored, origins) => {
			assert.equal(origins.length, 6);
			for (const [index, root, origin] of [
				[0, full, fullOrigin],
				[1, partial, partialOrigin]
			]) {
				assert.equal(referenceTo(node(root.uuid), 'origin'), origin.uuid);
				assert.equal(referenceTo(node(origin.uuid), 'parent'), parentCopies[index]);
			}
			assert.equal(referenceTo(node(partial.uuid), 'parent'), originalCenter.uuid);
			assert.equal(referenceTo(node(originalLeaf.uuid), 'origin'), originalOrigin.uuid);
			assert.deepEqual(segmentIds(fullGroup), fullSegments);
			assert.deepEqual(segmentIds(partialGroup), partialSegments);
			const fullRecipe = origins.find(({ invocation }) => invocation === fullGroup);
			const partialRecipe = origins.find(({ invocation }) => invocation === partialGroup);
			verifyOrigin(fullRecipe);
			verifyOrigin(partialRecipe);
			assert.deepEqual(
				fullRecipe.outputs,
				['center', 'leaf', 'mount', 'turn'].map((key) => fullGroup + '/' + key)
			);
			assert.deepEqual(partialRecipe.outputs, [partialGroup + '/leaf', partialGroup + '/turn']);
			assert.deepEqual(fullRecipe.removed, [fullGroup + '/earlier']);
			assert.deepEqual(
				[...partialRecipe.removed].sort(),
				['center', 'earlier', 'mount'].map((key) => partialGroup + '/' + key)
			);
			const [center] = fullRecipe.members.get(fullGroup + '/center');
			const [leaf] = fullRecipe.members.get(fullGroup + '/leaf');
			const [mount] = fullRecipe.members.get(fullGroup + '/mount');
			assert.equal(authored.reference(leaf, 'parent'), center);
			assert.equal(authored.reference(mount, 'owner'), center);
			assert.equal(authored.reference(leaf, 'origin'), fullRecipe.handle);
			verifySegments(authored, fullRecipe, leaf);
			verifySegments(authored, partialRecipe, partialRecipe.members.get(partialGroup + '/leaf')[0]);
		});
	await verifyRecipeCopies();
	await intent({ kind: 'undo' });
	await until(
		() => !node(partial.uuid) && !node(partialOrigin.uuid) && recipeRows('origins').length === 4
	);
	assert(node(full.uuid) && node(fullOrigin.uuid));
	await intent({ kind: 'redo' });
	await until(() => node(partial.uuid) && node(partialOrigin.uuid));
	await verifyRecipeCopies();
	const copiedProject = join(root, 'Recipe copies.mapgyver');
	assert((await post('project-save', { path: copiedProject })).ok);
	await post('project-new', {});
	await until(() => !recipeRoot());
	assert.equal((await post('project-load', { path: copiedProject })).path, copiedProject);
	await until(() => node(partial.uuid) && node(fullOrigin.uuid));
	await verifyRecipeCopies();
	await set(child(node(partial.uuid), 'position'), { Vec3: [4, 0, 0] });
	await until(() => value(node(partial.uuid), 'position').Vec3[0] === 4);
	assert.deepEqual(value(node(originalLeaf.uuid), 'position').Vec3, [2, 0, 0]);
	await intent({ kind: 'undo' });
	await until(() => value(node(partial.uuid), 'position').Vec3[0] === 2);
	proof.cases.push(stage);

	for (const saved of process.argv.slice(4)) {
		stage = 'reopen a scene saved by the previous candidate';
		const previous = resolve(saved);
		assert.equal((await post('project-load', { path: previous })).path, previous);
		const graph = (await post('snapshot', { scope: 'wholeGraph' })).nodes;
		const previousMedia = graph.find((row) => row.meta.label === 'Scene Test');
		assert(previousMedia);
		await refresh();
		const previousSettings = child(
			child(node(previousMedia.uuid), 'parameters'),
			'extension_settings'
		);
		const previousControls = children(child(previousSettings, 'controls'));
		const previousControl = previousControls.find((row) => name(row) === 'Hinge scale');
		assert(previousControl);
		const previousValue = child(previousControl, 'number_value');
		const previousHinge = node(referenceTo(previousControl, 'target'));
		const previousScale = child(previousHinge, 'scale');
		assert.equal(referenceTo(previousValue, 'reference'), previousScale.uuid);
		await set(previousScale, { Float: 1.2 });
		await until(() => node(previousValue.uuid).data.param.value.Float === 1.2);
		await intent({ kind: 'undo' });
		await until(() => node(previousValue.uuid).data.param.value.Float === 0.75);
		proof.cases.push(stage);
	}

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
