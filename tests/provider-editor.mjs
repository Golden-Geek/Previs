import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';

const [output, archive, reportFile] = process.argv.slice(2);
assert(
	output && archive && reportFile,
	'Supply an evidence directory, Previs archive and provider build report'
);
const report = JSON.parse(await readFile(reportFile, 'utf8'));
const packages = [
	{ name: 'previs-scene', packageId: 'studio.previs', archive: resolve(archive) },
	...Object.entries(report.providers).map(([name, entry]) => ({
		name,
		packageId: entry.id,
		archive: resolve(entry.archive)
	}))
];
const {
	native,
	proof,
	root,
	errors,
	session,
	post,
	intent,
	set,
	refresh,
	node,
	child,
	children,
	verifyHost
} = await openInstalledMedia(packages);
const { page } = native;
const invoke = (command, args) =>
	page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), {
		command,
		args
	});
const title = 'Compose with providers';
const disableProvider = async (id) => {
	const manager = (request) => invoke('manage_extensions', { request });
	const disable = await manager({ kind: 'disable', package: id });
	assert.equal(disable.kind, 'plan');
	const disabled = await manager({
		kind: 'commitPlan',
		plan: disable.review.plan,
		approvals: [],
		native: []
	});
	assert.equal(disabled.kind, 'status');
	assert.equal(disabled.status.active[id], undefined);
};

