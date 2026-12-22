import { collectionRows } from './rows.mjs';
// Offline Sequence Editor qualification on two installed packages.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
import { groupedPatch } from './rows.mjs';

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
	},
	{ name: 'fold' }
]);
const { page } = native;
const operation = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const items = (n, type) => children(n).filter((c) => c.node_type === 'golden.timeline.' + type);
const seq = (media) => items(node(media), 'sequence')[0];
const layers = (media) => items(seq(media), 'clips');
const clips = (layer) => items(layer, 'clip');
const cues = (media) => items(child(seq(media), 'cues'), 'cue');
const settings = (media) => child(child(node(media), 'parameters'), 'extension_settings');
const controls = (media) => child(settings(media), 'directions');
async function create(name) {
	const { reference } = await operation('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.' + name + ':source',
		label: name
	});
	await refresh();
	return reference.media;
}
let stage = 'startup';
let editor;
const wait = async (test) => {
	for (let i = 0; i < 80; i++) {
		await refresh();
		if (test()) return;
		await delay(80);
	}
	throw Error('Graph timeout at ' + stage);
};
async function open(media) {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	const row = page
		.locator(
			'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
		)
		.first();
	await row.getByRole('button', { name: 'Open Sequence Editor' }).click();
	editor = page.locator(
		'[data-panel-id="timeline"][data-editor-sequence="' + seq(media).uuid + '"]'
	);
	await editor.getByRole('group', { name: 'Clip grouping' }).waitFor();
}
async function count(rows, blocks) {
	const box = await editor.elementHandle();
	await page.waitForFunction(
		({ box, rows, blocks }) =>
			box.querySelectorAll('[data-clip-layer]').length === rows &&
			box.querySelectorAll('[data-timeline-clip]').length === blocks,
		{ box, rows, blocks }
	);
}
const attrs = (n) => [n.uuid, n.meta.label, n.meta.enabled];
function snapshot(media, persisted = false) {
	return layers(media).map((l) => ({
		layer: attrs(l),
		clips: clips(l).map((c) => {
			const timing = child(c, 'timing');
			// Golden persists curves and keys. Their default range, easing and
			// coordinate controls are recreated. Check their values on reopen.
			const tree = (n, underCurve = false) => {
				const identity = attrs(n);
				if (persisted && underCurve && n.node_type !== 'animation_curve_key')
					identity[0] = n.decl_id;
				return [
					...identity,
					n.data?.param?.value,
					children(n).map((child) => tree(child, underCurve || n.node_type === 'animation_curve'))
				];
			};
			return {
				clip: attrs(c),
				linked: child(c, 'follow_cues').data.param.value.Bool,
				timing: ['start_ms', 'length_ms', 'offset_ms', 'fade_in_ms', 'fade_out_ms'].map((id) =>
					Math.round(child(timing, id).data.param.value.Float * 0.06)
				),
				tracks: tree(child(c, 'extension_settings'))
			};
		})
	}));
}
async function drag(handle, dx) {
	await handle.scrollIntoViewIfNeeded();
	const rect = await handle.boundingBox();
	assert(rect);
	const x = rect.x + rect.width / 2,
		y = rect.y + rect.height * 0.62;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + dx, y, { steps: 10 });
	await page.mouse.up();
}
async function waitForEditEnd() {
	// A snapshot can contain a parameter change while its editor is
	// awaiting endEdit. Keep the next independent change out of that undo step.
	for (let i = 0; i < 80; i++) {
		const { history } = await post('snapshot', { scope: 'wholeGraph' });
		if (!history.active_edit_session) return;
		await delay(60);
	}
	throw Error('Edit session did not finish during ' + stage);
}
async function undo() {
	await waitForEditEnd();
	return intent({ kind: 'undo' });
}
const enable = (n, enabled) => intent({ kind: 'patchMeta', node: n.node_id, patch: { enabled } });
try {
	await session();
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').waitFor();
	stage = 'create';
	const media = await create('previs');
	await set(child(controls(media), 'description'), { Str: 'Two birds and a cloud.' });
	for (const t of [18, 12, 6]) {
		const before = cues(media).map((n) => n.uuid);
		await intent({
			kind: 'createUserItem',
			parent: child(seq(media), 'cues').node_id,
			node_type: 'golden.timeline.cue',
			initial_params: []
		});
		await refresh();
		const cue = cues(media).find((c) => !before.includes(c.uuid));
		await set(child(cue, 'time_ms'), { Float: t * 1000 });
		await set(child(child(cue, 'extension_settings'), 'cut'), { Bool: t === 18 });
	}
	const { guard, input } = await operation('mediaGenerationInputs', { media });
	const objects = ['rook', 'crow', 'cloud'].map((id, i) => ({
		id,
		shape: 'sphere',
		position: [i - 1, 1, 0],
		rotation: [0, 0, 0],
		size: [1, 1, 1],
		color: [1, 0, 0]
	}));
	const proposal = {
		objects,
		cameras: input.cues.map((_, cue) => ({ cue, eye: [0, 1, -7], target: [0, 1, 0], fov: 48 })),
		actions: objects.flatMap(({ id }, index) =>
			[6, 12, 18].map((start, i) => ({
				target: id,
				channel: 'position',
				start,
				end: start + 6,
				from: [index - 1, 1 + i, 0],
				to: [index - 1, 2 + i, 0]
			}))
		)
	};
	proposal.actions.push({
		target: 'rook',
		channel: 'size',
		start: 6,
		end: 12,
		from: [1, 1, 1],
		to: [1.2, 1.2, 1.2]
	});
	await operation('applyExtensionPatch', { media, guard, ...groupedPatch(proposal, input, 60) });
	await refresh();
	const members = () => collectionRows(children, child(settings(media), 'objects'));
	for (const [i, obj] of members().entries())
		await set(child(obj, 'group'), { Str: i === 2 ? 'Sky' : 'Flock' });
	const rook = () => clips(layers(media)[1])[0];
	const track = () => children(child(child(rook(), 'extension_settings'), 'tracks'))[0];
	await set(child(track(), 'to'), { Vec3: [-2, 2, 0] });
	const end = children(child(track(), 'weight')).find(
		(n) => child(n, 'position')?.data.param.value.Float === 1
	);
	await set(child(end, 'value'), { Float: 0.8 });
	await set(child(child(rook(), 'timing'), 'fade_in_ms'), { Float: 250 });
	await refresh();
	const original = snapshot(media);
	const persisted = snapshot(media, true);
	stage = 'open';
	await open(media);
	const choose = async (field, value) => {
		await editor
			.locator('[data-clip-layout="' + field + '"] select')
			.selectOption({ label: value });
		await wait(() => child(controls(media), field).data.param.value.Enum === value);
		await waitForEditEnd();
	};
	const modes = (proof.modes = []);
	for (const [mode, counts] of [
		['Objects', [4, 8, 13, 14]],
		['Groups', [3, 6, 10, 14]],
		['Camera and scene', [2, 4, 7, 14]],
		['Combined', [1, 2, 4, 14]]
	]) {
		await choose('layers', mode);
		for (const [index, unit] of ['Whole animation', 'Shots', 'Cues', 'Actions'].entries()) {
			stage = mode + ' / ' + unit;
			await choose('blocks', unit);
			await count(counts[0], counts[index]);
			await refresh();
			assert.deepEqual(snapshot(media), original);
			modes.push({ mode, unit, rows: counts[0], blocks: counts[index] });
		}
	}
	stage = 'stacked actions';
	await page.screenshot({ path: path.join(root, 'actions.png') });
	const visible = await editor.locator('[data-timeline-clip] .body').evaluateAll((elements) =>
		elements.map((e) => {
			const r = e.getBoundingClientRect();
			const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			return top?.closest('.body') === e;
		})
	);
	assert.equal(visible.length, 14);
	assert(visible.every(Boolean), JSON.stringify(visible));
	proof.hitTargets = visible.length;
	stage = 'source inspection';
	await choose('blocks', 'Whole animation');
	await count(1, 1);
	await editor.getByRole('button', { name: 'Show source clips' }).click();
	await count(4, 14);
	await editor.getByRole('button', { name: 'Return to grouping' }).click();
	await count(1, 1);
	stage = 'collective disable';
	await editor.locator('[data-clip-count="14"] .body').click();
	await editor.getByRole('button', { name: 'Disable 14 clips' }).click();
	await wait(() => layers(media).every((l) => clips(l).every((c) => !c.meta.enabled)));
	await undo();
	await wait(() => layers(media).every((l) => clips(l).every((c) => c.meta.enabled)));
	assert.deepEqual(snapshot(media), original);
	await editor.getByRole('switch', { name: 'Toggle grouped layers' }).click();
	await wait(() => layers(media).every((l) => !l.meta.enabled));
	await undo();
	await wait(() => layers(media).every((l) => l.meta.enabled));
	assert.deepEqual(snapshot(media), original);
	stage = 'conflicts';
	await enable(rook(), false);
	await editor.getByRole('status').filter({ hasText: 'Enabled and disabled' }).waitFor();
	await count(1, 14);
	await undo();
	await count(1, 1);
	await set(child(rook(), 'follow_cues'), { Bool: false });
	await editor.getByRole('status').filter({ hasText: 'Detached' }).waitFor();
	await undo();
	await count(1, 1);
	await enable(layers(media)[1], false);
	await editor.getByRole('status').filter({ hasText: 'different enable' }).waitFor();
	await undo();
	await count(1, 1);
	await choose('blocks', 'Cues');
	await set(child(child(rook(), 'timing'), 'length_ms'), { Float: 7000 });
	await editor.getByRole('status').filter({ hasText: 'crosses' }).waitFor();
	await undo();
	await count(1, 4);
	await refresh();
	assert.deepEqual(snapshot(media), original);
	proof.conflicts = ['disabled clip', 'detached clip', 'disabled layer', 'crossing'];
	stage = 'group gesture';
	await choose('layers', 'Groups');
	await choose('blocks', 'Whole animation');
	await count(3, 3);
	const flock = editor.locator('[data-clip-count="7"]');
	await page.screenshot({ path: path.join(root, 'groups.png') });
	await drag(flock.locator('.body'), 50);
	await wait(() => snapshot(media)[1].clips[0].timing[0] !== 360);
	const moved = snapshot(media);
	const delta = moved[1].clips[0].timing[0] - 360;
	assert(delta > 0);
	const translated = structuredClone(original);
	for (const i of [1, 2]) for (const c of translated[i].clips) c.timing[0] += delta;
	assert.deepEqual(moved, translated);
	await undo();
	await wait(() => snapshot(media)[1].clips[0].timing[0] === 360);
	assert.deepEqual(snapshot(media), original);
	stage = 'group stretch';
	await delay(220);
	await drag(flock.locator('.right'), 48);
	await wait(() => snapshot(media)[1].clips[0].timing[1] !== 360);
	const stretched = snapshot(media);
	assert.deepEqual(stretched[0], original[0]);
	assert.deepEqual(stretched[3], original[3]);
	for (const i of [1, 2])
		for (const [j, c] of stretched[i].clips.entries()) {
			assert(c.timing[1] > 360);
			assert.deepEqual(c.tracks, original[i].clips[j].tracks);
		}
	proof.gestures = {
		delta,
		first: stretched[1].clips[0].timing,
		last: stretched[2].clips[2].timing
	};
	await undo();
	await wait(() => snapshot(media)[1].clips[0].timing[1] === 360);
	assert.deepEqual(snapshot(media), original);
	stage = 'reopen';
	const project = path.join(root, 'Grouping.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await wait(() => !node(media));
	await post('project-load', { path: project });
	await wait(() => !!node(media));
	await open(media);
	await count(3, 3);
	assert.deepEqual(snapshot(media, true), persisted);
	proof.cases.push({
		name: 'previs',
		layers: original.length,
		clips: original.flatMap((l) => l.clips).length,
		reopened: true
	});
	stage = 'fold';
	const fold = await create('fold');
	const start = await operation('extensionInputs', {
		media: fold,
		settings: [['paper', 'ink']],
		cueFields: [['instruction']]
	});
	await operation('applyExtensionPatch', {
		media: fold,
		guard: start.guard,
		settings: {},
		layers: [0, 1].map((i) => ({
			label: 'Plate ' + i,
			fields: {},
			clips: [
				{
					label: 'Tint',
					startFrame: 120 * i,
					endFrame: 240 * (i + 1),
					fields: { creases: { collection: [{}] } }
				}
			]
		}))
	});
	await refresh();
	await open(fold);
	await count(2, 2);
	const before = snapshot(fold);
	await editor.getByRole('combobox', { name: 'Paper layers' }).selectOption('joined');
	await set(child(settings(fold), 'spans'), { Enum: 'Joined' });
	await count(1, 1);
	await editor.getByRole('button', { name: 'All inks', exact: true }).waitFor();
	await refresh();
	assert.deepEqual(snapshot(fold), before);
	proof.cases.push({ name: 'fold', layers: 2, clips: 2, joined: true });
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log('passed', proof.cases);
} catch (error) {
	console.error(stage, errors, error);
	await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
	if (editor) console.log(await editor.innerText().catch(() => ''));
	throw error;
} finally {
	await native.close();
}
