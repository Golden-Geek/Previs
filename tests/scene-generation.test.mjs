import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalizeModelPlan } from '../scene/planned-scene.ts';
import { providerKeys } from '../scene/provider-limits.ts';
import {
	composePlan,
	planPreflight,
	planRecipeMenu,
	planRecipePreflight,
	preparePlan,
	setPlanRecipe
} from '../scene/stage/scene-generation.ts';

const field = (handle, fields, kind, value) => ({
	at: { handle, fields },
	label: fields.at(-1),
	readOnly: false,
	value: { kind, value }
});
const snapshot = {
	items: [
		{ handle: 'settings', label: 'Settings', enabled: true, branch: 'root', root: 'settings' }
	],
	fields: [
		field('settings', ['seed'], 'int', 31),
		field('settings', ['world', 'meters_per_unit'], 'float', 1)
	],
	selected: [],
	extent: { width: 640, height: 360 },
	operations: ['create', 'set'],
	timeline: { fps: 24, durationNs: '2000000000', atNs: '0' }
};
const input = {
	brief: 'A still selenocarp, with two layered parts repeated twice.',
	scope: 'auto',
	subjects: 1,
	parts: 4,
	instances: 2,
	still: true,
	editable: '',
	exclusions: 'No terrain',
	cameraGoal: '',
	capabilities: '',
	duration: 2,
	fps: 24,
	cues: [],
	frameSize: snapshot.extent,
	snapshot
};
const zero = [0, 0, 0];
const part = {
	id: 'mantle',
	label: 'Selenocarp mantle',
	position: [0, 1, 0],
	rotation: zero,
	size: [1, 0.4, 1],
	color: [0.2, 0.6, 0.8, 1],
	controls: [
		{ property: 'rotation', label: 'Mantle orientation', min: [-90, -90, -90], max: [90, 90, 90] }
	],
	shape: 'capsule'
};
const core = {
	kind: 'assembly',
	key: 'selenocarp',
	label: 'Selenocarp',
	position: zero,
	rotation: zero,
	parts: [part, { ...part, id: 'rib', parent: 'mantle', label: 'Inner rib', shape: 'cylinder' }],
	repeat: { count: 2, step: [3, 0, 0] }
};
const draft = (...operations) => ({
	operations,
	interpretation: 'An editable layered form.',
	limitations: []
});
const creations = (proposal, collection) =>
	proposal.changes.filter(
		(change) => change.kind === 'create' && change.parent.fields[0] === collection
	);
const noProviders = {
	catalog: () => [],
	invokeApproved: () => assert.fail('A core operation cannot call a provider')
};

test('an unfamiliar subject compiles as labelled local geometry and preserves all explicit counts', async () => {
	const { request, routes } = planPreflight(input, noProviders);
	assert.deepEqual(routes, []);
	assert.equal(request.intent.scope, 'create');
	const prompt = JSON.parse(preparePlan(request).input);
	assert.equal(prompt.intent.brief, input.brief);
	assert.deepEqual(prompt.intent.counts, [
		{ of: 'subjects', count: 1, source: 'user' },
		{ of: 'parts', count: 4, source: 'user' },
		{ of: 'instances', count: 2, source: 'user' }
	]);
	const result = await composePlan({ request, result: draft(core) }, noProviders);
	assert.equal(creations(result, 'entities').length, 6);
	assert.deepEqual(
		creations(result, 'surfaces')
			.map(({ label }) => label)
			.sort(),
		['Inner rib', 'Inner rib', 'Selenocarp mantle', 'Selenocarp mantle']
	);
	assert.equal(result.timelineAppend, undefined);
	assert.equal(creations(result, 'controls').length, 4);
	assert.equal(result.changes.filter(({ kind }) => kind === 'bind').length, 4);
	const wrong = await composePlan(
		{ request, result: draft({ ...core, repeat: { count: 1, step: zero } }) },
		noProviders
	);
	assert.deepEqual(wrong.changes, []);
	assert.match(
		wrong.review.diagnostics[0].actual,
		/Expected 4 parts; the expanded plan produced 2/
	);
});

