import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { providerKeys } from '../scene/provider-limits.ts';
import {
	providerMenu,
	providerPreflight,
	composeProviders,
	inspectProviders
} from '../scene/stage/reviewed-author.ts';

const sample = (fixture) =>
	JSON.parse(
		readFileSync(
			new URL(`./fixtures/providers/${fixture}/tests/cases.json`, import.meta.url),
			'utf8'
		)
	)[0];
const width = {
	key: 'width',
	label: 'Width',
	required: true,
	kind: 'number',
	unit: 'm',
	min: 0.25,
	max: 5
};
const height = {
	key: 'height',
	label: 'Height',
	required: false,
	kind: 'number',
	unit: 'm',
	min: 0.25,
	max: 8,
	default: 2
};
const entry = (implementation, contract, inputs, requires, n) => ({
	implementation,
	contract,
	childInputs: [],
	version: '1.0.0',
	minor: 0,
	revision: n.repeat(64),
	descriptor: {
		label: implementation,
		summary: 'Test provider',
		requires,
		inputs,
		capabilities: [],
		search: [],
		outputs: [],
		attachments: [],
		estimate: { transforms: 0, drawables: 0, components: 0, tracks: 0, keys: 0 }
	}
});
const panel = entry('lab.test-panel:panel', providerKeys.recipe, [width, height], [], 'a');
const swing = entry('lab.test-turn:swing', providerKeys.motion, [], ['rotation'], 'b');
const margin = entry('lab.test-margin:margin', providerKeys.check, [], ['sampled-bounds'], 'c');
const field = (handle, fields, kind, value) => ({
	at: { handle, fields },
	label: fields.at(-1),
	readOnly: false,
	value: { kind, value }
});
const settings = {
	handle: 'settings',
	label: 'Settings',
	enabled: true,
	branch: 'root',
	root: 'settings',
	schema: 'studio.previs:scene-settings'
};
const snapshot = {
	items: [settings],
	fields: [
		field('settings', ['seed'], 'int', 31),
		field('settings', ['world', 'meters_per_unit'], 'float', 1)
	],
	selected: [],
	extent: { width: 640, height: 360 },
	operations: ['create', 'set'],
	timeline: { fps: 24, durationNs: '2000000000', atNs: '0' }
};
const select = (group, id, provider, extra = {}) => ({
	group,
	id,
	option: `${provider.implementation}|${provider.revision}`,
	args: [],
	context: [],
	...extra
});

function fixture() {
	const calls = [];
	const features = {
		catalog: (contract) => [panel, swing, margin].filter((route) => route.contract === contract),
		invokeApproved: async (contract, alias, input) => {
			calls.push({ contract, alias, input });
			if (contract === providerKeys.recipe) return structuredClone(sample('panel').expect);
			if (contract === providerKeys.motion) {
				const result = structuredClone(sample('phase').expect);
				result.tracks[0].target.entity = 'target';
				return result;
			}
			return structuredClone(sample('margin').expect);
		}
	};
	return { features, calls };
}

test('reviewed menus describe exact revisions, and a stale choice retains the requested revision', () => {
	const { features } = fixture();
	const menu = providerMenu(snapshot, features);
	assert.equal(menu.groups[0].options[0].key, `${panel.implementation}|${panel.revision}`);
	assert.equal(menu.groups[1].targetGroup, 'recipes');
	const stale = select('recipes', 'p1', { ...panel, revision: 'd'.repeat(64) });
	const result = providerPreflight({ snapshot, input: { entries: [stale] } }, features);
	assert.deepEqual(result.routes, [
		{
			handle: 'p1',
			contract: panel.contract,
			implementation: panel.implementation,
			revision: 'd'.repeat(64)
		}
	]);
	assert.match(result.request.issue, /selected provider changed/);
});

test('reviewed service passes typed context across preflight, composition and staged inspection', async () => {
	const { features, calls } = fixture();
	const entries = [
		select('recipes', 'p1', panel, {
			args: [{ key: 'width', kind: 'number', unit: 'm', value: 1.5 }]
		}),
		select('motion', 'm1', swing, {
			target: 'p1',
			context: [
				{ key: 'from', kind: 'number', unit: 's', value: 0.5 },
				{ key: 'to', kind: 'number', unit: 's', value: 1.5 }
			]
		}),
		select('checks', 'c1', margin)
	];
	const { request, routes } = providerPreflight({ snapshot, input: { entries } }, features);
	assert.equal(request.issue, undefined);
	assert.deepEqual(
		routes.map(({ handle }) => handle),
		['p1', 'm1', 'c1']
	);
	const proposal = await composeProviders(request, features);
	assert.equal(proposal.timelineAppend[0].clips.length, 2);
	assert.deepEqual(
		calls.map(({ alias }) => alias),
		['p1', 'm1']
	);
	const native = {
		items: [
			settings,
			{
				handle: 'panel',
				label: 'Hinged panel',
				enabled: true,
				branch: 'row',
				parent: { handle: 'settings', fields: ['entities'] }
			}
		],
		fields: [
			...snapshot.fields,
			field('panel', ['key'], 'str', 'provider-1-p1/pin'),
			{
				at: { handle: 'panel', fields: ['parent'] },
				label: 'Parent',
				readOnly: false,
				value: { kind: 'reference' }
			},
			field('settings', ['camera', 'safe_margin'], 'float', 0.1)
		]
	};
	const observations = {
		snapshot: native,
		extent: { width: 640, height: 640 },
		poseSamples: [
			{
				atNs: '500000000',
				camera: {
					eye: [0, 0, 0],
					target: [0, 0, 1],
					fov: 90,
					roll: 0
				},
				selection: [{ handle: 'panel', bounds: { min: [4, -1, 4], max: [6, 1, 6] } }]
			}
		]
	};
	const inspection = await inspectProviders({ request, observations }, features);
	assert.equal(calls.at(-1).alias, 'c1');
	assert.equal(inspection.diagnostics[0].severity, 'warning');
	assert.match(inspection.diagnostics[0].actual, /normalized-overflow 0\.700/);
});
