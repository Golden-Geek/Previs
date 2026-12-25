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
import { composeMotion, composeRecipes } from '../scene/compose-providers.ts';
import { parseLogicalKey } from '../scene/identity.ts';
import { collectAdvisories } from '../scene/provider-checks.ts';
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
const catalog = new Map();
const dependency = ['--dependency', archive];
function prepareProject(fixture, path) {
	cpSync(join(fixtures, fixture), path, { recursive: true });
	copyFileSync(join(publisher, 'arguments.ts'), join(path, 'arguments.ts'));
}
for (const [fixture, published] of [
	['panel', 'recipe'],
	['phase', 'motion'],
	['margin', 'check']
]) {
	// This project only receives its own source, the public helper, the host
	// SDK and the Previs archive. The packer derives its dependency types.
	using project = mkdtempDisposableSync(join(tmpdir(), 'previs-provider-' + fixture + '-'));
	prepareProject(fixture, project.path);
	const file = join(output, fixture + '.golden-extension');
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
	catalog.set(fixture, {
		implementation: `${inspection.manifest.id}:${contribution.id}`,
		version: inspection.manifest.version,
		contract: providerKeys[published],
		minor: 0,
		revision: inspection.digest,
		descriptor: contribution.data,
		childInputs: []
	});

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

// Invoke each provider with the exact request produced by composition. The
// author runner checks the actual response and the prequalified package digest.
const dispatches = [];
const sample = (fixture) => read(join(fixtures, fixture, 'tests', 'cases.json'))[0];
function invoke(fixture, input) {
	using project = mkdtempDisposableSync(join(tmpdir(), 'previs-compose-' + fixture + '-'));
	prepareProject(fixture, project.path);
	writeFileSync(
		join(project.path, 'tests', 'cases.json'),
		JSON.stringify([{ ...sample(fixture), input }])
	);
	const { authorTest } = run(['test', project.path, ...dependency]);
	assert.equal(authorTest.digest, providers[fixture].digest);
	const { actual } = authorTest.tests[0];
	dispatches.push({ implementation: catalog.get(fixture).implementation, input, actual });
	return actual;
}
const plan = {
	scope: 'create',
	seed: 31,
	durationS: 2,
	fps: 24,
	world,
	placements: []
};
const initial = capture(plan);
const panel = sample('panel').input;
const recipe = await composeRecipes(
	plan,
	initial,
	limits,
	[
		{
			invocation: 'fixture',
			recipe: 'panel',
			args: panel.args,
			detail: panel.detail
		}
	],
	{
		approved: catalog,
		sites: new Map([
			[
				'fixture',
				{
					attachment: panel.attachment,
					sockets: panel.sockets,
					capabilities: new Set(),
					references: new Map()
				}
			]
		]),
		invoke
	}
);
const { interval, phase, args } = sample('phase').input;
const motion = await composeMotion(
	recipe.plan,
	{ ...initial, approvedOrigins: recipe.origins },
	limits,
	[
		{
			invocation: 'movement',
			motion: 'phase',
			args,
			interval,
			phase
		}
	],
	{
		approved: catalog,
		sites: new Map([
			[
				'movement',
				{
					interval,
					capabilities: new Set(['rotation']),
					targets: new Map([
						['pin', { key: parseLogicalKey('fixture/pin'), properties: ['rotation'], sockets: [] }]
					])
				}
			]
		]),
		invoke
	}
);
const built = compile(
	motion.plan,
	{
		...initial,
		approvedOrigins: motion.origins,
		approvedMotionTargets: motion.targets,
		appendTimeline: true
	},
	limits
);
assert.equal(built.cost.transforms, 2);
assert.equal(built.cost.drawables, 1);
assert.equal(built.cost.tracks, 2);
assert.deepEqual(
	built.proposal.timelineAppend[0].clips.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
	[
		[12, 24],
		[24, 36]
	]
);
const { args: checkArgs, ...observations } = sample('margin').input;
const advisories = await collectAdvisories(observations, [{ check: 'margin', args: checkArgs }], {
	approved: catalog,
	capabilities: new Set(['sampled-bounds']),
	invoke
});
assert.equal(advisories.length, 1);
assert.equal(advisories[0].metrics[0].value, 0.7);
const report = {
	publisher: hash(archive),
	host: hash(host),
	sdk: sdkHashes,
	providers,
	composition: {
		dispatches,
		origins: motion.origins,
		targets: Object.fromEntries(motion.targets),
		advisories,
		proposal: built.proposal
	},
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
