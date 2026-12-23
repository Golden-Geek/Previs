// Verify the shipped archive through MapGyver's public automation and preview endpoints.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runColorHost } from '../../../apps/mapgyver/tests/headless/extension-color-host.mjs';
import { materialize } from '../materialize.ts';
import { collectionRows } from './rows.mjs';

const [output, mode, ...extra] = process.argv.slice(2);
assert(
	output && (!mode || mode === '--desktop') && !extra.length,
	'Pass a fresh evidence directory and optionally --desktop'
);
assert(
	process.env.MAPGYVER_TEST_BINARY,
	'Set MAPGYVER_TEST_BINARY to a built or installed MapGyver'
);
const executable = path.resolve(process.env.MAPGYVER_TEST_BINARY);
const archive = path.resolve(
	process.env.MAPGYVER_TEST_PREVIS_ARCHIVE ??
		'extensions/previs/dist/Previs-0.28.0.golden-extension'
);
const root = path.resolve(output);
await mkdir(root);
const hash = (data) => createHash('sha256').update(data).digest('hex');
const proof = {
	platform: process.platform,
	hostMode: mode ? 'desktop' : 'headless',
	runnerArchitecture: process.arch,
	host: hash(await readFile(executable)),
	archive: hash(await readFile(archive)),
	frames: {}
};
const project = path.join(root, 'Portable Shot.mapgyver');
await runColorHost(
	root,
	'host',
	['--install-extension', archive],
	async ({ report, post, intent, media, frame }) => {
		const active = report.status.active['studio.previs'];
		assert(active, JSON.stringify(report.status.diagnostics));
		assert.equal(active.selection.digest, proof.archive);
		const { reference: color } = await media({
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.previs:source',
			label: 'Portable Shot'
		});
		const extent = { width: 640, height: 360 };
		await media({
			kind: 'ConfigureMediaResolution',
			media: color.media,
			size: { kind: 'Fixed', extent }
		});
		let nodes;
		const refresh = async () => {
			nodes = (await post('snapshot', { scope: 'wholeGraph' })).nodes;
		};
		const find = (uuid) => nodes.find((n) => n.uuid === uuid);
		const children = (n) => n.children.map((id) => nodes.find((row) => row.node_id === id));
		const child = (n, key) => children(n).find((row) => row.decl_id === key);
		const set = (n, value) =>
			intent({ kind: 'setParam', node: n.node_id, value, behaviour: 'Append' });
		const invoke = (operation, payload) =>
			intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
		await refresh();
		const item = () => find(color.media);
		const channels = child(item(), 'channels');
		const depthNode = child(channels, 'view/depth');
		const depth = { media: color.media, channel: depthNode.uuid };
		assert.equal(child(channels, 'view/color').uuid, color.channel);
		assert.equal(depthNode.meta.enabled, false);
		await intent({ kind: 'patchMeta', node: depthNode.node_id, patch: { enabled: true } });
		const sample = async (label, reference, expected) => {
			const image = await frame(label, reference, expected);
			proof.frames[label] = hash(image);
			await writeFile(path.join(root, label + '.jpg'), image);
			return image;
		};
		await sample('color', color, [152, 88, 60]);
		await sample('depth', depth, [133, 133, 133]);
		const settings = child(child(item(), 'parameters'), 'extension_settings');
		const inverted = child(child(settings, 'depth'), 'invert');
		await set(inverted, { Bool: true });
		await sample('inverted', depth, [226, 226, 226]);
		await intent({ kind: 'undo' });
		await sample('depth-restored', depth, [133, 133, 133]);

		if (process.platform !== 'win32') {
			// The portable 3D Editor uses its own projection of the same geometry.
			const view = { kind: 'BrowserParticleView', reference: color, view: randomUUID() };
			const orange = ([r, g, b]) => r > g + 25 && g > b && b < 90;
			const opening = await sample('editor-camera', view, orange);
			const target = child(child(settings, 'camera'), 'target');
			await set(target, { Vec3: [100, 1, 0] });
			await sample('output-camera-away', color, [251, 216, 176]);
			const stationary = await sample('editor-camera-with-output-away', view, orange);
			assert.deepEqual(stationary, opening);
			assert.notEqual(proof.frames['output-camera-away'], proof.frames.color);
			await intent({ kind: 'undo' });
			await sample('output-camera-restored', color, [152, 88, 60]);
		}

		const timeline = () => children(item()).find((n) => n.node_type === 'golden.timeline.sequence');
		const cues = () => child(timeline(), 'cues');
		await intent({
			kind: 'createUserItem',
			parent: cues().node_id,
			node_type: 'golden.timeline.cue',
			initial_params: []
		});
		await refresh();
		const { uuid: cueId } = children(cues()).find((n) => n.node_type === 'golden.timeline.cue');
		await set(child(find(cueId), 'time_ms'), { Float: 2000 });
		const camera = child(child(find(cueId), 'extension_settings'), 'camera');
		await set(camera, { Str: 'Hold the wide view' });
		const { guard, input } = await invoke('mediaGenerationInputs', { media: color.media });
		assert.deepEqual(input.frameSize, extent);
		assert.equal(input.cues[0].at, 2);
		assert.equal(input.cues[0].camera, 'Hold the wide view');

		// Replay a compact proposal so the result does not depend on network or account state.
		const composition = materialize(
			{
				objects: [
					{
						id: 'ball',
						shape: 'sphere',
						position: [-2, 1, 0],
						rotation: [0, 0, 0],
						size: [2, 2, 2],
						color: [1, 0, 0]
					}
				],
				cameras: [{ cue: 0, eye: [0, 1, -8], target: [0, 1, 0], fov: 50 }],
				actions: [
					{ target: 'ball', channel: 'position', start: 2, end: 4, from: [-2, 1, 0], to: [2, 1, 0] }
				]
			},
			input,
			input.fps
		);
		// Use the vector endpoint fields shared by the released and current archives.
		for (const { clips } of composition.layers)
			for (const { fields } of clips)
				fields.tracks.collection = fields.tracks.collection.map(
					({ scalar_from, scalar_to, color_from, color_to, ...row }) => row
				);
		const patch = { media: color.media, guard, ...composition };
		await invoke('validateExtensionPatch', patch);
		await invoke('applyExtensionPatch', patch);
		await refresh();
		assert(find(cueId), 'Applying a scene must preserve the authored cue');
		const position = () => child(timeline(), 'position_ms');
		const poseAt = async (ms, x) => {
			await set(position(), { Float: ms });
			const { motion } = await invoke('spatialScene', { media: item().node_id });
			const rows = collectionRows(children, child(find(settings.uuid), 'objects'));
			assert.equal(rows.length, 1);
			assert.equal(child(rows[0], 'key').data.param.value.Str, 'ball');
			const field = child(rows[0], 'position');
			const pose = (motion.pose[field.node_id] ?? field.data.param.value).Vec3;
			assert(
				pose.every((v, i) => Math.abs(v - [x, 1, 0][i]) < 0.0001),
				JSON.stringify(pose)
			);
		};
		await poseAt(2000, -2);
		await poseAt(3000, 0);
		await poseAt(4000, 2);
		await set(position(), { Float: 3000 });
		assert((await post('project-save', { path: project })).ok);
		await post('project-new', {});
		await refresh();
		assert(!find(cueId));
		await post('project-load', { path: project });
		await refresh();
		assert(find(cueId));
		assert(find(depthNode.uuid).meta.enabled);
		await poseAt(3000, 0);
		proof.cue = { seconds: 2, camera: 'Hold the wide view', reopened: true };
		proof.frameSize = extent;
	},
	{ executable, desktop: mode === '--desktop' }
);
assert.equal(hash(await readFile(executable)), proof.host);
await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
