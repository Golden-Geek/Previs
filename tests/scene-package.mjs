// node tests/scene-package.mjs <Golden CLI module> <host sdk.json>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { indexPlan } from '../scene/index.ts';
import { compile } from '../scene/compile.ts';
import { capture, limits } from './fixtures/scene/capture.ts';
import { ship, creature, house, unnamed } from './fixtures/scene/assemblies.ts';

const [cli, host] = process.argv.slice(2).map((p) => resolve(p));
assert(cli && host, 'Supply the Golden CLI and a standalone SDK export');
using project = mkdtempDisposableSync(join(tmpdir(), 'previs-scene-'));
const copy = (from, to) =>
	cpSync(join(import.meta.dirname, from), join(project.path, to), { recursive: true });
copy('../scene', 'scene');
copy('fixtures/scene', 'tests/fixtures/scene');
copy('scene/extension.ts', 'extension.ts');

const cases = [ship, creature, house, unnamed].map(({ plan }, input) => ({
	id: 'assembly-' + input,
	contribution: 'members',
	input,
	expect: {
		members: [...indexPlan(plan).values()].map((row) => ({
			key: row.key,
			kind: row.kind,
			seed: row.seedForVariation,
			...(row.kind === 'entity' && row.parent ? { parent: row.parent } : {})
		})),
		compiled: JSON.stringify(compile(plan, capture(plan), limits))
	}
}));
writeFileSync(join(project.path, 'tests/cases.json'), JSON.stringify(cases));
const report = JSON.parse(
	execFileSync(process.execPath, [cli, 'test', project.path, '--host', host, '--json'], {
		encoding: 'utf8',
		windowsHide: true,
		cwd: project.path
	})
);
assert.equal(report.authorTest.tests.length, cases.length);
for (const sample of cases) {
	const result = report.authorTest.tests.find((r) => r.id === sample.id);
	assert.deepEqual(result.actual, sample.expect);
	console.log(
		'QuickJS matches Node for',
		sample.id,
		sample.expect.members.length,
		'members and',
		JSON.parse(sample.expect.compiled).cost.changes,
		'edits'
	);
}
console.log('Tested archive', report.authorTest.digest);
