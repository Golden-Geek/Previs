import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compile } from '../scene/compile.ts';
import { composeMotion, composeRecipes } from '../scene/compose-providers.ts';
import { handle, parseLogicalKey } from '../scene/identity.ts';
import { collectAdvisories } from '../scene/provider-checks.ts';
import { providerKeys } from '../scene/provider-limits.ts';
import { world } from './fixtures/scene/assemblies.ts';
import { capture, limits } from './fixtures/scene/capture.ts';

const [{ input: panelInput, expect: panel }] = JSON.parse(
	readFileSync(new URL('./fixtures/providers/panel/tests/cases.json', import.meta.url), 'utf8')
);
const [{ input: phaseInput, expect: phase }] = JSON.parse(
	readFileSync(new URL('./fixtures/providers/phase/tests/cases.json', import.meta.url), 'utf8')
);
const pin = panel.rows[0];
const post = { kind: 'fragment', root: 'pin', rows: [{ ...pin, label: 'Post' }], tracks: [] };
const plan = { scope: 'create', seed: 31, durationS: 2, fps: 24, world, placements: [] };
const zero = { transforms: 0, components: 0, drawables: 0, tracks: 0, keys: 0 };
const number = (key, min, max, fallback) => ({
	key,
	label: key,
	kind: 'number',
	unit: 'm',
	required: fallback === undefined,
	min,
	max,
	...(fallback === undefined ? {} : { default: fallback })
});
const entry = (implementation, inputs = [], estimate = zero, requires = []) => ({
	contract: providerKeys.recipe,
	implementation,
	version: '1.0.0',
	minor: 0,
	revision: implementation.startsWith('lab.panel') ? 'a'.repeat(64) : 'b'.repeat(64),
	childInputs: [],
	descriptor: { inputs, estimate, requires }
});
const panelEntry = entry('lab.panel:build', [
	number('width', 0.25, 5),
	number('height', 0.25, 8, 2)
]);
const postEntry = entry('lab.post:build');
const first = { invocation: 'first', recipe: 'r1', args: panelInput.args, detail: 'standard' };
const second = { invocation: 'second', recipe: 'r2', args: [], detail: 'fine' };

function setup(invoke) {
	const log = [];
	const site = {
		attachment: panelInput.attachment,
		sockets: [],
		capabilities: new Set(),
		references: new Map()
	};
	const session = {
		approved: new Map([
			['r1', panelEntry],
			['r2', postEntry]
		]),
		sites: new Map([
			['first', site],
			['second', site]
		]),
		invoke: async (route, input) => {
			log.push({ route, input });
			return invoke ? invoke(route, input) : structuredClone(route === 'r1' ? panel : post);
		}
	};
	return { log, session, site };
}

test('independent recipes preserve exact route provenance, stable seeds and distinct member identities', async () => {
	const { log, session } = setup();
	const selected = { ...limits, transforms: 3, drawables: 2, components: 7 };
	const batch = await composeRecipes(plan, capture(plan), selected, [second, first], session);
	assert.deepEqual(
		log.map(({ route }) => route),
		['r1', 'r2']
	);
	assert.deepEqual(log[0].input.args, [
		{ key: 'height', kind: 'number', unit: 'm', value: 2 },
		...first.args
	]);
	assert.equal(log[0].input.remaining.transforms, 3);
	assert.equal(log[1].input.remaining.transforms, 1);
	assert.equal(log[1].input.remaining.components, 1);
	assert.ok(log.every(({ input }) => input.remaining.depth === 64));
	assert.deepEqual(
		batch.origins.map(({ provider }) => provider.implementation),
		['lab.panel:build', 'lab.post:build']
	);
	assert.equal(batch.origins[0].provider.revision, panelEntry.revision);
	assert.equal(batch.origins[0].arguments[0].input.value, 2);
	assert.notEqual(batch.origins[0].seed, batch.origins[1].seed);
	const reordered = await composeRecipes(plan, capture(plan), selected, [first, second], session);
	assert.deepEqual(reordered, batch);
	const alone = await composeRecipes(plan, capture(plan), selected, [second], session);
	assert.equal(alone.origins[0].seed, batch.origins[1].seed);
	const { proposal } = compile(
		batch.plan,
		{ ...capture(batch.plan), approvedOrigins: batch.origins },
		selected
	);
	const logicalFields = proposal.changes.filter(
		(change) => change.kind === 'set' && change.at.fields[0] === 'key'
	);
	assert.ok(logicalFields.some(({ value }) => value.value === 'first/pin'));
	assert.ok(logicalFields.some(({ value }) => value.value === 'second/pin'));
});

