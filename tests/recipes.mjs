// node tests/recipes.mjs <Golden CLI module> <host sdk.json> <new output directory>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [cli, host, output] = process.argv.slice(2).map((arg) => path.resolve(arg));
assert(cli && host && output, 'Supply cli.mjs, host sdk.json and a new output directory');
mkdirSync(output);
const fixtures = path.join(import.meta.dirname, 'fixtures', 'recipes');
const publisher = path.join(output, 'publisher.golden-extension');
const target = ['--host', host];
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

function run(args, expected = 0) {
	const command = spawnSync(process.execPath, [cli, ...args, '--json'], {
		cwd: output, encoding: 'utf8', windowsHide: true
	});
	assert.ifError(command.error);
	assert.equal(command.status, expected, command.stderr || command.stdout);
	return JSON.parse(command.stdout || command.stderr);
}

function exportContract(archive, digest, contract) {
	const sdk = path.join(output, path.parse(archive).name + '-sdk');
	assert.equal(run(['publisher-sdk', archive, sdk]).digest, digest);
	assert(readFileSync(path.join(sdk, 'contracts.d.ts'), 'utf8').includes(JSON.stringify(contract)));
	const descriptor = json(path.join(sdk, 'publisher.json'));
	assert.equal(descriptor.digest, digest);
	assert.deepEqual(descriptor.contracts.map(({ key }) => key), [contract]);
}

function buildProvider(name, dependency, owner, invalid) {
	// Only the direct publisher's archive crosses into this isolated author project.
	using project = mkdtempDisposableSync(path.join(tmpdir(), name + '-'));
	cpSync(path.join(fixtures, name), project.path, { recursive: true });
	const archive = path.join(output, name + '.golden-extension');
	const selected = [...target, '--dependency', dependency];
	const packed = run(['pack', project.path, ...selected, '--out', archive]);
	const { authorTest } = run(['test', project.path, ...selected]);
	assert.equal(authorTest.digest, packed.inspection.digest);
	const missing = run(['validate', archive, ...target], 2).compatibility;
	assert(missing.diagnostics.some(({ blocking, diagnostic }) =>
		blocking && diagnostic.code === 'dependency_missing' && diagnostic.declaration === owner));

	const cases = path.join(project.path, 'tests', 'cases.json');
	const sample = json(cases).find(({ input }) => 'widthM' in input);
	for (const change of invalid) {
		writeFileSync(cases, JSON.stringify([{ ...sample, input: { ...sample.input, ...change } }]));
		const { diagnostics } = run(['test', project.path, ...selected], 2);
		assert.equal(diagnostics[0].code, 'invalid_payload');
		assert.equal(diagnostics[0].declaration, sample.id);
	}
	const descriptor = packed.inspection.manifest.contributes[0].data;
	return { archive, descriptor, authorTest, missing: owner, rejected: invalid };
}

const packed = run(['pack', path.join(fixtures, 'publisher'), ...target, '--out', publisher]);
exportContract(publisher, packed.inspection.digest, 'studio.previs.recipe@1');
const kit = buildProvider('mechanisms', publisher, 'studio.previs', [
	{ widthM: 0 }, { angleDeg: 181 }, { durationS: 61 }, { target: 'external' }
]);
assert.deepEqual(kit.authorTest.tests.map(({ id }) => id), ['quarter-turn', 'reverse-wide-panel']);
assert.equal(kit.descriptor.label, 'Hinged panel');
for (const { actual: fragment } of kit.authorTest.tests) {
	assert.equal(fragment.entities.length, kit.descriptor.entityCount);
	assert.equal(fragment.tracks.length, kit.descriptor.trackCount);
}
exportContract(kit.archive, kit.authorTest.digest, 'lab.mechanisms.profile@1');
const sections = buildProvider('sections', kit.archive, 'lab.mechanisms', [{ widthM: 11 }]);
assert.deepEqual(sections.authorTest.tests.map(({ id }) => id), ['slim-section']);
const plinths = buildProvider('plinths', publisher, 'studio.previs', [{ widthM: 0 }]);
assert.deepEqual(plinths.authorTest.tests.map(({ id }) => id), ['static-plinth']);
assert.deepEqual(plinths.descriptor, { label: 'Square plinth', entityCount: 1, trackCount: 0 });
console.log(JSON.stringify({ publisher: packed.inspection.digest, kit, sections, plinths }, null, 2));
