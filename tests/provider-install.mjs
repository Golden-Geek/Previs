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
const providers = Object.entries(report.providers);
const packages = [
	{ name: 'previs-scene', packageId: 'studio.previs', archive: resolve(archive) },
	...providers.map(([name, entry]) => ({
		name,
		packageId: entry.id,
		archive: resolve(entry.archive)
	}))
];
const { native, proof, root, errors, session, intent, set, refresh, node, child, verifyHost } =
	await openInstalledMedia(packages);
const { page } = native;
function entities(snapshot) {
	const ids = new Set();
	for (const { handle, branch, parent } of snapshot.items) {
		if (
			branch === 'row' &&
			(parent.fields[0] === 'entities' || (!parent.fields.length && ids.has(parent.handle)))
		)
			ids.add(handle);
	}
	return ids;
}
try {
	await session();
	assert.deepEqual(proof.archives, {
		'studio.previs': report.publisher,
		...Object.fromEntries(providers.map(([, { id, digest }]) => [id, digest]))
	});
	await page.getByRole('button', { name: 'Open File menu' }).click();
	await page.getByRole('menuitem', { name: /Manage Extensions/ }).click();
	const manager = page.getByRole('dialog', { name: 'Extensions', exact: true });
	await manager.getByRole('button', { name: 'Installed', exact: true }).click();
	for (const { packageId } of packages) {
		await manager
			.locator(`[data-extension-id="${packageId}"]`)
			.getByText('Active', { exact: true })
			.waitFor();
	}
	const entries = await manager
		.locator('[data-extension-id]')
		.evaluateAll((cards) => cards.map((card) => card.dataset.extensionId).sort());
	assert.deepEqual(entries, packages.map(({ packageId }) => packageId).sort());
	proof.cases.push({ installed: entries });
	await manager.getByRole('button', { name: 'Close', exact: true }).click();
	const { reference } = await intent({
		kind: 'invokeAppOperation',
		namespace: 'mapgyver.media',
		operation: 'edit',
		payload: {
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.previs:source',
			label: 'Previs with providers'
		}
	});
	assert(reference.media);
	await refresh();
	const media = () => node(reference.media);
	const timeline = () => child(media(), 'timeline');
	await set(child(timeline(), 'fps'), { Int: 24 });
	await set(child(timeline(), 'duration_ms'), { Float: 2000 });
	const review = (request) =>
		page.evaluate(
			({ media, request }) =>
				window.__TAURI_INTERNALS__.invoke('plugin:mapgyver-media-preview|media_proposal', {
					media,
					request
				}),
			{ media: reference.media, request }
		);
	const started = await review({ kind: 'begin' });
	assert.equal(started.snapshot.timeline.fps, 24);
	assert.equal(started.snapshot.timeline.durationNs, '2000000000');
	const staged = await review({
		kind: 'preview',
		session: started.session,
		...report.composition.proposal
	});
	const result = await review({ kind: 'inspect', review: staged.review });
	assert(result.canApply, JSON.stringify(result.diff.diagnostics));
	assert.equal(result.diff.after.tracks - result.diff.before.tracks, 2);
	const appended = result.diff.items.filter(
		({ after, before }) => !before && after?.kind === 'clip'
	);
	assert.deepEqual(
		appended.map(({ after }) => after.time).sort((a, b) => Number(a.startNs) - Number(b.startNs)),
		[
			{ startNs: '500000000', lengthNs: '500000000' },
			{ startNs: '1000000000', lengthNs: '500000000' }
		]
	);
	const tracks = result.after.items.filter(
		({ branch, parent }) => branch === 'row' && parent?.fields[0] === 'tracks'
	);
	const refs = tracks.map(
		({ handle }) =>
			result.after.fields.find(({ at }) => at.handle === handle && at.fields[0] === 'target').value
				.target.handle
	);
	assert.deepEqual(refs, [refs[0], refs[0]]);
	const entityIds = entities(result.after);
	const pin = result.after.fields.find(
		({ at, value }) =>
			entityIds.has(at.handle) && at.fields[0] === 'key' && value.value === 'fixture/pin'
	);
	assert.equal(refs[0], pin.at.handle);
	assert.deepEqual(await review({ kind: 'apply', review: staged.review }), { applied: true });
	const committed = await review({ kind: 'begin' });
	assert.equal(committed.snapshot.items.filter(({ root }) => root === 'clip').length, 2);
	const committedTracks = new Set(
		committed.snapshot.items
			.filter(({ parent }) => parent?.fields[0] === 'tracks')
			.map(({ handle }) => handle)
	);
	assert.equal(
		committed.snapshot.fields.filter(
			({ at, value }) =>
				committedTracks.has(at.handle) &&
				at.fields[0] === 'key' &&
				value.value === 'movement/swing-0'
		).length,
		2
	);
	await review({ kind: 'discard', session: committed.session });
	await intent({ kind: 'undo' });
	const undone = await review({ kind: 'begin' });
	assert.equal(undone.snapshot.items.filter(({ root }) => root === 'clip').length, 0);
	assert.equal(entities(undone.snapshot).size, 0);
	await review({ kind: 'discard', session: undone.session });
	await intent({ kind: 'redo' });
	const redone = await review({ kind: 'begin' });
	assert.equal(redone.snapshot.items.filter(({ root }) => root === 'clip').length, 2);
	assert.equal(entities(redone.snapshot).size, 2);
	await review({ kind: 'discard', session: redone.session });
	proof.cases.push({
		appliedProviderDraft: {
			clips: appended.map(({ after }) => after.time),
			tracks: tracks.length,
			target: 'fixture/pin',
			undoRedo: true
		}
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