test('a recipe fingerprint follows generated output independently of its reviewed route', async () => {
	const fingerprint = (text) => createHash('sha256').update(text).digest('hex');
	const build = async (revision, output) => {
		const { session } = setup(() => output);
		session.approved.set('r1', { ...panelEntry, revision });
		const result = await composeRecipes(plan, capture(plan), limits, [first], {
			...session,
			fingerprint
		});
		return result.origins[0];
	};
	const original = await build('a'.repeat(64), panel);
	const reordered = {
		...panel,
		rows: panel.rows.map((row) => Object.fromEntries(Object.entries(row).reverse()))
	};
	const replay = await build('b'.repeat(64), reordered);
	assert.notEqual(replay.provider.revision, original.provider.revision);
	assert.equal(replay.generatedFingerprint, original.generatedFingerprint);
	const changed = await build('b'.repeat(64), {
		...panel,
		rows: panel.rows.map((row) => (row.id === 'pin' ? { ...row, position: [1, 0, 0] } : row))
	});
	assert.notEqual(changed.generatedFingerprint, original.generatedFingerprint);
});

test('reject invalid arguments, duplicate invocations and unresolved aliases before dispatch', async () => {
	for (const [calls, pattern] of [
		[[first, first], /Duplicate provider invocation/],
		[[{ ...first, recipe: 'other' }], /Unapproved recipe/],
		[[first, { ...second, args: first.args }], /Unknown or repeated argument/],
		[[{ ...first, args: [{ ...first.args[0], unit: 'deg' }] }], /Wrong argument unit/],
		[[{ ...first, args: [] }], /Missing argument/]
	]) {
		const { log, session } = setup();
		await assert.rejects(composeRecipes(plan, capture(plan), limits, calls, session), pattern);
		assert.deepEqual(log, []);
	}
});

test('provider rows stay within their own fragment and actual cost wins over the estimate', async () => {
	for (const [change, pattern] of [
		[(output) => (output.rows[1].parent = 'second/pin'), /local key/],
		[(output) => (output.rows[1].parent = 'somewhere'), /expected local entity/],
		[(output) => (output.rows[1].id = output.root), /Duplicate member/],
		[(output) => delete output.rows[1].parent, /outside its root/],
		[(output) => (output.rows.at(-1).binding.argument = 'unknown'), /Unbound recipe control/],
		[(output) => (output.rows.at(-1).input.value = 4), /control differs from its argument/]
	]) {
		const { log, session } = setup(() => {
			const output = structuredClone(panel);
			change(output);
			return output;
		});
		await assert.rejects(
			composeRecipes(plan, capture(plan), limits, [first, second], session),
			pattern
		);
		assert.deepEqual(
			log.map(({ route }) => route),
			['r1']
		);
	}
	const { log, session } = setup();
	await assert.rejects(
		composeRecipes(plan, capture(plan), { ...limits, drawables: 0 }, [first, second], session),
		/Exceeded drawables budget/
	);
	assert.deepEqual(
		log.map(({ route }) => route),
		['r1']
	);
	session.approved.set(
		'r1',
		entry('lab.panel:build', panelEntry.descriptor.inputs, { ...zero, drawables: 1 })
	);
	log.length = 0;
	await assert.rejects(
		composeRecipes(plan, capture(plan), { ...limits, drawables: 0 }, [first, second], session),
		/Insufficient provider allowance for drawables/
	);
	assert.deepEqual(log, []);
});