test('repair isolates a framing failure to the original camera and retains the scene and checks', async () => {
	const source = planPreflight(input, noProviders).request;
	const camera = { kind: 'camera', eye: [0, 0, -2], target: zero, fov: 10 };
	const plan = draft(core, camera);
	plan.checks = [{ kind: 'framing', subjects: ['selenocarp'], startS: 0, endS: 1, margin: 0.1 }];
	const first = await composePlan({ request: source, result: plan }, noProviders);
	const context = first.inspection.context;
	const diagnostic = {
		code: 'bounds-screen-clip',
		severity: 'error',
		constraint: true,
		subjects: context.checks[0].subjects,
		expected: 'The subject fits with its required margin.',
		actual: 'The staged view clips the subjects.'
	};
	const { request } = planPreflight(
		{
			...input,
			repair: {
				diagnostics: [diagnostic],
				omittedDiagnostics: 0,
				inspectionContext: first.inspection.repairContext
			}
		},
		noProviders
	);
	const prepared = preparePlan(request);
	assert.equal(prepared.finishMethod, 'finish-repair');
	const { repair } = JSON.parse(prepared.input);
	assert.deepEqual(repair.operations, [camera]);
	assert.deepEqual(repair.keep, [core.key]);
	assert.deepEqual(repair.requirements, plan.checks);
	assert.equal(prepared.input.includes(context.checks[0].subjects[0]), false);
	const adjusted = await composePlan(
		{ request, result: draft({ ...camera, eye: [0, 0, -100] }) },
		noProviders
	);
	assert.deepEqual(adjusted.inspection.repairContext.draft.operations[0], core);
	assert.deepEqual(adjusted.inspection.repairContext.draft.checks, plan.checks);
	assert.equal(creations(adjusted, 'surfaces').length, 4);
	const widened = await composePlan(
		{ request, result: draft({ ...camera, fov: 40 }) },
		noProviders
	);
	assert.deepEqual(widened.changes, []);
	assert.match(widened.review.diagnostics[0].actual, /requested lens was retained/);
});

test('a large brief requires an outline and expands only the approved structure in the captured budget', async () => {
	const large = { ...input, parts: 24 };
	const initial = planPreflight(large, noProviders);
	assert.equal(initial.request.stage, 'outline');
	const premature = await composePlan(
		{ request: initial.request, result: draft(core) },
		noProviders
	);
	assert.deepEqual(premature.changes, []);
	assert.match(premature.review.diagnostics[0].actual, /Review a structural outline/);

	const outline = {
		summary: 'A layered selenocarp.',
		items: [
			{
				key: core.key,
				kind: 'assembly',
				label: core.label,
				description: 'Two named layers, repeated twice.'
			}
		]
	};
	const captured = { ...input, planning: 'outline' };
	const proposed = planPreflight(captured, noProviders);
	const normalized = normalizeModelPlan({
		...draft(),
		inferredCounts: [],
		outline: [{ ...outline, items: outline.items.map((item) => ({ ...item, option: [] })) }]
	});
	const reviewed = await composePlan(
		{ request: proposed.request, result: normalized },
		noProviders
	);
	assert.deepEqual(reviewed, { changes: [], outline });
	const expanded = planPreflight({ ...captured, outline: reviewed.outline }, noProviders);
	assert.equal(expanded.request.stage, 'expand');
	assert.deepEqual(expanded.request.source, proposed.request.source);
	assert.deepEqual(expanded.routes, proposed.routes);
	const extra = await composePlan(
		{ request: expanded.request, result: draft(core, { ...core, key: 'other' }) },
		noProviders
	);
	assert.deepEqual(extra.changes, []);
	assert.match(extra.review.diagnostics[0].actual, /Expand each approved outline item once/);
	const built = await composePlan({ request: expanded.request, result: draft(core) }, noProviders);
	assert.equal(creations(built, 'surfaces').length, 4);
});

