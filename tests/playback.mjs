// Run from the repository root with a fresh evidence directory. No model or network required.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
import { materialize } from '../materialize.ts';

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
	{ name: 'previs', directory: 'extensions/previs' },
	{ name: 'fold' }
]);
const { page, base } = native;
const operation = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const edit = (payload) => operation('edit', payload);
const items = (n, type) => children(n).filter((c) => c.node_type === 'golden.timeline.' + type);
const seq = ({ media }) => items(node(media), 'sequence')[0];
const seek = (ref, frame) => set(child(seq(ref), 'position_ms'), { Float: (frame * 1000) / 60 });
const enabled = (n, enabled) => intent({ kind: 'patchMeta', node: n.node_id, patch: { enabled } });
const undo = () => intent({ kind: 'undo' });
async function create(name) {
	const { reference } = await edit({
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.' + name + ':source',
		label: name
	});
	await edit({
		kind: 'ConfigureMediaResolution',
		media: reference.media,
		size: { kind: 'Fixed', extent: { width: 640, height: 360 } }
	});
	await refresh();
	return reference;
}
let token;
proof.samples = {};
const measure = (jpeg) =>
	page.evaluate(async (data) => {
		const image = await createImageBitmap(
			new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
		);
		const canvas = document.createElement('canvas');
		canvas.width = 320;
		canvas.height = 180;
		const ctx = canvas.getContext('2d');
		ctx.drawImage(image, 0, 0, 320, 180);
		image.close();
		const p = ctx.getImageData(0, 0, 320, 180).data;
		let red = 0,
			sum = 0,
			vertical = 0;
		for (let i = 0; i < p.length; i += 4)
			if (p[i] > 80 && p[i] > 1.8 * p[i + 1] && p[i] > 1.8 * p[i + 2]) {
				sum += (i / 4) % 320;
				vertical += Math.floor(i / (320 * 4));
				red++;
			}
		const mid = (90 * 320 + 160) * 4;
		return {
			y: red ? Number((vertical / red).toFixed(2)) : null,
			x: red ? Number((sum / red).toFixed(2)) : null,
			red,
			floor: p[(150 * 320 + 88) * 4],
			rgb: [...p.slice(mid, mid + 3)]
		};
	}, jpeg);
async function check(reference, label, match) {
	const deadline = Date.now() + 9000;
	let last;
	await delay(150);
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
			last = await measure(bytes.toString('base64'));
			if (match(last)) {
				proof.samples[label] = last;
				console.log(label, last);
				await writeFile(path.join(root, label + '.jpg'), bytes);
				return last;
			}
		}
		await delay(120);
	} while (Date.now() < deadline);
	throw Error(label + ' ' + JSON.stringify(last));
}