test('recipe reference arguments retain approved typed identities behind local aliases', async () => {
	const { log, session, site } = setup();
	const key = parseLogicalKey('captured/pin');
	const existing = { ...pin, key, handle: handle('existing'), overrides: [] };
	delete existing.id;
	const base = { ...plan, scope: 'add' };
	delete base.world;
	const captured = {
		...capture(base),
		snapshot: { ...base, world, rows: [existing], origins: [] }
	};
	site.references.set('anchor', key);
	const anchor = {
		kind: 'reference',
		key: 'anchor',
		label: 'Anchor',
		required: true,
		target: 'entity'
	};
	session.approved.set('r2', entry('lab.post:build', [anchor]));
	const call = { ...second, args: [{ kind: 'reference', key: 'anchor', value: 'anchor' }] };
	const batch = await composeRecipes(base, captured, limits, [call], session);
	assert.deepEqual(log[0].input.references, [{ handle: 'anchor', label: 'Pin', type: 'entity' }]);
	assert.deepEqual(batch.origins[0].arguments, [
		{ key: 'anchor', input: { kind: 'reference', value: key } }
	]);
	const { proposal } = compile(batch.plan, { ...captured, approvedOrigins: batch.origins }, limits);
	assert.ok(
		proposal.changes.some((edit) => edit.kind === 'reference' && edit.target?.handle === 'existing')
	);
	site.references.set('anchor', parseLogicalKey('other/pin'));
	await assert.rejects(
		composeRecipes(base, captured, limits, [call], session),
		/Unapproved recipe reference/
	);
});

const swing = {
	invocation: 'turn',
	motion: 'm1',
	args: [],
	interval: phaseInput.interval,
	phase: phaseInput.phase
};

function motionSetup(invoke, target = 'first/pin') {
	const log = [];
	const site = {
		interval: { startS: 0, endS: 2 },
		capabilities: new Set(['rotation']),
		targets: new Map([
			['pin', { key: parseLogicalKey(target), properties: ['rotation'], sockets: [] }]
		])
	};
	const session = {
		approved: new Map([
			[
				'm1',
				{ ...entry('lab.phase:swing', [], zero, ['rotation']), contract: providerKeys.motion }
			],
			['m2', { ...entry('lab.turn:hold'), contract: providerKeys.motion }]
		]),
		sites: new Map([
			['turn', site],
			['alternate', site]
		]),
		invoke: async (route, input) => {
			log.push({ route, input });
			return invoke ? invoke(route, input) : structuredClone(phase);
		}
	};
	return { session, site, log };
}

async function buildPanel() {
	const { session } = setup();
	const batch = await composeRecipes(plan, capture(plan), limits, [first], session);
	return { ...batch, capture: { ...capture(batch.plan), approvedOrigins: batch.origins } };
}

test('motion appends its own track identities and binds only the selected recipe member', async () => {
	const initial = await buildPanel();
	const { log, session } = motionSetup();
	const combined = await composeMotion(initial.plan, initial.capture, limits, [swing], session);
	assert.deepEqual([...combined.targets], [['turn/swing-0', 'first/pin']]);
	assert.deepEqual(log[0].input.targets, [
		{
			handle: 'pin',
			position: pin.position,
			rotation: pin.rotation,
			pivot: pin.pivot,
			scale: pin.scale,
			sockets: [],
			properties: ['rotation']
		}
	]);
	assert.equal(combined.origins[1].provider.implementation, 'lab.phase:swing');
	assert.equal(combined.cost.tracks, 2);
	assert.equal(combined.cost.keys, 3);
	const { proposal } = compile(
		combined.plan,
		{
			...capture(plan),
			approvedOrigins: combined.origins,
			approvedMotionTargets: combined.targets,
			appendTimeline: true
		},
		limits
	);
	assert.deepEqual(
		proposal.timelineAppend.map(({ clips }) =>
			clips.map(({ startFrame, endFrame }) => [startFrame, endFrame])
		),
		[
			[
				[12, 24],
				[24, 36]
			]
		]
	);
	const clipHandles = proposal.timelineAppend[0].clips.map(({ handle }) => handle);
	assert.equal(
		proposal.changes.filter(
			(edit) => edit.kind === 'create' && clipHandles.includes(edit.parent.handle)
		).length,
		2
	);
	const pinKey = proposal.changes.find(
		(edit) => edit.kind === 'set' && edit.at.fields[0] === 'key' && edit.value.value === 'first/pin'
	);
	assert.ok(pinKey);
	const trackTargets = proposal.changes.filter(
		(edit) => edit.kind === 'reference' && edit.at.fields[0] === 'target'
	);
	assert.deepEqual(
		trackTargets.map(({ target }) => target?.handle),
		Array(2).fill(pinKey.at.handle)
	);
	assert.equal(initial.plan.placements.length, 1);
});

