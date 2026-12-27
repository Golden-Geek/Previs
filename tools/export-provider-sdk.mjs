import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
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
const assets = files.map((name) => {
	const bytes = readFileSync(join(kit, name), 'utf8').replace(/\r\n/g, '\n');
	const hash = createHash('sha256').update(bytes).digest('hex');
	assert.equal(
		inspection.manifest.files.find(({ path }) => path === 'sdk/' + name)?.sha256,
		hash,
		'Use the Previs checkout that produced the archive'
	);
	return [name, bytes];
});
const sdk = run(['publisher-sdk', archive, output]);
assert.equal(sdk.digest, inspection.digest);
for (const [name, bytes] of assets) writeFileSync(join(output, name), bytes);
console.log(JSON.stringify(sdk));