try {
	token = await session();
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').waitFor();
	const ref = await create('previs');
	const { media } = ref;
	const settings = child(child(node(media), 'parameters'), 'extension_settings');
	await set(child(child(settings, 'directions'), 'description'), {
		Str: 'Move the red ball, then cut closer.'
	});
	const cues = () => items(child(seq(ref), 'cues'), 'cue');
	let cut;
	for (const t of [18, 6]) {
		const before = cues().map((n) => n.uuid);
		await intent({
			kind: 'createUserItem',
			parent: child(seq(ref), 'cues').node_id,
			node_type: 'golden.timeline.cue',
			initial_params: []
		});
		await refresh();
		const cue = cues().find((c) => !before.includes(c.uuid));
		await set(child(cue, 'time_ms'), { Float: t * 1000 });
		const fields = child(cue, 'extension_settings');
		await set(child(fields, 'cut'), { Bool: t === 18 });
		await set(child(fields, 'motion'), { Str: t === 6 ? 'Move across' : 'Stop' });
		if (t === 18) cut = cue.uuid;
	}
	await refresh();
	const { guard, input } = await operation('mediaGenerationInputs', { media });
	assert.equal(input.fps, 60);
	const proposal = {
		objects: [
			{
				id: 'ball',
				shape: 'sphere',
				position: [-1, 1, 0],
				rotation: [0, 0, 0],
				size: [2, 2, 2],
				color: [1, 0, 0]
			}
		],
		cameras: [
			{ cue: 0, eye: [0, 2, -8], target: [0, 1, 0], fov: 55 },
			{ cue: 1, eye: [0, 2, -5], target: [0, 1, 0], fov: 55 }
		],
		actions: [
			{ target: 'ball', channel: 'position', start: 6, end: 18, from: [-1, 1, 0], to: [1, 1, 0] },
			{ target: 'ball', channel: 'size', start: 12, end: 18, from: [2, 2, 2], to: [2.4, 2.4, 2.4] }
		]
	};
	const frames = [0, 360, 540, 720, 900, 1079, 1080, 1440];
	const stageFrames = (guard, proposal, frames) =>
		page.evaluate(
			(request) =>
				window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|stage_frames', {
					request: { ...request, id: crypto.randomUUID() }
				}),
			{ media, guard, proposal, frames }
		);
	const stage = await stageFrames(guard, proposal, frames);
	const expected = (proof.review = {});
	for (const [i, frame] of frames.entries()) expected[frame] = await measure(stage[i]);
	console.log('review', expected);
	assert(expected[0].red > 100 && expected[1080].red > expected[1079].red * 1.9);
	assert(Math.abs(expected[0].x - expected[720].x) > 15);
	await operation('applyExtensionPatch', {
		media,
		guard,
		...materialize(proposal, input, input.fps)
	});
	await refresh();
	const like =
		(frame) =>
		({ x, red }) =>
			Math.abs(x - expected[frame].x) < 2 && Math.abs(red / expected[frame].red - 1) < 0.08;
	for (const frame of frames) {
		await seek(ref, frame);
		await check(ref, 'frame-' + frame, like(frame));
	}
	// Regrouping must leave playback unchanged, including simultaneous tracks.
	const directions = child(node(settings.uuid), 'directions');
	await set(child(directions, 'layers'), { Enum: 'Combined' });
	await set(child(directions, 'blocks'), { Enum: 'Whole animation' });
	await seek(ref, 900);
	await check(ref, 'combined-motion', like(900));
	await set(child(directions, 'blocks'), { Enum: 'Actions' });
	await seek(ref, 1080);
	await check(ref, 'combined-cut', like(1080));
	await set(child(node(cut), 'time_ms'), { Float: 22000 });
	await refresh();
	await seek(ref, 840);
	await check(ref, 'moved-middle', like(720));
	await seek(ref, 1080);
	await check(ref, 'moved-wide', like(900));
	await seek(ref, 1320);
	await check(ref, 'moved-cut', like(1080));
	await undo();
	await refresh();
	assert.equal(child(node(cut), 'time_ms').data.param.value.Float, 18000);
	await seek(ref, 720);
	const layer = items(seq(ref), 'clips')[1];
	const clip = items(layer, 'clip')[0];
	for (const item of [clip, layer]) {
		await enabled(item, false);
		await check(ref, 'disabled-' + item.node_type, like(0));
		await undo();
		await check(ref, 'undo-' + item.node_type, like(720));
	}
	const track = children(child(child(clip, 'extension_settings'), 'tracks'))[0];
	const endKey = children(child(track, 'weight')).find(
		(n) => child(n, 'position')?.data.param.value.Float === 1
	);
	await set(child(endKey, 'value'), { Float: 0 });
	await check(ref, 'curve-edited', like(0));
	await undo();
	await check(ref, 'curve-restored', like(720));
	const motionTiming = child(clip, 'timing');
	await set(child(motionTiming, 'length_ms'), { Float: 6000 });
	await check(
		ref,
		'shortened',
		({ x, red }) => Math.abs(x - expected[1079].x) < 2 && red < expected[1079].red * 0.8
	);
	await undo();
	await set(child(motionTiming, 'fade_out_ms'), { Float: 12000 });
	await check(ref, 'fading', ({ x }) => x > 145 && x < 151);
	await seek(ref, 1080);
	await check(ref, 'released', ({ x, red }) => x < 130 && red > expected[1079].red * 1.9);
	await undo();
	await seek(ref, 360);
	await set(child(seq(ref), 'play'), { Trigger: [] });
	await check(ref, 'playing', ({ x }) => x > 140 && x < 178);
	await set(child(seq(ref), 'pause'), { Trigger: [] });
	await seek(ref, 0);
	const { reference: parent } = await edit({
		kind: 'CreateMedia',
		media_kind: 'Sequence',
		label: 'Parent'
	});
	await edit({
		kind: 'ConfigureMediaResolution',
		media: parent.media,
		size: { kind: 'Fixed', extent: { width: 640, height: 360 } }
	});
	await refresh();
	await intent({
		kind: 'createUserItem',
		parent: seq(parent).node_id,
		node_type: 'mapgyver.sequence.media_layer',
		initial_params: []
	});
	await refresh();
	const parentLayer = children(seq(parent)).find(
		(n) => n.node_type === 'mapgyver.sequence.media_layer'
	);
	await edit({
		kind: 'DropSequenceSource',
		layer: parentLayer.uuid,
		source: ref.channel,
		start_ms: 3000,
		copy: false
	});
	await refresh();
	const block = children(node(parentLayer.uuid)).find(
		(n) => n.node_type === 'mapgyver.sequence.media_block'
	);
	const timing = child(child(block, 'parameters'), 'parameters/timing');
	await set(child(timing, 'length_ms'), { Float: 20000 });
	await set(child(timing, 'offset_ms'), { Float: 6000 });
	for (const frame of [720, 1080]) {
		await seek(parent, frame - 180);
		await check(parent, 'nested-' + frame, like(frame));
	}
	await refresh();
	assert.equal(child(seq(ref), 'position_ms').data.param.value.Float, 0);
	await check(ref, 'standalone', like(0));
	const fold = await create('fold');
	const start = await operation('extensionInputs', {
		media: fold.media,
		settings: [['paper', 'ink']],
		cueFields: [['instruction']]
	});
	const tint = (label, startFrame, initial, final) => ({
		label,
		startFrame,
		endFrame: startFrame + 240,
		fields: {
			creases: {
				collection: [
					{ initial: { parameter: { Vec3: initial } }, final: { parameter: { Vec3: final } } }
				]
			}
		}
	});
	await operation('applyExtensionPatch', {
		media: fold.media,
		guard: start.guard,
		settings: {},
		layers: [
			{
				label: 'Tint',
				fields: {},
				clips: [tint('Wash', 0, [0, 1, 0], [1, 0, 0]), tint('Blue', 120, [0, 0, 1], [0, 0, 1])]
			}
		]
	});
	await refresh();
	for (const [frame, test] of [
		[0, ([r, g, b]) => g > 180 && r < 50 && b < 50],
		[60, ([r, g, b]) => g > r && r > 40 && b < 50],
		[180, ([r, g, b]) => b > 100 && r > 75 && g > 40 && r > g],
		[360, ([r, g, b]) => b > 180 && g < 50 && r < 50]
	]) {
		await seek(fold, frame);
		await check(fold, 'ink-' + frame, ({ rgb }) => test(rgb));
	}
	const project = path.join(root, 'Playback.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await refresh();
	assert(!node(media));
	await post('project-load', { path: project });
	await refresh();
	assert(node(clip.uuid) && node(endKey.uuid));
	await seek(ref, 540);
	await check(ref, 'reopened', like(540));
	await seek(parent, 900);
	await check(parent, 'reopened-nested', like(1080));
	// A cone's silhouette distinguishes a half turn from the long way around.
	await set(child(child(node(cut), 'extension_settings'), 'cut'), { Bool: false });
	const next = await operation('mediaGenerationInputs', { media });
	const turn = {
		objects: [
			{ ...proposal.objects[0], shape: 'cone', position: [0, 1.5, 0], rotation: [0, 0, 155] }
		],
		cameras: [0, 1].map((cue) => ({
			cue,
			eye: [0, 1.5, cue ? -5 : -9],
			target: [0, 1.5, 0],
			fov: 48
		})),
		actions: [
			{
				target: 'ball',
				channel: 'rotation',
				start: 6,
				end: 18,
				from: [0, 0, 155],
				to: [0, 0, -155]
			},
			{ target: 'ball', channel: 'color', start: 18, end: 20, from: [1, 0, 0], to: [0, 1, 0] }
		]
	};
	const pivots = [360, 540, 720, 900, 1080];
	const shots = await stageFrames(next.guard, turn, pivots);
	proof.turn = {};
	await operation('applyExtensionPatch', {
		media,
		guard: next.guard,
		...materialize(turn, next.input, 60)
	});
	await refresh();
	for (const [i, frame] of pivots.entries()) {
		const staged = (proof.turn[frame] = await measure(shots[i]));
		assert(staged.y < 87 && staged.red > 100, JSON.stringify(staged));
		await seek(ref, frame);
		await check(
			ref,
			'turn-' + frame,
			({ x, y, red }) =>
				Math.abs(x - staged.x) < 2 &&
				Math.abs(y - staged.y) < 2 &&
				Math.abs(red / staged.red - 1) < 0.08
		);
	}
	assert(proof.turn[1080].red > proof.turn[360].red * 2);
	await seek(ref, 1200);
	await check(ref, 'recolored', ({ rgb: [r, g, b] }) => g > 100 && g > r * 1.5 && g > b * 1.5);
	const depth = child(child(node(media), 'channels'), 'view/depth');
	assert(!depth.meta.enabled);
	await enabled(depth, true);
	const gray = (rgb) => Math.max(...rgb) - Math.min(...rgb) < 6;
	const depthRef = { media, channel: depth.uuid };
	const close = await check(
		depthRef,
		'depth-close',
		({ rgb }) => gray(rgb) && rgb[0] > 25 && rgb[0] < 145
	);
	await seek(ref, 360);
	await check(
		depthRef,
		'depth-wide',
		({ rgb }) => gray(rgb) && rgb[0] > close.rgb[0] + 15 && rgb[0] < 200
	);
	// Retarget an existing color block to a light using ordinary track parameters.
	const actions = items(items(seq(ref), 'clips')[1], 'clip');
	const colorTrack = children(child(child(actions[1], 'extension_settings'), 'tracks'))[0];
	await set(child(colorTrack, 'target'), { Str: 'world' });
	await set(child(colorTrack, 'property'), { Enum: 'Intensity' });
	await set(child(colorTrack, 'from'), { Vec3: [0, 0, 0] });
	await set(child(colorTrack, 'to'), { Vec3: [4, 0, 0] });
	await seek(ref, 1080);
	const dim = await check(ref, 'dim', ({ floor }) => floor < proof.samples['turn-1080'].floor - 20);
	await seek(ref, 1200);
	await check(ref, 'lit', ({ floor }) => floor > dim.floor + 70);
	proof.cases = ['previs', 'fold'];
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
} catch (error) {
	console.error(error, errors, native.log().slice(-1250));
	throw error;
} finally {
	await native.close();
}
