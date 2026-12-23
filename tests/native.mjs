import { collectionRows } from './rows.mjs';
// Run from the repository root with a fresh evidence path and optional LM Studio model id.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
import { prepare, problems } from '../generation.ts';
import { initialPose } from '../pose.ts';
import { directions as readDirections, inputs, materialize } from '../materialize.ts';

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
const project = path.join(root, 'Shot.mapgyver');
const extent = { width: 640, height: 360 };
let token;
let stage = 'install';
async function until(test) {
	const deadline = Date.now() + 10000;
	do {
		await refresh();
		if (test()) return;
		await delay(60);
	} while (Date.now() < deadline);
	throw new Error('Timed out during ' + stage);
}
const invoke = (command, args) =>
	page.evaluate(
		([name, params]) => window.__TAURI_INTERNALS__.invoke(name, params),
		[command, args]
	);
async function sample(reference, label, matches) {
	stage = label;
	const deadline = Date.now() + 12000;
	let rgb;
	while (Date.now() < deadline) {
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
			assert.deepEqual(JSON.parse(response.headers.get('x-gc-preview-extent')), extent);
			const bytes = Buffer.from(await response.arrayBuffer());
			rgb = await page.evaluate(async (data) => {
				const image = await createImageBitmap(
					new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
				);
				const ctx = document.createElement('canvas').getContext('2d');
				ctx.drawImage(image, -Math.floor(image.width / 2), -Math.floor(image.height / 2));
				image.close();
				return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
			}, bytes.toString('base64'));
			if (matches(rgb)) {
				if (label === 'generated-opening') {
					const coverage = await page.evaluate(async (data) => {
						const image = await createImageBitmap(
							new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], {
								type: 'image/jpeg'
							})
						);
						const ctx = document.createElement('canvas').getContext('2d');
						ctx.drawImage(image, 0, 0, 160, 90);
						image.close();
						const pixels = ctx.getImageData(0, 0, 160, 90).data;
						let red = 0;
						for (let i = 0; i < pixels.length; i += 4)
							if (
								pixels[i] > 80 &&
								pixels[i] > pixels[i + 1] * 1.8 &&
								pixels[i] > pixels[i + 2] * 1.8
							)
								red++;
						return red;
					}, bytes.toString('base64'));
					assert(coverage > 5, 'Opening camera missed the red ball');
					proof.openingRedPixelsAt160x90 = coverage;
				}
				await writeFile(path.join(root, label + '.jpg'), bytes);
				proof.cases.push({ stage, rgb, extent });
				return rgb;
			}
		}
		await delay(120);
	}
	throw Error('Incorrect center pixel ' + JSON.stringify(rgb));
}
const edit = (payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation: 'edit', payload });
// This disposable test media exercises Golden's field bindings. A product apply
// action must stage the entire change separately and commit a single history step.
async function renderPose(pose, label, matches) {
	stage = label;
	const { reference } = await edit({
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label
	});
	await edit({
		kind: 'ConfigureMediaResolution',
		media: reference.media,
		size: { kind: 'Fixed', extent }
	});
	await refresh();
	const settings = child(child(node(reference.media), 'parameters'), 'extension_settings');
	const objects = child(settings, 'objects');
	const apply = async (n, fields) => {
		for (const [id, value] of Object.entries(fields)) await set(child(n, id), value);
	};
	await apply(child(settings, 'camera'), pose.camera);
	for (const [i, obj] of pose.objects.entries()) {
		if (i > 0) {
			await intent({
				kind: 'createUserItem',
				parent: objects.node_id,
				node_type: 'golden.extension.row',
				initial_params: []
			});
			await until(() => children(node(objects.uuid)).length === i + 1);
		}
		await apply(children(node(objects.uuid))[i], obj);
	}
	await refresh();
	await delay(350);
	await sample(reference, label, matches);
}
try {
	token = await session();
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').waitFor();
	const { status } = await invoke('manage_extensions', { request: { kind: 'status' } });
	const active = status.active['studio.previs'];
	assert(active, JSON.stringify(status.diagnostics));
	assert.equal(active.selection.digest, proof.archives['studio.previs']);
	stage = 'create';
	const { reference: color } = await edit({
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.previs:source',
		label: 'Previs'
	});
	const media = color.media;
	await edit({ kind: 'ConfigureMediaResolution', media, size: { kind: 'Fixed', extent } });
	await refresh();
	const outputs = children(child(node(media), 'channels'));
	assert.deepEqual(
		outputs.map((n) => n.decl_id),
		['view/color', 'view/depth']
	);
	assert.equal(outputs[0].uuid, color.channel);
	assert.equal(outputs[1].meta.enabled, false);
	const depth = { media, channel: outputs[1].uuid };
	const settings = child(child(node(media), 'parameters'), 'extension_settings');
	const subject = collectionRows(children, child(settings, 'objects'))[0];
	const render = child(settings, 'render');
	const orange = ([r, g, b]) => r > g + 25 && g > b;
	await sample(color, 'shaded', orange);
	await intent({ kind: 'patchMeta', node: outputs[1].node_id, patch: { enabled: true } });
	const gray = (rgb) => Math.max(...rgb) - Math.min(...rgb) < 6;
	const near = await sample(depth, 'depth', (rgb) => gray(rgb) && rgb[0] > 25 && rgb[0] < 170);
	await set(child(child(settings, 'depth'), 'invert'), { Bool: true });
	await sample(depth, 'inverted', (rgb) => gray(rgb) && rgb[0] > near[0] + 30);
	await set(child(render, 'style'), { Int: 2 });
	await sample(color, 'wire', (rgb) => !orange(rgb));
	await set(child(render, 'style'), { Int: 0 });
	await sample(color, 'restored', orange);
	stage = 'timeline';
	const timeline = children(node(media)).find((n) => n.node_type === 'golden.timeline.sequence');
	const open = async (label) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		const row = page
			.locator(
				'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
			)
			.first();
		await row.getByRole('button', { name: label, exact: true }).click();
	};
	await open('Open Sequence Editor');
	const editor = page.locator(
		'[data-panel-id="timeline"][data-editor-sequence="' + timeline.uuid + '"]'
	);
	await editor.waitFor();
	const insert = async (surface, ratio) => {
		const rect = await surface.boundingBox();
		assert(rect);
		await surface.dblclick({
			position: { x: Math.round(rect.width * ratio), y: Math.round(rect.height / 2) }
		});
	};
	const items = (parent, type) =>
		children(parent).filter((n) => n.node_type === 'golden.timeline.' + type);
	const cues = () =>
		items(child(node(timeline.uuid), 'cues'), 'cue').sort(
			(a, b) => seconds(a, 'time_ms') - seconds(b, 'time_ms')
		);
	const seconds = (n, id) => child(n, id).data.param.value.Float / 1000;
	const directions = child(settings, 'directions');
	await set(child(directions, 'description'), {
		Str: 'Only one red sphere named ball moves from left to right. Exactly one position action. No other objects.'
	});
	for (const [index, x] of [0.2, 0.6].entries()) {
		await insert(editor.getByRole('button', { name: 'Cue bar insertion area' }), x);
		await until(() => cues().length === index + 1);
		const fields = child(cues()[index], 'extension_settings');
		await set(child(fields, 'scene'), {
			Str: index ? 'End on the right.' : 'Ball starts on the left.'
		});
		await set(child(fields, 'motion'), {
			Str: index ? 'Stop moving.' : 'Move to the right by the next cue.'
		});
		await set(child(fields, 'camera'), { Str: index ? 'Close-up' : 'Wide shot' });
		await set(child(fields, 'cut'), { Bool: index === 1 });
	}
	stage = 'block';
	await editor.getByRole('group', { name: 'Add layer' }).getByRole('button').click();
	await page.getByRole('menuitem', { name: 'Animation', exact: true }).click();
	const layers = () => items(node(timeline.uuid), 'clips');
	await until(() => layers().length === 1);
	await insert(editor.locator('[data-clip-layer]'), 0.3);
	const clips = () => items(layers()[0], 'clip');
	await until(() => clips().length === 1);
	const clip = clips()[0].uuid;
	const track = children(child(child(node(clip), 'extension_settings'), 'tracks'))[0];
	assert(child(track, 'weight'));
	stage = '3D viewport';
	await open('Open 3D Editor');
	const panel = page.locator('[data-panel-id="scene-editor"]');
	await panel.getByRole('application', { name: 'Scene 3D viewport' }).waitFor();
	await panel
		.locator('[role="treeitem"][data-tree-node-id="' + subject.node_id + '"] .outliner-item-label')
		.click();
	const brief = () => {
		const root = node(directions.uuid);
		return {
			description: child(root, 'description').data.param.value.Str,
			seed: child(root, 'seed').data.param.value.Int,
			duration: seconds(node(timeline.uuid), 'duration_ms'),
			cues: cues().map((c) => {
				const fields = child(c, 'extension_settings');
				const value = (k) => child(fields, k).data.param.value;
				return {
					at: seconds(c, 'time_ms'),
					scene: value('scene').Str,
					motion: value('motion').Str,
					camera: value('camera').Str,
					cut: value('cut').Bool
				};
			})
		};
	};
	const input = brief();
	assert.deepEqual(
		input.cues.map((c) => c.cut),
		[false, true]
	);
	proof.brief = input;
	stage = 'persistence';
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await until(() => !node(media));
	assert.equal((await post('project-load', { path: project })).path, project);
	await until(() => node(media) && node(clip));
	assert.deepEqual(brief(), input);
	assert(node(subject.uuid) && node(track.uuid) && node(depth.channel).meta.enabled);
	await sample(color, 'reopened', orange);
	proof.editors = {
		timeline: timeline.uuid,
		block: clip,
		track: track.uuid,
		object: subject.uuid,
		reopened: true
	};
	const op = (operation, payload) =>
		intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
	const capture = () => op('extensionInputs', { media, ...inputs });
	let snapshot;
	const model = process.argv[3];
	if (model === '--replay') {
		const previous = JSON.parse(
			await readFile('docs/progress/evidence/previs-authoring-2026-12-21.json', 'utf8')
		);
		assert.equal(previous.brief.duration, input.duration);
		assert.deepEqual(
			previous.brief.cues.map((c) => c.cut),
			input.cues.map((c) => c.cut)
		);
		snapshot = await capture();
		proof.replay = previous.local.proposal;
	} else if (model) {
		stage = 'local AI';
		const graph = await post('snapshot', { scope: 'wholeGraph' });
		const providers = graph.nodes.find((n) => n.decl_id === 'ai_providers');
		assert.equal(child(providers, 'provider').data.param.value.Enum, 'lm_studio');
		await set(child(child(providers, 'lm_studio'), 'model'), { Str: model });
		const request = {
			id: randomUUID(),
			selection: active.selection,
			generation: active.generation,
			project: String(graph.project_generation),
			service: 'studio.previs.plan@1',
			input,
			images: []
		};
		if (process.argv[4] === '--review') {
			// A missing motion and an off-axis first camera. Only the synthetic
			// output channel rendered in this fresh test profile can be shared.
			const previous = {
				objects: [
					{
						id: 'ball',
						shape: 'sphere',
						position: [-3, 1, 0],
						rotation: [0, 0, 0],
						size: [2, 2, 2],
						color: [1, 0, 0]
					}
				],
				cameras: [
					{ cue: 0, eye: [9, 2, -9], target: [9, 1, 0], fov: 36 },
					{ cue: 1, eye: [3, 2, -5], target: [3, 1, 0], fov: 30 }
				],
				actions: []
			};
			const still = { ...input, cues: input.cues.map((c) => ({ ...c, motion: '' })) };
			await renderPose(initialPose(previous, still), 'before-review', ([r, g]) => r < g * 1.3);
			request.input = { ...input, previous, openingFrame: true, visual_review: true };
			request.images = [await readFile(path.join(root, 'before-review.jpg'), 'base64')];
			proof.review = {
				...JSON.parse(prepare(request.input).input).repair,
				images: request.images.length
			};
			assert.match(proof.review.diagnostics[0], /No actions/);
			stage = 'review';
		}
		snapshot = await capture();
		request.input = { ...request.input, ...readDirections(snapshot) };
		request.selection = snapshot.guard.owner.selection;
		request.generation = snapshot.guard.owner.generation;
		const result = await invoke('generate_ai', { request });
		const { proposal, issues } = result.output;
		proof.local = { model, usage: result.usage, proposal, issues };
		await writeFile(path.join(root, 'local.json'), JSON.stringify(proof.local, null, 2));
		assert.deepEqual(issues, []);
		assert.deepEqual(problems(proposal, input), []);
		assert(proposal.actions.length > 0);
		assert(result.usage.inputTokens > 0 && result.usage.outputTokens > 0);
		await refresh();
		assert.deepEqual(brief(), input);
		assert.equal(child(node(subject.uuid), 'key').data.param.value.Str, 'subject');
	}
	const proposal = proof.replay ?? proof.local?.proposal;
	if (proposal) {
		stage = 'stage and apply';
		const directions = readDirections(snapshot);
		assert.deepEqual(
			snapshot.timeline.cues.map((c) => c.id),
			cues().map((c) => c.uuid)
		);
		assert.deepEqual(
			directions.cues.map((c) => ({ ...c, at: Math.round(c.at * 60) })),
			input.cues.map((c) => ({ ...c, at: Math.round(c.at * 60) }))
		);
		const patch = {
			media,
			guard: snapshot.guard,
			...materialize(proposal, directions, snapshot.timeline.fps)
		};
		await op('validateExtensionPatch', patch);
		assert.deepEqual(snapshot, await op('extensionInputs', { media, ...inputs }));
		await op('applyExtensionPatch', patch);
		await until(() => !node(subject.uuid) && !node(clip));
		assert.deepEqual(brief(), input);
		const check = () => {
			const rows = collectionRows(children, child(node(settings.uuid), 'objects'));
			assert.equal(rows.length, 1);
			assert.equal(child(rows[0], 'key').data.param.value.Str, proposal.objects[0].id);
			const groups = layers();
			assert.equal(groups.length, 2);
			const action = items(groups[1], 'clip')[0];
			const channels = children(child(child(action, 'extension_settings'), 'tracks'));
			const target = child(channels[0], 'target').data.param.value.Str;
			assert.equal(target, proposal.actions[0].target);
			assert.equal(child(channels[0], 'property').data.param.value.Enum, 'Position');
			assert.equal(child(channels[0], 'weight').node_type, 'animation_curve');
			assert.equal(items(groups[0], 'clip').length, 3);
			assert(node(depth.channel).meta.enabled);
			return {
				object: rows[0].uuid,
				action: action.uuid,
				track: channels[0].uuid,
				target,
				cameraBlocks: items(groups[0], 'clip').map((c) => c.uuid)
			};
		};
		const generated = check();
		const pose = initialPose(proposal, input);
		proof.openingWarnings = pose.warnings;
		assert.equal(pose.objects.length, 1);
		assert.equal(pose.objects[0].shape.Int, 1);
		await delay(350);
		await sample(color, 'generated-opening', (rgb) => Math.max(...rgb) > 10);
		await intent({ kind: 'undo' });
		await until(() => node(subject.uuid) && node(clip) && node(track.uuid));
		assert.deepEqual(brief(), input);
		await sample(color, 'undo', orange);
		await intent({ kind: 'redo' });
		await until(() => node(generated.action));
		assert.deepEqual(check(), generated);
		assert((await post('project-save', { path: project })).ok);
		await post('project-new', {});
		await until(() => !node(media));
		await post('project-load', { path: project });
		await until(() => node(generated.action));
		assert.deepEqual(check(), generated);
		assert.deepEqual(brief(), input);
		proof.replacement = { ...generated, undo: true, redo: true, reopened: true };
	}
	const object = (id, shape, position, size, color) => ({
		id,
		shape,
		position,
		size,
		color,
		rotation: [0, 0, 0]
	});
	const stone = [0.78, 0.68, 0.53];
	const demo = {
		cameras: [{ cue: 0, eye: [4.6, 2.7, -9], target: [0, 1.4, 0], fov: 36 }],
		actions: [],
		objects: [
			object('orb', 'sphere', [0, 1.6, 0], [1.9, 1.9, 1.9], [1, 0.16, 0.04]),
			object('base', 'cylinder', [0, 0.325, 0], [2.5, 0.65, 2.5], stone),
			object('tower', 'cylinder', [-3.4, 1.65, 1], [1.65, 3.3, 1.65], [0.06, 0.28, 0.32]),
			object('spire', 'cone', [2.55, 1.7, 2.3], [2.6, 3.4, 2.6], [0.07, 0.32, 0.39]),
			object('small', 'sphere', [2.6, 0.6, -1.2], [1.2, 1.2, 1.2], [0.98, 0.52, 0.04]),
			...Array.from({ length: 5 }, (_, i) =>
				object(
					'step' + i,
					'box',
					[-4.5 + i * 0.68, (5 - i) * 0.22, -1.45],
					[0.685, (5 - i) * 0.44, 1.45],
					stone
				)
			)
		]
	};
	await renderPose(initialPose(demo, { ...input, cues: [] }), 'primitives', orange);
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
	await page.screenshot({ path: path.join(root, 'failed.png') }).catch(() => {});
	await writeFile(
		path.join(root, 'failure.log'),
		stage + '\n' + native.log() + '\n' + errors.join('\n')
	);
	throw new Error(stage, { cause: error });
} finally {
	await native.close();
}