test('provider lengths stay physical while authored geometry and translated keys use scene units', async () => {
	const recipe = setup();
	const initial = await composeRecipes(plan, capture(plan), limits, [first], {
		...recipe.session,
		metresPerUnit: 2
	});
	const rows = initial.plan.placements[0].fragment.rows;
	assert.deepEqual(rows.find(({ id }) => id === 'pin').position, [1, 0.5, 0]);
	assert.deepEqual(rows.find(({ id }) => id === 'face').dimensions, [0.75, 1, 0.03]);
	assert.equal(rows.find(({ id }) => id === 'width').input.value, 1.5);
	const move = motionSetup(() => ({
		tracks: [
			{
				...phase.tracks[0],
				channel: 'vector',
				unit: 'm',
				property: 'position',
				interpolation: 'linear',
				keys: [
					{ timeS: 0.5, value: [0, 0, 0] },
					{ timeS: 1.5, value: [4, 0, 0] }
				]
			}
		]
	}));
	move.site.targets.get('pin').properties = ['position'];
	const moved = await composeMotion(
		initial.plan,
		{ ...capture(initial.plan), approvedOrigins: initial.origins },
		limits,
		[swing],
		{ ...move.session, metresPerUnit: 2 }
	);
	assert.deepEqual(move.log[0].input.targets[0].position, pin.position);
	assert.deepEqual(moved.plan.placements.at(-1).fragment.rows[0].keys[1].value, [2, 0, 0]);
});

test('motion rejects unapproved targets, property writes, timing and duplicate IDs', async () => {
	const initial = await buildPanel();
	for (const [change, pattern] of [
		[(output) => (output.tracks[0].target.entity = 'first/pin'), /approved target properties/],
		[(output) => (output.tracks[0].property = 'position'), /approved target properties/],
		[(output) => (output.tracks[0].interval.startS = 0), /approved interval/],
		[(output) => (output.tracks[0].keys[1].timeS = 1.01), /keys must be on frames/],
		[(output) => output.tracks.push(output.tracks[0]), /Duplicate motion track/]
	]) {
		const { session } = motionSetup(() => {
			const output = structuredClone(phase);
			change(output);
			return output;
		});
		await assert.rejects(
			composeMotion(initial.plan, initial.capture, limits, [swing], session),
			pattern
		);
	}
});

