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
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	await page
		.locator(`section[data-panel-id="media-manager"] [data-tree-node-id="${media().node_id}"]`)
		.first()
		.getByRole('button', { name: 'Open Scene tools', exact: true })
		.click();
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

	const stale = await offer([1.25]);
	const manager = (request) => invoke('manage_extensions', { request });
	const disable = await manager({ kind: 'disable', package: 'lab.previs-phase' });
	assert.equal(disable.kind, 'plan');
	const disabled = await manager({
		kind: 'commitPlan',
		plan: disable.review.plan,
		approvals: [],
		native: []
	});
	assert.equal(disabled.kind, 'status');
	assert.equal(disabled.status.active['lab.previs-phase'], undefined);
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
