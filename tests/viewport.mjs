import { collectionRows } from './rows.mjs';
// Run from the repository root with a fresh evidence directory. No model or network required.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { animatedScene } from './animated-scene.mjs';
import { groupedPatch } from './rows.mjs';
const {
	ballScene,
	native,
	root,
	proof,
	errors,
	post,
	intent,
	set,
	refresh,
	node,
	children,
	child,
	verifyHost,
	page,
	operation,
	items,
	seq,
	seek,
	enabled,
	undo,
	create,
	check
} = await animatedScene();
try {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').waitFor();
	const { ref, media, settings, cut, guard, input, proposal } = await ballScene();
	await operation('applyExtensionPatch', {
		media,
		guard,
		...groupedPatch(proposal, input, input.fps)
	});
	await refresh();
	const subject = collectionRows(children, child(node(settings.uuid), 'objects'))[0];
	const position = child(subject, 'position');
	const clip = items(items(seq(ref), 'clips')[1], 'clip')[0];
	const track = children(child(child(clip, 'extension_settings'), 'tracks'))[0];
	const from = child(track, 'from');
	const motion = async (owner = ref) =>
		(await operation('spatialScene', { media: node(owner.media).node_id })).motion;
	const pose = async () => (await motion()).pose[node(position.uuid).node_id].Vec3[0];
	const near = (x, y) => assert(Math.abs(x - y) < 0.00001, x + ' expected ' + y);
	const change = async (owner, field, value, key, at) =>
		operation('editSpatialMotion', {
			media: owner.media,
			sequence: seq(owner).uuid,
			at: at ?? (await motion(owner)).at,
			key,
			values: [{ parameter: field.uuid, value }]
		});
	await seek(ref, 720);

	near(await pose(), 0);
	await assert.rejects(change(ref, position, [3, 1, 0], false, '0'), /playhead/i);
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
	const editor = page.locator('[data-editor-sequence="' + seq(ref).uuid + '"]');
	const block = editor.locator('[data-timeline-clip="' + clip.uuid + '"]');
	await block.locator('.body').waitFor();
	await open('Open 3D Editor');
	const panel = page.locator('[data-panel-id="scene-editor"]');
	const canvas = panel.getByRole('application', { name: 'Scene 3D viewport' });
	const slider = panel.getByRole('slider', { name: 'Scene frame' });
	await slider.waitFor();
	await panel.getByRole('button', { name: 'Play scene' }).click();
	await panel.getByRole('button', { name: 'Pause scene' }).waitFor();
	await delay(400);
	assert(BigInt((await motion()).at) > 12000000000n);
	await panel.getByRole('button', { name: 'Pause scene' }).click();
	await panel.getByRole('button', { name: 'Play scene' }).waitFor();
	await seek(ref, 720);
	await delay(300);
	const parked = (await motion()).at;
	const sliderBox = await slider.boundingBox();
	assert(sliderBox);
	const slide = async (fraction) => {
		await page.mouse.move(
			sliderBox.x + sliderBox.width * fraction,
			sliderBox.y + sliderBox.height / 2
		);
	};
	const waitForFrame = async (matches) => {
		for (let attempt = 0; attempt < 100; attempt++) {
			const { at } = await motion();
			if (matches(at)) return at;
			await delay(20);
		}
		assert.fail('Scene transport did not settle on the expected frame');
	};
	await slider.evaluate((input) =>
		input.addEventListener(
			'pointerdown',
			(event) => {
				input.dataset.testPointer = String(event.pointerId);
			},
			{ once: true }
		)
	);
	await slide(0.35);
	await page.mouse.down();
	await slide(0.55);
	await waitForFrame((at) => at !== parked);
	const pointerId = await slider.getAttribute('data-test-pointer');
	assert(pointerId);
	await slider.dispatchEvent('pointercancel', { pointerId: Number(pointerId) });
	await page.mouse.up();
	await waitForFrame((at) => at === parked);
	await slide(0.35);
	await page.mouse.down();
	await slide(0.7);
	await slide(0.8);
	const releaseFrame = Number(await slider.inputValue());
	await page.mouse.up();
	await waitForFrame((at) => Math.round((Number(at) * 60) / 1e9) === releaseFrame);
	proof.scrub = { restoredFrame: (Number(parked) * 60) / 1e9, releaseFrame };
	await seek(ref, 720);
	await delay(300);
	await slider.focus();
	await slider.press('ArrowRight');
	await delay(400);
	near(Number((await motion()).at) / 1e9, 721 / 60);
	await slider.press('ArrowLeft');
	await delay(400);
	near(await pose(), 0);
	await panel
		.locator('[role="treeitem"][data-tree-node-id="' + subject.node_id + '"] .outliner-item-label')
		.click();
	await panel.getByRole('button', { name: 'Move (W)', exact: true }).click();
	const handle = canvas.locator('[data-particle-handle="translation-X"]');
	async function drag(amount) {
		await handle.waitFor();
		await delay(300);
		const rect = await handle.boundingBox();
		assert(rect);
		const x = rect.x + rect.width / 2,
			y = rect.y + rect.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + amount, y, { steps: 8 });
		await page.mouse.up();
		await panel.locator('[data-edit-active="false"]').first().waitFor();
		await delay(450);
		await refresh();
		const alert = panel.locator('[role="alert"]');
		if (await alert.count()) throw Error(await alert.first().innerText());
		return await pose();
	}
	await check(ref, 'initial', ({ red, x }) => red > 300 && Math.abs(x - 160) < 3);
	const shifted = await drag(32);
	console.log('shifted', shifted);
	assert(Math.abs(shifted) > 0.05);
	const fieldX = (field) => node(field.uuid).data.param.value.Vec3[0];
	near(fieldX(position), -1 + shifted);
	near(fieldX(from), -1 + shifted);
	await undo();
	await refresh();
	near(await pose(), 0);
	near(fieldX(from), -1);
	await intent({ kind: 'redo' });
	await refresh();
	near(await pose(), shifted);
	const off = await check(ref, 'offset', ({ red, x }) => red > 250 && Math.abs(x - 160) > 3);
	await panel.getByRole('button', { name: 'Keyframe mode' }).click();
	const keyed = await drag(-48);
	console.log('keyed', keyed);
	assert(Math.abs(keyed - shifted) > 0.05);
	const lane = () =>
		children(node(clip.uuid)).find((c) => c.node_type === 'mapgyver.sequence.animation');
	const keys = () =>
		children(lane())
			.filter((n) => n.node_type === 'animation_curve')
			.map((axis) => children(axis).filter((n) => child(n, 'position')).length);
	assert.deepEqual(keys(), [3, 3, 3]);
	near(fieldX(position), -1 + shifted);
	near(fieldX(from), -1 + shifted);
	await undo();
	await refresh();
	assert(!lane());
	near(await pose(), shifted);
	await intent({ kind: 'redo' });
	await refresh();
	near(await pose(), keyed);
	const adjusted = await drag(21);
	assert.deepEqual(keys(), [3, 3, 3]);
	assert(Math.abs(adjusted - keyed) > 0.03);
	const image = await check(ref, 'keyed', ({ red, x }) => red > 250 && Math.abs(x - off.x) > 2);
	proof.edit = { shifted, keyed, adjusted, keys: keys() };
	if (process.env.SCENE_CAPTURE)
		execFileSync(
			'python',
			[
				'apps/mapgyver/tests/native/scene_window.py',
				String(native.app.pid),
				path.join(root, 'keyed.png')
			],
			{ timeout: 10000, windowsHide: true }
		);
	const timelineTab = page.locator('.gc-dv-tab[data-content-panel-id="timeline"]');
	await timelineTab.click();
	await block.locator('.selected').waitFor();
	await block.locator('.body').click();
	await editor.locator('[data-sequence-animation-lane="' + lane().uuid + '"]').waitFor();
	await page.screenshot({ path: path.join(root, 'curves.png') });
	await page.locator('.gc-dv-tab[data-content-panel-id="scene-editor"]').click();
	await panel.locator('[data-particle-selection="' + subject.uuid + '"]').waitFor();
	proof.selection = 'object to timeline and clip to viewport';
	await seek(ref, 360);
	near(await pose(), shifted - 1);
	await seek(ref, 1080);
	near(await pose(), shifted + 1);
	await set(child(node(cut), 'time_ms'), { Float: 22000 });
	await refresh();
	await seek(ref, 840);
	near(await pose(), adjusted);
	await check(ref, 'retimed', ({ x }) => Math.abs(x - image.x) < 2);
	const project = path.join(root, 'Motion.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	await refresh();
	assert(!node(media));
	await post('project-load', { path: project });
	await refresh();
	await seek(ref, 840);
	near(await pose(), adjusted);
	assert.deepEqual(keys(), [3, 3, 3]);
	await check(ref, 'reopened', ({ x }) => Math.abs(x - image.x) < 2);
	await enabled(node(clip.uuid), false);
	await refresh();
	await change(ref, position, [shifted, 1, 0], false);
	await refresh();
	near(fieldX(from), shifted);
	await enabled(node(clip.uuid), true);
	await refresh();
	near(await pose(), adjusted + 1);
	proof.disabledOffset = await pose();

	// A linked camera drag must commit both handles together or neither.
	const rig = child(node(settings.uuid), 'camera');
	const eye = child(rig, 'eye'),
		aim = child(rig, 'target');
	const pair = async (target) =>
		operation('editSpatialMotion', {
			media,
			sequence: seq(ref).uuid,
			at: (await motion()).at,
			key: true,
			values: [
				{ parameter: eye.uuid, value: [1, 3, -8] },
				{ parameter: target.uuid, value: [1, 2, 0] }
			]
		});
	const cameraPose = async () => {
		const { pose } = await motion();
		return [eye, aim].map((field) => pose[node(field.uuid).node_id].Vec3);
	};
	const original = await cameraPose();
	await assert.rejects(pair(from), /invalid spatial handle/i);
	assert.deepEqual(await cameraPose(), original);
	await pair(aim);
	const linked = await cameraPose();
	assert.deepEqual(linked, [
		[1, 3, -8],
		[1, 2, 0]
	]);
	await undo();
	await refresh();
	assert.deepEqual(await cameraPose(), original);
	await intent({ kind: 'redo' });
	await refresh();
	assert.deepEqual(await cameraPose(), linked);
	proof.camera = linked;

	const fold = await create('fold');
	const start = await operation('extensionInputs', {
		media: fold.media,
		settings: [['paper', 'anchor']],
		cueFields: [['instruction']]
	});
	await operation('applyExtensionPatch', {
		media: fold.media,
		guard: start.guard,
		settings: {},
		layers: [
			{
				label: 'Slide',
				fields: {},
				clips: [
					{
						label: 'Across',
						startFrame: 0,
						endFrame: 240,
						fields: {
							creases: {
								collection: [
									{
										component: { parameter: { Str: 'Slide' } },
										initial: { parameter: { Vec3: [-1, 0, 0] } },
										final: { parameter: { Vec3: [1, 0, 0] } }
									},
									{
										component: { parameter: { Str: 'Turn' } },
										initial: { parameter: { Vec3: [0, 0, 0] } },
										final: { parameter: { Vec3: [0, 90, 0] } }
									}
								]
							}
						}
					}
				]
			}
		]
	});
	await refresh();
	await seek(fold, 120);
	const paper = child(child(child(node(fold.media), 'parameters'), 'extension_settings'), 'paper');
	for (const [field, value] of [
		['anchor', [0.5, 0, 0]],
		['tilt', [10, 55, 0]]
	]) {
		const dest = child(paper, field);
		await change(fold, dest, value, true);
		await refresh();
		const sample = (await motion(fold)).pose[dest.node_id].Vec3;
		sample.forEach((v, i) => near(v, value[i]));
		proof[field] = sample;
	}
	await seek(fold, 60);
	await change(fold, child(paper, 'anchor'), [-0.1, 0, 0], true);
	near((await motion(fold)).pose[child(paper, 'anchor').node_id].Vec3[0], -0.1);
	const multi = path.join(root, 'Linked.mapgyver');
	assert((await post('project-save', { path: multi })).ok);
	await post('project-new', {});
	await post('project-load', { path: multi });
	await refresh();
	await seek(ref, 840);
	assert.deepEqual(await cameraPose(), linked);
	await seek(fold, 120);
	const restored = await motion(fold);
	for (const name of ['tilt', 'anchor']) {
		const dest = child(node(paper.uuid), name);
		restored.pose[dest.node_id].Vec3.forEach((v, i) => near(v, proof[name][i]));
	}
	proof.cases = ['previs', 'fold'];
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
} catch (error) {
	await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
	console.error(error, errors, native.log().slice(-800));
	throw error;
} finally {
	await native.close();
}
