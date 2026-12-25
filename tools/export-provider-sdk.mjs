import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { providerKeys, providerOwner } from '../scene/provider-contracts.mjs';

const [tool, host, archive, output] = process.argv.slice(2).map((value) => resolve(value));
assert(
	tool && host && archive && output,
	'Pass the Golden CLI, host SDK, packed Previs archive and fresh SDK directory'
);
const run = (args) =>
	JSON.parse(
		execFileSync(process.execPath, [tool, ...args, '--host', host, '--json'], {
			encoding: 'utf8',
			windowsHide: true
		})
	);
const { inspection } = run(['inspect', archive]);
assert.equal(inspection.manifest.id, providerOwner);
assert.deepEqual(
	inspection.manifest.publishes.map(({ key }) => key).sort(),
	Object.values(providerKeys).sort()
);

const files = ['arguments.ts', 'README.md'];
const kit = join(import.meta.dirname, '..', 'sdk');
for (const name of files) {
	const hash = createHash('sha256')
		.update(readFileSync(join(kit, name)))
		.digest('hex');
	assert.equal(
		inspection.manifest.files.find(({ path }) => path === 'sdk/' + name)?.sha256,
		hash,
		'Use the Previs checkout that produced the archive'
	);
}
const sdk = run(['publisher-sdk', archive, output]);
assert.equal(sdk.digest, inspection.digest);
for (const name of files) copyFileSync(join(kit, name), join(output, name));
console.log(JSON.stringify(sdk));