test('rank an admitted eight-entry shortlist and check every recipe alias locally before dispatch', async () => {
	const panel = JSON.parse(
		readFileSync(new URL('./fixtures/providers/panel/tests/cases.json', import.meta.url), 'utf8')
	)[0];
	const entries = Array.from({ length: 10 }, (_, index) => ({
		implementation: 'lab.recipe:panel-' + index,
		revision: String(index).repeat(64),
		contract: providerKeys.recipe,
		childInputs: [],
		version: '1.0.0',
		minor: 0,
		descriptor: {
			label: 'Panel ' + index,
			summary: 'A generic hinged panel',
			capabilities: index === 9 ? ['pivot'] : ['surface'],
			search: ['panel'],
			inputs: panel.input.args.map(({ key, kind, unit }) => ({
				key,
				label: key,
				kind,
				unit,
				required: true,
				min: 0.25,
				max: 5
			})),
			outputs: ['surface'],
			attachments: [],
			requires: [],
			estimate: { transforms: 2, drawables: 1, components: 4, tracks: 0, keys: 0 }
		}
	}));
	let calls = 0;
	const features = {
		catalog: () => entries,
		invokeApproved: async (contract, alias) => {
			assert.equal(contract, providerKeys.recipe);
			assert.equal(alias, 'r1');
			calls++;
			return structuredClone(panel.expect);
		}
	};
	const { request, routes } = planPreflight(
		{
			...input,
			subjects: -1,
			parts: -1,
			instances: -1,
			capabilities: 'pivot'
		},
		features
	);
	assert.equal(routes.length, 8);
	assert.equal(routes[0].implementation, entries[9].implementation);
	assert.equal(routes[1].implementation, entries[0].implementation);
	assert(!preparePlan(request).input.includes('lab.recipe:'));
	assert(!preparePlan(request).input.includes(entries[9].revision));
	const call = {
		kind: 'use-recipe',
		key: 'hinge',
		alias: 'r1',
		position: zero,
		rotation: zero,
		args: panel.input.args
	};
	const denied = await composePlan(
		{ request, result: draft(call, { ...call, key: 'other', alias: 'r9' }) },
		features
	);
	assert.deepEqual(denied.changes, []);
	assert.match(denied.review.diagnostics[0].actual, /outside the approved shortlist/);
	assert.equal(calls, 0);
	const accepted = await composePlan({ request, result: draft(call) }, features);
	assert(creations(accepted, 'surfaces').length > 0, JSON.stringify(accepted.review));
	assert.equal(calls, 1);

	const menu = planRecipeMenu(snapshot, features);
	assert.equal(menu.groups[0].options.length, 11);
	const option = menu.groups[0].options.find(({ source }) => source === entries[8].implementation);
	assert(option);
	assert(routes.every(({ implementation }) => implementation !== option.source));
	const picked = planRecipePreflight(
		{ snapshot, input: { entries: [{ option: option.key }] } },
		features
	);
	assert.equal(picked.routes[0].implementation, option.source);
	assert.deepEqual(setPlanRecipe(picked.request).changes, [
		{
			kind: 'set',
			at: { handle: 'settings', fields: ['generation', 'recipe'] },
			value: { kind: 'str', value: option.key }
		}
	]);
	const required = planPreflight(
		{
			...input,
			parts: -1,
			instances: -1,
			snapshot: {
				...snapshot,
				fields: [...snapshot.fields, field('settings', ['generation', 'recipe'], 'str', option.key)]
			}
		},
		features
	);
	assert.equal(required.routes[0].implementation, option.source);
	const requiredPrompt = preparePlan(required.request).input;
	assert.equal(JSON.parse(requiredPrompt).requiredRecipe, 'r1');
	assert(!requiredPrompt.includes(option.key));
	const bypassed = await composePlan({ request: required.request, result: draft(core) }, features);
	assert.deepEqual(bypassed.changes, []);
	assert.match(bypassed.review.diagnostics[0].actual, /omitted the chosen recipe/);
	assert.equal(calls, 1);
	const pinned = await composePlan({ request: required.request, result: draft(call) }, features);
	assert(creations(pinned, 'surfaces').length > 0);
	assert.equal(calls, 2);

	const stale = await composePlan(
		{ request, result: draft(call) },
		{
			...features,
			invokeApproved: () => {
				throw { message: 'A recipe in the approved shortlist changed. Start generation again.' };
			}
		}
	);
	assert.deepEqual(stale.changes, []);
	assert.match(stale.review.diagnostics[0].actual, /shortlist changed/);
	assert.equal(calls, 2);
});

test('an existing scene defaults to edits and an environment can be described without extra geometry', async () => {
	const existing = {
		...snapshot,
		items: [
			...snapshot.items,
			{
				handle: 'private-row',
				label: 'Local body',
				branch: 'row',
				enabled: true,
				parent: { handle: 'settings', fields: ['entities'] }
			}
		],
		fields: [
			...snapshot.fields,
			field('private-row', ['key'], 'str', 'local/body'),
			field('private-row', ['position'], 'vec3', zero),
			field('private-row', ['rotation'], 'vec3', zero),
			field('private-row', ['pivot'], 'vec3', zero),
			field('private-row', ['scale'], 'float', 1)
		],
		selected: ['private-row']
	};
	const { request } = planPreflight(
		{
			...input,
			brief: 'Give the scene a blue sky.',
			subjects: 0,
			parts: 0,
			instances: 0,
			snapshot: existing
		},
		noProviders
	);
	assert.equal(request.intent.scope, 'edit');
	assert(!preparePlan(request).input.includes('private-row'));
	assert(!preparePlan(request).input.includes('local/body'));
	assert.deepEqual(JSON.parse(preparePlan(request).input).intent.sources, {
		still: 'user',
		editable: 'default',
		cameraGoal: 'default',
		exclusions: 'user'
	});
	const result = await composePlan(
		{
			request,
			result: draft({ kind: 'background', top: [0, 0.1, 0.8, 1], bottom: [0, 0.3, 0.5, 1] })
		},
		noProviders
	);
	assert.equal(result.changes.length, 4);
	assert(
		result.changes.every(
			(change) =>
				change.kind === 'set' && change.at.fields.slice(0, 2).join('/') === 'world/background'
		)
	);
	const pose = { kind: 'pose', target: 'e1', property: 'rotation', value: [0, 25, 0] };
	const selected = await composePlan({ request, result: draft(pose) }, noProviders);
	assert.deepEqual(selected.changes, [
		{
			kind: 'set',
			at: { handle: 'private-row', fields: ['rotation'] },
			value: { kind: 'vec3', value: [0, 25, 0] }
		}
	]);
	const wrongTarget = await composePlan(
		{ request, result: draft({ ...pose, target: 'e99' }) },
		noProviders
	);
	assert.deepEqual(wrongTarget.changes, []);
	assert.match(wrongTarget.review.diagnostics[0].actual, /captured editable entity/);
});
