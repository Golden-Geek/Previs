// Verify the installed archive through MapGyver's public automation and preview endpoints.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runColorHost } from '../../../apps/mapgyver/tests/headless/extension-color-host.mjs';

const [output, mode, ...extra] = process.argv.slice(2);
assert(
	output && (!mode || mode === '--desktop') && !extra.length,
	'Pass a fresh folder and optionally --desktop'
);
const { MAPGYVER_TEST_BINARY, MAPGYVER_TEST_PREVIS_ARCHIVE } = process.env;
assert(
	MAPGYVER_TEST_BINARY && MAPGYVER_TEST_PREVIS_ARCHIVE,
	'Set MAPGYVER_TEST_BINARY and MAPGYVER_TEST_PREVIS_ARCHIVE'
);
const executable = path.resolve(MAPGYVER_TEST_BINARY);
const archive = path.resolve(MAPGYVER_TEST_PREVIS_ARCHIVE);
const root = path.resolve(output);
const starter = (name) => path.resolve(import.meta.dirname, '../examples', name + '.mapgyver');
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

await runColorHost(
	root,
	'host',
	['--install-extension', archive],
	async ({ report, post, intent, media, frame }) => {
		const active = report.status.active['studio.previs'];
		assert(active, JSON.stringify(report.status.diagnostics));
		assert.equal(active.selection.digest, proof.archive);
		let nodes;
		const refresh = async () => {
			nodes = (await post('snapshot', { scope: 'wholeGraph' })).nodes;
		};
		const children = (n) => (n.children ?? []).map((id) => nodes.find((row) => row.node_id === id));
		const child = (n, key) => children(n).find((row) => row.decl_id === key);
		const find = (label) =>
			nodes.find((n) => n.node_type === 'mapgyver.media' && n.meta.label === label);
		const set = (n, value) =>
			intent({ kind: 'setParam', node: n.node_id, value, behaviour: 'Append' });
		const channel = (item, view) => ({
			media: item.uuid,
			channel: child(child(item, 'channels'), 'view/' + view).uuid
		});
		const settings = (item) => child(child(item, 'parameters'), 'extension_settings');
		const load = async (project) => {
			assert.equal((await post('project-load', { path: project })).path, project);
			await refresh();
		};
		const sample = async (label, ref, expected, location) => {
			const bytes = await frame(label, ref, expected, location);
			proof.frames[label] = hash(bytes);
			await writeFile(path.join(root, label + '.jpg'), bytes);
		};
		const created = await media({
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.previs:source',
			label: 'New scene'
		});
		await refresh();
		assert.equal(find('New scene').uuid, created.reference.media);
		assert.equal(children(child(settings(find('New scene')), 'entities')).length, 0);

		await load(starter('Depth study'));
		const depthStudy = find('Depth study');
		const color = channel(depthStudy, 'color');
		const depth = channel(depthStudy, 'depth');
		const red = ([r, g, b]) => r > 100 && r > g + 40 && r > b + 40;
		const gray = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) <= 3;
		await sample('color', color, red);
		await sample('depth', depth, (rgb) => gray(rgb) && rgb[0] < 245);
		await sample('depth-background', depth, (rgb) => gray(rgb) && rgb[0] > 248, [0.05, 0.05]);
		const target = child(child(settings(depthStudy), 'camera'), 'target');
		await set(target, { Vec3: [100, 1, 0] });
		await sample('camera-away', color, ([r, , b]) => b > r + 10);
		await intent({ kind: 'undo' });
		await sample('camera-restored', color, red);
		assert.equal(proof.frames.color, proof.frames['camera-restored']);

		await load(starter('Hinged panel'));
		const poseAt = async (ms) => {
			const item = find('Hinged panel');
			await set(child(child(item, 'timeline'), 'position_ms'), { Float: ms });
			const [root] = children(child(settings(item), 'entities'));
			const base = children(root).find((row) => row.meta.label === 'Base');
			const hinge = children(base).find((row) => row.meta.label === 'Hinge');
			const panel = children(hinge).find((row) => row.meta.label === 'Panel');
			const { graph } = await intent({
				kind: 'invokeAppOperation',
				namespace: 'mapgyver.media',
				operation: 'spatialScene',
				payload: { media: item.node_id }
			});
			const pose = graph.find(({ id }) => id === panel.uuid);
			assert.equal(pose.parent, hinge.uuid);
			return pose.origin;
		};
		const opening = await poseAt(0);
		const midpoint = await poseAt(9000);
		assert(Math.hypot(...opening.map((value, i) => value - midpoint[i])) > 1);
		const project = path.join(root, 'Reopened panel.mapgyver');
		assert((await post('project-save', { path: project })).ok);
		assert((await post('project-new', {})).ok);
		await refresh();
		assert(!find('Hinged panel'));
		await load(project);
		assert.deepEqual(await poseAt(9000), midpoint);
		proof.motion = { opening, midpoint, reopened: true };
	},
	{ executable, desktop: mode === '--desktop' }
);

assert.equal(hash(await readFile(executable)), proof.host);
await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
