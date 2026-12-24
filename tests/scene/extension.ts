// The package test copies this entry to the root of a disposable author project.
import { defineExtension, schema } from '@golden/sdk';
import { indexPlan } from './scene/index.ts';
import { compile } from './scene/compile.ts';
import { capture, limits } from './tests/fixtures/scene/capture.ts';
import { ship, creature, house, unnamed } from './tests/fixtures/scene/assemblies.ts';

const owner = 'lab.scene';
const contract = 'lab.scene.members';
const member = schema.record([
	schema.field('key', schema.string(129)),
	schema.field('kind', schema.string(32)),
	schema.field('seed', schema.integer(0, 4294967295)),
	schema.field('parent', schema.string(129), false)
]);

export default defineExtension({
	id: owner,
	name: 'Scene members',
	version: '1.0.0',
	publishes: [
		{
			owner,
			key: 'lab.scene.members@1',
			minor: 0,
			documentation: 'Inspect qualified member keys, parents and deterministic seeds.',
			input: schema.document(schema.integer(0, 3)),
			output: schema.document(
				schema.record([
					schema.field('members', schema.list(member, 64)),
					schema.field('compiled', schema.string(65536))
				])
			),
			contribution: null,
			participation: ['provide'],
			cardinality: 'single',
			selection: 'none',
			classes: ['quickJs'],
			permissions: [],
			budget: { maxInputBytes: 16, maxOutputBytes: 65536, timeoutMs: 500 },
			defaultImplementation: null,
			fallback: 'rejectInvocation',
			preparation: 'prepare',
			retirement: 'cancel'
		}
	],
	contributes: [{ id: 'members', contract, major: 1, kind: 'provide', handler: 'members' }],
	permissions: [],
	activate(context) {
		context.features.bind('members', (input) => {
			const example = [ship, creature, house, unnamed][input];
			const members = [...indexPlan(example.plan).values()].map((row) => ({
				key: row.key,
				kind: row.kind,
				seed: row.seedForVariation,
				...(row.kind === 'entity' && row.parent ? { parent: row.parent } : {})
			}));
			const compiled = compile(example.plan, capture(example.plan), limits);
			return { members, compiled: JSON.stringify(compiled) };
		});
	}
});