test('motion override checks include other providers and tracks already in the capture', async () => {
	const initial = await buildPanel();
	const other = { ...swing, invocation: 'alternate', motion: 'm2' };
	const configure = (blend) => {
		const output = structuredClone(phase);
		output.tracks[0].blend = blend;
		return output;
	};
	const { session, log } = motionSetup(() => configure('override'));
	await assert.rejects(
		composeMotion(initial.plan, initial.capture, limits, [swing, other], session),
		/Overlapping override tracks/
	);
	assert.deepEqual(
		log.map(({ route }) => route),
		['m2', 'm1']
	);
	const additive = motionSetup((route) => configure(route === 'm1' ? 'add' : 'override'));
	const batch = await composeMotion(
		initial.plan,
		initial.capture,
		limits,
		[swing, other],
		additive.session
	);
	assert.equal(batch.cost.tracks, 4);
	assert.deepEqual(
		[...batch.targets],
		[
			['alternate/swing-0', 'first/pin'],
			['turn/swing-0', 'first/pin']
		]
	);
	const lowered = compile(
		batch.plan,
		{
			...capture(plan),
			approvedOrigins: batch.origins,
			approvedMotionTargets: batch.targets,
			appendTimeline: true
		},
		limits
	);
	assert.equal(lowered.proposal.timelineAppend.length, 1);
	assert.equal(lowered.proposal.timelineAppend[0].clips.length, 2);
	const staggered = motionSetup((route) => {
		const output = configure('add');
		if (route === 'm1') {
			const track = output.tracks[0];
			track.interval = { startS: 0.75, endS: 1.75 };
			track.keys.forEach((key) => (key.timeS += 0.25));
		}
		return output;
	});
	const overlapping = await composeMotion(
		initial.plan,
		initial.capture,
		limits,
		[{ ...swing, interval: { startS: 0.75, endS: 1.75 } }, other],
		staggered.session
	);
	const separate = compile(
		overlapping.plan,
		{
			...capture(plan),
			approvedOrigins: overlapping.origins,
			approvedMotionTargets: overlapping.targets,
			appendTimeline: true
		},
		limits
	);
	assert.deepEqual(
		separate.proposal.timelineAppend.map(({ clips }) =>
			clips.map(({ startFrame, endFrame }) => [startFrame, endFrame])
		),
		[
			[
				[12, 24],
				[24, 36]
			],
			[
				[18, 30],
				[30, 42]
			]
		]
	);

	const base = { ...plan, scope: 'add' };
	delete base.world;
	const existing = {
		...pin,
		key: parseLogicalKey('captured/pin'),
		handle: handle('existing'),
		overrides: []
	};
	const existingTrack = {
		...configure('override').tracks[0],
		key: parseLogicalKey('captured/motion'),
		handle: handle('existing-track'),
		target: { role: 'row', entity: existing.handle },
		overrides: []
	};
	delete existing.id;
	delete existingTrack.id;
	const captured = {
		...capture(base),
		snapshot: { ...base, world, rows: [existing, existingTrack], origins: [] }
	};
	const overlap = motionSetup(() => configure('override'), 'captured/pin');
	await assert.rejects(
		composeMotion(base, captured, limits, [swing], overlap.session),
		/Overlapping override tracks/
	);
});

const [{ input: observations, expect: margin }] = JSON.parse(
	readFileSync(new URL('./fixtures/providers/margin/tests/cases.json', import.meta.url), 'utf8')
);
const checkers = [
	{ check: 'a', args: [] },
	{ check: 'b', args: [] }
];

function checkSetup(change) {
	const log = [];
	const session = {
		approved: new Map([
			['a', { ...entry('lab.wide:check'), contract: providerKeys.check }],
			['b', { ...entry('lab.frame:check'), contract: providerKeys.check }]
		]),
		capabilities: new Set(),
		invoke: async (route, input) => {
			log.push({ route, input });
			const output = structuredClone(margin);
			change?.(output.diagnostics[0], route);
			return output;
		}
	};
	return { log, session };
}

test('advisory checks run in qualified route order and deduplicate matching findings', async () => {
	const { log, session } = checkSetup((finding, route) => {
		if (route === 'b') finding.severity = 'info';
	});
	const results = await collectAdvisories(observations, checkers, session);
	assert.deepEqual(
		log.map(({ route }) => route),
		['b', 'a']
	);
	assert.deepEqual(results, [{ ...margin.diagnostics[0], provider: 'lab.wide:check' }]);
	assert.deepEqual(
		await collectAdvisories(observations, [...checkers].reverse(), session),
		results
	);
});

test('advisories reject unknown subjects, severity escalation and outside intervals', async () => {
	for (const [change, pattern] of [
		[(finding) => (finding.targets = ['other']), /Unapproved check subject/],
		[(finding) => (finding.severity = 'error'), /advisory diagnostics only/],
		[(finding) => (finding.interval.endS = 2), /outside its approved interval/],
		[(finding) => finding.metrics.push(finding.metrics[0]), /Duplicate diagnostic metric/]
	]) {
		const { session } = checkSetup(change);
		await assert.rejects(collectAdvisories(observations, checkers, session), pattern);
	}
});