try {
	await session();
	assert.deepEqual(proof.archives, {
		'studio.previs': report.publisher,
		...Object.fromEntries(Object.values(report.providers).map(({ id, digest }) => [id, digest]))
	});
	const { reference } = await intent({
		kind: 'invokeAppOperation',
		namespace: 'mapgyver.media',
		operation: 'edit',
		payload: {
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.previs:source',
			label: 'Provider authoring'
		}
	});
	await refresh();
	const media = () => node(reference.media);
	const settings = () => child(child(media(), 'parameters'), 'extension_settings');
	const timeline = () => child(media(), 'timeline');
	const entities = () => children(child(settings(), 'entities'));
	const origins = () => children(child(settings(), 'origins'));
	const clips = () =>
		children(timeline())
			.filter(({ node_type }) => node_type === 'golden.timeline.clips')
			.flatMap((layer) =>
				children(layer).filter(({ node_type }) => node_type === 'golden.timeline.clip')
			);
	await set(child(timeline(), 'fps'), { Int: 24 });
	await set(child(timeline(), 'duration_ms'), { Float: 2000 });
	const camera = child(settings(), 'camera');
	await set(child(camera, 'eye'), { Vec3: [0, 0, 0] });
	await set(child(camera, 'target'), { Vec3: [0, 0, 1] });
	await set(child(camera, 'fov'), { Float: 90 });
	const open = async (name) => {
		await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
		await page
			.locator(`section[data-panel-id="media-manager"] [data-tree-node-id="${media().node_id}"]`)
			.first()
			.getByRole('button', { name, exact: true })
			.click();
	};
	await open('Open Scene tools');
	const offer = async (widths) => {
		await page.getByRole('button', { name: title, exact: true }).click();
		const dialog = page.getByRole('dialog', { name: title, exact: true });
		const recipes = dialog.getByRole('region', { name: 'Recipes', exact: true });
		const motion = dialog.getByRole('region', { name: 'Motion', exact: true });
		const checks = dialog.getByRole('region', { name: 'Checks', exact: true });
		const error = page.getByRole('alert').filter({ hasText: /./ });
		await recipes.or(error).first().waitFor();
		if (!(await recipes.isVisible())) assert.fail((await error.allTextContents()).join('\n'));
		for (const [i, width] of widths.entries()) {
			await recipes.getByRole('button', { name: 'Add recipes', exact: true }).click();
			await recipes.getByLabel('Width (m)', { exact: true }).nth(i).fill(String(width));
			const position = recipes.getByRole('group', { name: 'Position (m)', exact: true }).nth(i);
			await position.getByLabel('X', { exact: true }).fill(String(i === 0 ? 12 : -1));
			await position.getByLabel('Z', { exact: true }).fill('5');
		}
		await motion.getByRole('button', { name: 'Add motion', exact: true }).click();
		await motion.getByLabel('Start (s)', { exact: true }).fill('0.5');
		await motion.getByLabel('End (s)', { exact: true }).fill('1.5');
		await motion.getByLabel('Phase', { exact: true }).fill('0.25');
		await checks.getByRole('button', { name: 'Add checks', exact: true }).click();
		const selections = await dialog
			.locator('.pick select')
			.evaluateAll((fields) => fields.map((field) => field.value));
		assert.equal(selections.length, widths.length + 2);
		const picks = new Map(selections.map((key) => key.split('|')));
		await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
		const apply = dialog.getByRole('button', { name: 'Apply changes', exact: true });
		await apply.or(error).first().waitFor({ timeout: 45000 });
		if (!(await apply.isVisible())) assert.fail((await error.allTextContents()).join('\n'));
		assert(await apply.isEnabled(), (await error.allTextContents()).join('\n'));
		return { apply, dialog, picks };
	};
	const result = await offer([1.5, 1]);
	await result.dialog.getByText('Source and resource estimates', { exact: true }).click();
	const decisions = await result.dialog
		.locator('details dl > div')
		.filter({ hasText: 'Used provider' })
		.evaluateAll((rows) =>
			rows.map((row) => ({
				implementation: row.querySelector('dd').innerText.split('\n')[0].trim(),
				revision: row.querySelector('code').textContent.trim()
			}))
		);
	assert.deepEqual(
		new Set(decisions.map(({ implementation }) => implementation)),
		new Set(['lab.previs-panel:panel', 'lab.previs-phase:swing', 'lab.previs-margin:margin'])
	);
	assert(decisions.every(({ revision }) => /^[a-f0-9]{64}$/.test(revision)));
	assert(
		decisions.every(
			({ implementation, revision }) => result.picks.get(implementation) === revision
		),
		JSON.stringify({ decisions, picks: [...result.picks] })
	);
	await result.dialog.getByText(/Tracks\s+0\s+→\s+2/).waitFor();
	const diagnostic = result.dialog
		.locator('.diagnostic')
		.filter({ hasText: 'screen-margin' })
		.first();
	await diagnostic.getByText('warning', { exact: true }).waitFor();
	const warning = await diagnostic.innerText();
	assert.match(warning, /normalized-overflow/);
	await result.apply.click();
	await result.dialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.equal(entities().length, 4);
	assert.equal(clips().length, 2);
	const members = entities().map((row) => row.uuid);
	const timelineMembers = clips().map((clip) => clip.uuid);
	proof.cases.push({ editor: { entities: members, clips: timelineMembers, warning, decisions } });
	await intent({ kind: 'undo' });
	await refresh();
	assert.equal(entities().length, 0);
	assert.equal(clips().length, 0);
	await intent({ kind: 'redo' });
	await refresh();
	assert.deepEqual(
		entities().map((row) => row.uuid),
		members
	);
	assert.deepEqual(
		clips().map((clip) => clip.uuid),
		timelineMembers
	);
	proof.cases.push({ undoRedo: true });

	await refresh();
	const key = (row) => child(row, 'key').data.param.value.Str;
	const sourceOrigin = origins().find((row) => key(row) === 'provider-1-item-1');
	const otherOrigin = origins().find((row) => key(row) === 'provider-1-item-2');
	const pin = entities().find((row) => key(row) === 'provider-1-item-1/pin');
	const owned = entities().filter((row) => key(row).startsWith('provider-1-item-1/'));
	assert(sourceOrigin && otherOrigin && pin);
	const originOf = (row) => child(node(row.uuid), 'origin').data.param.value.Reference.uuid;
	const position = () => child(node(pin.uuid), 'position').data.param.value.Vec3;
	const trackRows = () =>
		clips().flatMap((clip) => children(child(child(clip, 'extension_settings'), 'tracks')));
	const trackState = () =>
		trackRows().map((row) => ({
			uuid: row.uuid,
			target: child(row, 'target').data.param.value.Reference.uuid,
			curve: children(child(row, 'progress'))
				.filter(({ node_type }) => node_type === 'animation_curve_key')
				.map((key) => ({
					uuid: key.uuid,
					position: child(key, 'position').data.param.value.Float,
					value: child(key, 'value').data.param.value.Float
				}))
		}));
	const generatedTracks = trackState();
	assert.equal(generatedTracks.length, 2);
	assert(generatedTracks.every(({ target }) => target === pin.uuid));
	assert(generatedTracks.every(({ curve }) => curve.length >= 2));
	const editedKey = generatedTracks[0].curve[1].uuid;
	await set(child(node(editedKey), 'value'), { Float: 0.75 });
	await refresh();
	const originalTracks = trackState();
	assert.equal(originalTracks[0].curve[1].value, 0.75);
	const originalPosition = [...position()];
	await open('Open 3D Editor');
	await open('Open Scene tools');
	const editor = page.locator('[data-panel-id="scene-editor"]');
	const selectPin = () =>
		editor
			.locator(
				`[role="treeitem"][data-tree-node-id="${node(pin.uuid).node_id}"] .outliner-item-label`
			)
			.click();
	await selectPin();
	const part = (collection, name, invocation = 'provider-1-item-1') => {
		const row = children(child(settings(), collection)).find(
			(candidate) => key(candidate) === `${invocation}/${name}`
		);
		assert(row, `Missing ${invocation}/${name}`);
		return row;
	};
	const firstFace = part('surfaces', 'face');
	const otherFace = part('surfaces', 'face', 'provider-1-item-2');
	const tip = part('sockets', 'tip');
	const control = part('controls', 'width');
	const dims = (row) => child(node(row.uuid), 'dimensions').data.param.value.Vec3;
	const tipPosition = () => child(node(tip.uuid), 'position').data.param.value.Vec3;
	const buildRevision = () => child(node(sourceOrigin.uuid), 'build_revision').data.param.value.Int;
	const tipOverride = [4, 1, 0];
	await set(child(node(tip.uuid), 'position'), { Vec3: tipOverride });
	await set(child(node(control.uuid), 'number_value'), { Float: 2.5 });
	await refresh();
	assert.equal(dims(firstFace)[0], 1.5);
	const rebuild = 'Rebuild generated assembly';
	const rebuildDialog = page.getByRole('dialog', { name: rebuild, exact: true });
	const offerRebuild = async (
		choice,
		{ width = '2.5', brace, remove = false, blocked = false } = {}
	) => {
		await page.getByRole('button', { name: rebuild, exact: true }).click();
		const group = rebuildDialog.getByRole('region', { name: 'Recipe', exact: true });
		const error = page.getByRole('alert').filter({ hasText: /./ });
		await group.or(error).first().waitFor();
		if (!(await group.isVisible())) assert.fail((await error.allTextContents()).join('\n'));
		await group.getByRole('button', { name: 'Add recipe', exact: true }).click();
		assert.equal(await group.getByLabel('Width (m)', { exact: true }).inputValue(), width);
		if (choice)
			await group.locator('select:has(option[value="accept-generated"])').selectOption(choice);
		if (brace !== undefined)
			await group.getByRole('checkbox', { name: 'Include brace' }).setChecked(brace);
		if (remove)
			await group
				.getByRole('checkbox', { name: 'Confirm removal of retired parts and their edits' })
				.check();
		await rebuildDialog.getByRole('button', { name: 'Preview', exact: true }).click();
		const apply = rebuildDialog.getByRole('button', { name: 'Apply changes', exact: true });
		await apply.or(error).first().waitFor();
		if (!(await apply.isVisible()) || (await apply.isEnabled()) === blocked)
			assert.fail(await rebuildDialog.innerText());
		return apply;
	};
	const applyRebuild = await offerRebuild();
	await rebuildDialog
		.getByRole('list', { name: 'Override decisions' })
		.getByText('Keep local', { exact: true })
		.first()
		.waitFor();
	await applyRebuild.click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	const verifyRebuild = () => {
		assert.equal(dims(firstFace)[0], 2.5);
		assert.equal(dims(otherFace)[0], 1);
		assert.equal(buildRevision(), 2);
		assert.deepEqual(tipPosition(), tipOverride);
		assert.deepEqual(trackState(), originalTracks);
	};
	verifyRebuild();
	await intent({ kind: 'undo' });
	await refresh();
	assert.equal(dims(firstFace)[0], 1.5);
	assert.deepEqual(tipPosition(), tipOverride);
	await intent({ kind: 'redo' });
	await refresh();
	verifyRebuild();
	const acceptGenerated = await offerRebuild('accept-generated');
	await rebuildDialog
		.getByRole('list', { name: 'Override decisions' })
		.getByText('Accept generated', { exact: true })
		.first()
		.waitFor();
	await acceptGenerated.click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.deepEqual(tipPosition(), [1.25, 0, 0]);
	await intent({ kind: 'undo' });
	await refresh();
	verifyRebuild();
	proof.cases.push({
		editorRebuilt: {
			width: dims(firstFace)[0],
			keptTip: tipPosition(),
			revision: buildRevision(),
			keys: originalTracks
		}
	});

	await intent({ kind: 'removeNode', node: node(tip.uuid).node_id });
	await refresh();
	assert.equal(node(tip.uuid), undefined);
	const applyAfterRemoval = await offerRebuild();
	await applyAfterRemoval.click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.equal(node(tip.uuid), undefined);
	assert(
		!children(child(settings(), 'sockets')).some((row) => key(row) === 'provider-1-item-1/tip')
	);
	assert.deepEqual(children(child(node(sourceOrigin.uuid), 'removed')).map(key), [
		'provider-1-item-1/tip'
	]);
	assert.deepEqual(trackState(), originalTracks);
	await intent({ kind: 'undo' });
	await intent({ kind: 'undo' });
	await refresh();
	verifyRebuild();
	proof.cases.push({ rebuiltWithDeletedMember: 'provider-1-item-1/tip' });

	const stale = await offer([1.25]);
	await disableProvider('lab.previs-phase');
	await stale.apply.click();
	const rejected = page.getByRole('alert').filter({
		hasText: /review context changed|no longer current|stale|no active proposal/i
	});
	await rejected.waitFor();
	const rejection = await rejected.innerText();
	await refresh();
	assert.deepEqual(
		entities().map((row) => row.uuid),
		members
	);
	assert.deepEqual(
		clips().map((clip) => clip.uuid),
		timelineMembers
	);
	proof.cases.push({
		disabledProviderRejectsApply: true,
		rejection,
		retainedEntities: members.length,
		retainedClips: timelineMembers.length
	});

	const retainedProject = join(root, 'Rebuild baseline.mapgyver');
	const previousRoute = child(node(sourceOrigin.uuid), 'revision').data.param.value.Str;
	const fingerprint = () =>
		child(node(sourceOrigin.uuid), 'generated_fingerprint').data.param.value.Str;
	const baseline = fingerprint();
	assert.match(baseline, /^[a-f0-9]{64}$/);
	assert((await post('project-save', { path: retainedProject })).ok);
	const reopenBaseline = async () => {
		await post('project-new', {});
		assert.equal((await post('project-load', { path: retainedProject })).path, retainedProject);
		await refresh();
		await open('Open 3D Editor');
		await open('Open Scene tools');
		await selectPin();
	};
	await reopenBaseline();
	assert.equal(fingerprint(), baseline);
	await set(child(node(control.uuid), 'number_value'), { Float: 3 });
	const changedRegistry = await offerRebuild(undefined, { width: '3' });
	await changedRegistry.click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.equal(dims(firstFace)[0], 3);
	assert.equal(dims(otherFace)[0], 1);
	assert.equal(buildRevision(), 3);
	assert.deepEqual(tipPosition(), tipOverride);
	assert.deepEqual(trackState(), originalTracks);
	assert.notEqual(child(node(sourceOrigin.uuid), 'revision').data.param.value.Str, previousRoute);
	assert.notEqual(fingerprint(), baseline);
	proof.cases.push({
		reopenedAndRebuiltAfterRegistryChange: true,
		width: dims(firstFace)[0],
		keptTip: tipPosition()
	});
	await reopenBaseline();
	verifyRebuild();

	const applyBrace = await offerRebuild(undefined, { brace: true });
	await applyBrace.click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	const brace = part('entities', 'brace');
	const bracePosition = () => child(node(brace.uuid), 'position').data.param.value.Vec3;
	await set(child(node(brace.uuid), 'position'), { Vec3: [0, 3, 0] });
	const keepBrace = await offerRebuild(undefined, { brace: false });
	await rebuildDialog
		.getByText('Kept 1 authored part the provider no longer returns.', { exact: true })
		.waitFor();
	await keepBrace.click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.deepEqual(bracePosition(), [0, 3, 0]);
	await intent({
		kind: 'createUserItem',
		parent: child(settings(), 'entities').node_id,
		node_type: 'golden.extension.row',
		label: 'Local brace attachment',
		initial_params: []
	});
	await refresh();
	const attachment = entities().find(({ meta }) => meta.label === 'Local brace attachment');
	assert(attachment);
	const attachmentParent = () => child(node(attachment.uuid), 'parent');
	await set(attachmentParent(), { Reference: { uuid: brace.uuid } });
	await offerRebuild(undefined, { brace: false, remove: true, blocked: true });
	await rebuildDialog
		.getByText(/Local brace attachment/)
		.first()
		.waitFor();
	await rebuildDialog.getByRole('button', { name: 'Discard', exact: true }).click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.deepEqual(bracePosition(), [0, 3, 0]);
	assert.equal(attachmentParent().data.param.value.Reference.uuid, brace.uuid);
	await set(attachmentParent(), { Reference: { uuid: pin.uuid } });
	const removeBrace = await offerRebuild(undefined, { brace: false, remove: true });
	await removeBrace.click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	await refresh();
	assert.equal(node(brace.uuid), undefined);
	assert.equal(attachmentParent().data.param.value.Reference.uuid, pin.uuid);
	assert.deepEqual(trackState(), originalTracks);
	await intent({ kind: 'undo' });
	await refresh();
	assert.deepEqual(bracePosition(), [0, 3, 0]);
	proof.cases.push({
		retiredMember: {
			keptLocalEdits: true,
			blockedWithAttachment: true,
			removedAfterConfirmation: true,
			undoRestoredEdit: true
		}
	});
	await reopenBaseline();
	verifyRebuild();

	await disableProvider('lab.previs-panel');
	await refresh();
	await page.getByRole('button', { name: rebuild, exact: true }).click();
	const missingGroup = rebuildDialog.getByRole('region', {
		name: 'Missing provider lab.previs-panel:panel',
		exact: true
	});
	await missingGroup.getByText('No compatible choices installed.').waitFor();
	assert(await rebuildDialog.getByRole('button', { name: 'Preview', exact: true }).isDisabled());
	await rebuildDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await rebuildDialog.waitFor({ state: 'hidden' });
	verifyRebuild();
	proof.cases.push({ missingProviderBlockedRebuild: true });
	const detach = 'Detach generated assembly';
	await page.getByRole('button', { name: detach, exact: true }).click();
	const detachReview = page.getByRole('dialog', { name: detach, exact: true });
	const applyDetach = detachReview.getByRole('button', { name: 'Apply changes', exact: true });
	await applyDetach.waitFor();
	await refresh();
	assert.equal(origins().length, 3);
	assert(owned.every((row) => originOf(row) === sourceOrigin.uuid));
	await applyDetach.click();
	await detachReview.waitFor({ state: 'hidden' });
	await refresh();
	const verifyDetached = () => {
		assert.deepEqual(
			origins().map(({ uuid }) => uuid),
			[otherOrigin.uuid]
		);
		assert(owned.every((row) => originOf(row) === '00000000-0000-0000-0000-000000000000'));
		assert.deepEqual(
			entities().map(({ uuid }) => uuid),
			members
		);
		assert.deepEqual(
			clips().map(({ uuid }) => uuid),
			timelineMembers
		);
		assert.deepEqual(trackState(), originalTracks);
	};
	verifyDetached();
	await intent({ kind: 'undo' });
	await refresh();
	assert.equal(origins().length, 3);
	assert(owned.every((row) => originOf(row) === sourceOrigin.uuid));
	await intent({ kind: 'redo' });
	await refresh();
	verifyDetached();
	const editedPosition = [originalPosition[0] + 1, ...originalPosition.slice(1)];
	await set(child(node(pin.uuid), 'position'), { Vec3: editedPosition });
	const project = join(root, 'Detached assembly.mapgyver');
	assert((await post('project-save', { path: project })).ok);
	await post('project-new', {});
	assert.equal((await post('project-load', { path: project })).path, project);
	await refresh();
	verifyDetached();
	assert.deepEqual(position(), editedPosition);
	proof.cases.push({
		detachedWithProvidersDisabled: true,
		editedPosition,
		project,
		undoRedo: true
	});
	await verifyHost();
	assert.deepEqual(errors, []);
	await writeFile(join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	console.log(JSON.stringify(proof));
} catch (error) {
	await page.screenshot({ path: join(root, 'failed.png') }).catch(() => {});
	await writeFile(join(root, 'failure.log'), errors.join('\n') + '\n' + native.log());
	throw error;
} finally {
	await native.close();
}
