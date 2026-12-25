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
const { native, proof, root, errors, session, intent, verifyHost } =
	await openInstalledMedia(packages);
const { page } = native;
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
