import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compile } from '../scene/compile.ts';
import { providerKeys, providerOwner } from '../scene/provider-contracts.mjs';
import { capture, limits } from './fixtures/scene/capture.ts';
import { world } from './fixtures/scene/assemblies.ts';

const [tool, host, archive, output] = process.argv.slice(2).map((value) => resolve(value));
assert(
	tool && host && archive && output,
	'Pass the Golden CLI, host SDK, packed Previs archive and fresh output directory'
);
mkdirSync(output);
const exportTool = join(import.meta.dirname, '..', 'tools', 'export-provider-sdk.mjs');
const fixtures = join(import.meta.dirname, 'fixtures', 'providers');
const publisher = join(output, 'publisher-sdk');
const repeated = join(output, 'repeat-sdk');
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const run = (args, expected = 0) => {
	const result = spawnSync(process.execPath, [tool, ...args, '--host', host, '--json'], {
		cwd: output,
		encoding: 'utf8',
		windowsHide: true
	});
	assert.ifError(result.error);
	assert.equal(result.status, expected, result.stderr || result.stdout);
	return JSON.parse(result.stdout || result.stderr);
};

const exports = [publisher, repeated].map((path) =>
	JSON.parse(
		execFileSync(process.execPath, [exportTool, tool, host, archive, path], {
			cwd: output,
			encoding: 'utf8',
			windowsHide: true
		})
	)
);
assert.deepEqual(exports[0], exports[1]);
assert.equal(exports[0].digest, hash(archive));
const sdkHashes = {};
for (const name of [
	'arguments.ts',
	'README.md',
	'contracts.d.ts',
	'publisher.json',
	'examples.json',
	'REFERENCE.md'
]) {
	sdkHashes[name] = hash(join(publisher, name));
	assert.equal(sdkHashes[name], hash(join(repeated, name)));
}
const { contracts } = read(join(publisher, 'publisher.json'));
assert.deepEqual(contracts.map(({ key }) => key).sort(), Object.values(providerKeys).sort());

const providers = {};
for (const [fixture, published] of [
	['panel', 'recipe'],
	['phase', 'motion'],
	['margin', 'check']
]) {
	// This project only receives its own source, the public helper, the host
	// SDK and the Previs archive. The packer derives its dependency types.
	using project = mkdtempDisposableSync(join(tmpdir(), 'previs-provider-' + fixture + '-'));
	cpSync(join(fixtures, fixture), project.path, { recursive: true });
	copyFileSync(join(publisher, 'arguments.ts'), join(project.path, 'arguments.ts'));
	const file = join(output, fixture + '.golden-extension');
	const dependency = ['--dependency', archive];
	const { inspection, build } = run(['pack', project.path, ...dependency, '--out', file]);
	assert.equal(build.typecheck, 'valid');
	assert.equal(inspection.digest, hash(file));
	const { authorTest } = run(['test', project.path, ...dependency]);
	assert.equal(authorTest.digest, inspection.digest);
	assert.equal(authorTest.tests.length, 1);
	const contribution = inspection.manifest.contributes[0];
	assert.equal(contribution.contract + '@' + contribution.major, providerKeys[published]);
	assert.equal(inspection.manifest.dependencies[0].id, providerOwner);
	const absent = run(['validate', file], 2).compatibility;
	assert(
		absent.diagnostics.some(
			({ diagnostic, blocking }) =>
				blocking &&
				diagnostic.code === 'dependency_missing' &&
				diagnostic.declaration === providerOwner
		)
	);
	providers[fixture] = {
		id: inspection.manifest.id,
		archive: file,
		digest: inspection.digest,
		tests: authorTest.tests
	};

	if (fixture === 'panel') {
		const cases = join(project.path, 'tests', 'cases.json');
		const [sample] = read(cases);
		const argument = sample.input.args[0];
		const invalid = [
			{ label: 'unknown', args: [{ ...argument, key: 'other' }] },
			{ label: 'duplicate', args: [argument, argument] },
			{ label: 'missing', args: [] },
			{ label: 'out-of-range', args: [{ ...argument, value: 7 }] },
			{ label: 'wrong-unit', args: [{ ...argument, unit: 'deg' }] },
			{ label: 'bad-wire', args: [{ ...argument, unit: 'cm' }] },
			{
				label: 'small-budget',
				args: [argument],
				remaining: { ...sample.input.remaining, drawables: 0 }
			}
		];
		providers[fixture].rejected = invalid.map(({ label, args, remaining }) => {
			const input = { ...sample.input, args, remaining: remaining ?? sample.input.remaining };
			writeFileSync(cases, JSON.stringify([{ ...sample, id: label, input }]));
			const { diagnostics } = run(['test', project.path, ...dependency], 2);
			assert(
				diagnostics.length && diagnostics[0].declaration === label,
				JSON.stringify(diagnostics)
			);
			if (label === 'bad-wire') assert.equal(diagnostics[0].code, 'invalid_payload');
			return { label, diagnostic: diagnostics[0].code };
		});
	}
	if (fixture === 'phase') {
		const source = join(project.path, 'extension.ts');
		const valid = readFileSync(source, 'utf8');
		const invalid = valid.replace("property: 'rotation'", "property: 'position' as 'rotation'");
		assert.notEqual(invalid, valid);
		writeFileSync(source, invalid);
		const { diagnostics } = run(['test', project.path, ...dependency], 2);
		assert.equal(diagnostics[0].code, 'invalid_payload', JSON.stringify(diagnostics));
		providers[fixture].rejected = [
			{ label: 'wrong-channel-property', diagnostic: diagnostics[0].code }
		];
	}
}

// Test the normalized provider result with the same compiler as manual tools.
// The only adaptation here is mapping the fixture's approved pin handle to
// its corresponding fragment-local member. Runtime remapping belongs to P08.
const fragment = providers.panel.tests[0].actual;
const motion = providers.phase.tests[0].actual;
const plan = {
	scope: 'create',
	seed: 31,
	durationS: 2,
	fps: 24,
	world,
	placements: [
		{
			invocation: 'fixture',
			fragment: { kind: 'fragment', rows: [...fragment.rows, ...motion.tracks] }
		}
	]
};
const built = compile(plan, capture(plan), limits);
assert.equal(built.cost.transforms, 2);
assert.equal(built.cost.drawables, 1);
assert.equal(built.cost.tracks, 2);
const report = {
	publisher: hash(archive),
	host: hash(host),
	sdk: sdkHashes,
	providers,
	compiled: built.cost
};
writeFileSync(join(output, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
console.log(
	JSON.stringify({
		publisher: report.publisher,
		providers: Object.values(providers).map(({ id, digest }) => ({ id, digest })),
		compiled: report.compiled
	})
);
