import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalizeModelOutline, normalizeModelPlan } from '../scene/planned-scene.ts';
import { recipeSelection } from '../scene/planning.ts';
import { providerKeys } from '../scene/provider-limits.ts';
import { composePlan, planPreflight, preparePlan } from '../scene/stage/scene-generation.ts';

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
const distance = (coordinates, unit = 'm') => ({ coordinates, unit });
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
const creations = (proposal, collection) => {
	const members = new Set();
	return proposal.changes.filter((change) => {
		if (change.kind !== 'create') return false;
		if (
			change.parent.fields[0] !== collection &&
			(change.parent.fields.length || !members.has(change.parent.handle))
		)
			return false;
		members.add(change.handle);
		return true;
	});
};
const noProviders = {
	catalog: () => [],
	invokeApproved: () => assert.fail('A core operation cannot call a provider')
};

test('an unfamiliar subject compiles as labelled local geometry and preserves all explicit counts', async () => {
	const { request, routes } = await planPreflight(input, noProviders);
	assert.deepEqual(routes, []);
	assert.equal(request.intent.scope, 'create');
	const prepared = preparePlan(request);
	const prompt = JSON.parse(prepared.input);
	assert.deepEqual(prepared.finishConstraints, [
		{ kind: 'choices', path: ['authoring', 'scene', 'operations', '[]'], allow: ['assembly'] },
		{ kind: 'max-items', path: ['outline'], max: 0 },
		{
			kind: 'choices',
			path: ['reviewChecks', '[]'],
			allow: ['framing', 'pin', 'hold', 'attachment', 'hinge', 'control']
		}
	]);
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

test('a generated ring authors its wall in scene units and rejects a filled opening', async () => {
	const capture = {
		...snapshot,
		fields: [
			field('settings', ['seed'], 'int', 31),
			field('settings', ['world', 'meters_per_unit'], 'float', 2)
		]
	};
	const { request } = await planPreflight({ ...input, snapshot: capture, parts: 2 }, noProviders);
	const ring = { ...part, shape: 'ring', size: [4, 0.2, 4], wallThickness: 0.4 };
	const plan = await composePlan(
		{ request, result: draft({ ...core, parts: [ring] }) },
		noProviders
	);
	const geometry = creations(plan, 'geometries');
	assert.equal(geometry.length, 2);
	const edits = plan.changes.filter(({ at }) => at?.handle === geometry[0].handle);
	assert.equal(edits.find(({ at }) => at.fields[0] === 'shape').value.value, 'ring');
	assert.equal(edits.find(({ at }) => at.fields[0] === 'thickness').value.value, 0.2);
	const blocked = await composePlan(
		{ request, result: draft({ ...core, parts: [{ ...ring, wallThickness: 2 }] }) },
		noProviders
	);
	assert.deepEqual(blocked.changes, []);
	assert.match(blocked.review.diagnostics[0].actual, /Ring wall thickness/);
});

test('only an explicitly initialized scale control changes the generated transform scale', async () => {
	const { request } = await planPreflight({ ...input, parts: 2 }, noProviders);
	const motion = [];
	const control = { property: 'scale', label: 'Part scale', min: 0.5, max: 2 };
	const plan = (initial) =>
		normalizeModelPlan({
			interpretation: 'An editable scale control.',
			limitations: [],
			blockingConflict: [],
			counts: [],
			outline: [],
			backgroundGradient: [],
			cameraView: [],
			authoring: {
				kind: 'scene',
				operations: [
					{
						action: 'assembly',
						key: 'test',
						assemblyLabel: 'Display',
						assemblyPlacement: { frame: 'world' },
						copies: [{ ...core.repeat, step: distance(core.repeat.step) }],
						parts: [
							{
								id: part.id,
								partLabel: part.label,
								size: distance(part.size),
								shape: part.shape,
								color: part.color,
								rotation: zero,
								position: distance(part.position),
								parent: [],
								pivot: [],
								wallThickness: [],
								motion,
								controls: [[{ ...control, initial }]]
							}
						]
					}
				]
			}
		});
	for (const [initial, expected] of [
		[[], 1],
		[[1.5], 1.5]
	]) {
		const result = await composePlan({ request, result: plan(initial) }, noProviders);
		const [entity] = creations(result, 'entities').filter(({ label }) => label === part.label);
		const initialScale = result.changes.find(
			({ at }) => at?.handle === entity.handle && at.fields[0] === 'scale'
		);
		const position = result.changes.find(
			({ at }) => at?.handle === entity.handle && at.fields[0] === 'position'
		);
		assert.equal(initialScale.value.value, expected);
		assert.deepEqual(position.value.value, part.position);
	}
});

test('expanded draft reports a mistaken inferred count for review', async () => {
	const { request } = await planPreflight({ ...input, subjects: -1 }, noProviders);
	const result = await composePlan(
		{
			request,
			result: { ...draft(core), counts: [{ of: 'subjects', count: 2 }] }
		},
		noProviders
	);
	assert.equal(creations(result, 'surfaces').length, 4);
	assert.deepEqual(
		result.review.diagnostics.find(({ code }) => code === 'interpreted-subjects'),
		{
			code: 'interpreted-subjects',
			severity: 'warning',
			expected: 'Review the inferred count',
			actual: 'The planner inferred 2 subjects. Expansion produced 1 subject.'
		}
	);
});

test('a count quoted from the brief checks the expanded package before review', async () => {
	const excerpt = 'exactly five visible parts';
	const brief = 'Build a display with ' + excerpt + '.';
	const capture = { ...input, brief, subjects: -1, parts: -1, instances: -1 };
	const { request } = await planPreflight(capture, noProviders);
	const claim = { of: 'parts', count: 5, excerpt };
	const blocked = await composePlan(
		{ request, result: { ...draft(core), counts: [{ of: 'parts', count: 4 }, claim, claim] } },
		noProviders
	);
	assert.deepEqual(blocked.changes, []);
	assert.match(
		blocked.review.diagnostics[0].actual,
		/exactly five visible parts.*expanded plan produced 4/
	);

	const uncertain = await composePlan(
		{
			request,
			result: { ...draft(core), counts: [{ ...claim, excerpt: 'five surfaced objects' }] }
		},
		noProviders
	);
	assert.equal(creations(uncertain, 'surfaces').length, 4);
	assert.equal(uncertain.review.diagnostics[0].severity, 'warning');
	assert.deepEqual(uncertain.inspection.context.counts, []);

	const { request: quoted } = await planPreflight(
		{ ...capture, brief: 'Build exactly four visible parts.' },
		noProviders
	);
	const confirmed = await composePlan(
		{
			request: quoted,
			result: {
				...draft(core),
				counts: [{ of: 'parts', count: 4, excerpt: 'exactly four visible parts' }]
			}
		},
		noProviders
	);
	assert.equal(confirmed.review.diagnostics[0].code, 'brief-count-parts');
	assert.deepEqual(confirmed.inspection.context.counts, [{ of: 'parts', count: 4 }]);

	const { request: pinned } = await planPreflight({ ...capture, parts: 4 }, noProviders);
	const explicit = await composePlan(
		{ request: pinned, result: { ...draft(core), counts: [claim] } },
		noProviders
	);
	assert.equal(creations(explicit, 'surfaces').length, 4);
	assert.deepEqual(explicit.inspection.context.counts, [{ of: 'parts', count: 4 }]);
});

test('a full camera proposal repeating a lens edit yields one changed setting', async () => {
	const pose = { eye: [3, 2, -8], target: zero, fov: 42 };
	const { request } = await planPreflight(
		{
			...input,
			brief: 'Change the lens and keep all four visible parts.',
			scope: 'revise-shot',
			subjects: -1,
			parts: -1,
			instances: -1,
			snapshot: {
				...snapshot,
				fields: [
					...snapshot.fields,
					field('settings', ['camera', 'eye'], 'vec3', pose.eye),
					field('settings', ['camera', 'target'], 'vec3', pose.target),
					field('settings', ['camera', 'fov'], 'float', pose.fov)
				]
			}
		},
		noProviders
	);
	const lens = {
		kind: 'revision',
		key: 'lens',
		target: 'scene',
		edit: { action: 'set', field: 'camera-fov', value: { type: 'number', value: 27 } }
	};
	const camera = { ...pose, kind: 'camera', fov: 27 };
	const result = await composePlan(
		{
			request,
			result: {
				...draft(lens, camera),
				counts: [{ of: 'parts', count: 4, excerpt: 'all four visible parts' }]
			}
		},
		noProviders
	);
	assert.deepEqual(result.changes, [
		{
			kind: 'set',
			at: { handle: 'settings', fields: ['camera', 'fov'] },
			value: { kind: 'float', value: 27 }
		}
	]);
	const lensOnly = normalizeModelPlan({
		interpretation: 'Keep the camera frame and change the lens.',
		limitations: [],
		blockingConflict: [],
		outline: [],
		counts: [],
		backgroundGradient: [],
		authoring: { kind: 'settings-only' },
		cameraView: [{ eye: [], aim: [], fov: [27], timelineCuts: [], follow: [] }]
	});
	const sparse = await composePlan({ request, result: lensOnly }, noProviders);
	assert.deepEqual(sparse.changes, result.changes);
	assert.deepEqual(preparePlan(request).finishConstraints[0], {
		kind: 'choices',
		path: ['authoring'],
		allow: ['settings-only']
	});
	const conflict = await composePlan(
		{ request, result: draft(lens, { ...camera, fov: 30 }) },
		noProviders
	);
	assert.deepEqual(conflict.changes, []);
	assert.match(conflict.review.diagnostics[0].actual, /assigns the same authored field twice/);
});

test('a model track endpoint becomes one exact local revision', () => {
	const value = { type: 'vector', value: [0, 0, 32] };
	const plan = normalizeModelPlan({
		interpretation: 'Only the final track value changes.',
		limitations: [],
		blockingConflict: [],
		counts: [],
		outline: [],
		backgroundGradient: [],
		cameraView: [],
		authoring: {
			kind: 'scene',
			operations: [{ action: 'track-endpoint', key: 'endpoint', target: 'r13', end: 'to', value }]
		}
	});
	assert.deepEqual(plan.operations, [
		{
			kind: 'revision',
			key: 'endpoint',
			target: 'r13',
			edit: { action: 'track-endpoint', end: 'to', value }
		}
	]);
});

test('a settings-only gradient stop edit preserves the mode, enablement and other stop', async () => {
	const top = [0.11, 0.56, 0.64, 1];
	let checkpoints = 0;
	const { request } = await planPreflight(
		{
			...input,
			brief: 'Change only the top gradient color.',
			scope: 'edit',
			subjects: -1,
			parts: -1,
			instances: -1,
			snapshot: {
				...snapshot,
				fields: [
					...snapshot.fields,
					field('settings', ['world', 'background', 'enabled'], 'bool', false),
					field('settings', ['world', 'background', 'kind'], 'enum', 'gradient'),
					field('settings', ['world', 'background', 'top'], 'color', [0.16, 0.23, 0.33, 1]),
					field('settings', ['world', 'background', 'bottom'], 'color', [0.04, 0.06, 0.09, 1])
				]
			}
		},
		noProviders,
		async () => {
			checkpoints++;
			return null;
		}
	);
	assert(checkpoints >= 3);
	const draft = normalizeModelPlan({
		interpretation: 'Change the top color.',
		limitations: [],
		blockingConflict: [],
		counts: [],
		outline: [],
		backgroundGradient: [{ top: [top], bottom: [] }],
		cameraView: [],
		authoring: { kind: 'settings-only' }
	});
	const result = await composePlan({ request, result: draft }, noProviders);
	assert.deepEqual(result.changes, [
		{
			kind: 'set',
			at: { handle: 'settings', fields: ['world', 'background', 'top'] },
			value: { kind: 'color', value: top }
		}
	]);
	const repair = await planPreflight(
		{
			...input,
			scope: 'edit',
			repair: {
				diagnostics: [
					{
						code: 'gradient-stop',
						severity: 'warning',
						constraint: false,
						subjects: [],
						expected: 'Adjust the selected color.',
						actual: 'The top color needs a correction.'
					}
				],
				omittedDiagnostics: 0,
				inspectionContext: result.inspection.repairContext
			}
		},
		noProviders
	);
	const widened = await composePlan(
		{
			request: repair.request,
			result: { ...draft, operations: [{ kind: 'background', top, bottom: top }] }
		},
		noProviders
	);
	assert.deepEqual(widened.changes, []);
	assert.match(widened.review.diagnostics[0].actual, /retain the approved set of gradient colors/);
});

test('model camera positions preserve the supplied units through fixed shots and cuts', () => {
	const draft = normalizeModelPlan({
		interpretation: 'Place the output camera and add a fixed cut.',
		limitations: [],
		blockingConflict: [],
		counts: [],
		outline: [],
		backgroundGradient: [],
		authoring: { kind: 'settings-only' },
		cameraView: [
			{
				eye: [{ coordinates: [30, 45, -140], unit: 'mm' }],
				aim: [{ coordinates: [0, 5, 0], unit: 'cm' }],
				fov: [40],
				follow: [],
				timelineCuts: [
					{
						atS: 1,
						eye: { coordinates: [0, 200, -500], unit: 'cm' },
						aim: { coordinates: [0, 1, 0], unit: 'm' },
						fov: 35
					}
				]
			}
		]
	});
	assert.deepEqual(draft.operations, [
		{
			kind: 'camera',
			eye: [0.03, 0.045, -0.14],
			target: [0, 0.05, 0],
			fov: 40,
			cuts: [{ atS: 1, eye: [0, 2, -5], target: [0, 1, 0], fov: 35 }]
		}
	]);
});

test('model assembly frames preserve dimensions, motions and local attachments across units', () => {
	const root = {
		id: 'mast',
		partLabel: 'Mast',
		parent: [],
		position: distance([1000, 200, -300], 'cm'),
		rotation: zero,
		shape: 'box',
		size: distance([500, 300, 240], 'mm'),
		color: [0.2, 0.6, 0.8, 1],
		pivot: [],
		wallThickness: [],
		motion: [
			{
				channel: 'position',
				startS: 0,
				endS: 1,
				from: distance([10, 2, -3]),
				to: distance([1000, 200, -600], 'cm')
			}
		],
		controls: []
	};
	const nested = {
		...root,
		id: 'joint-cover',
		partLabel: 'Joint cover',
		parent: ['rig/mast'],
		position: distance([0, 250, 0], 'mm'),
		pivot: [distance([0, 1, 0], 'cm')],
		motion: []
	};
	const plan = normalizeModelPlan({
		interpretation: 'Place the mast in the world and attach a cover.',
		limitations: [],
		blockingConflict: [],
		counts: [],
		outline: [],
		backgroundGradient: [],
		cameraView: [],
		authoring: {
			kind: 'scene',
			operations: [
				{
					action: 'assembly',
					key: 'rig',
					assemblyLabel: 'Rig',
					assemblyPlacement: {
						frame: 'world-with-origin',
						position: distance([10, 2, -1]),
						rotation: [0, 90, 0]
					},
					copies: [{ count: 2, step: distance([400, 0, 0], 'cm') }],
					parts: [root, nested]
				}
			]
		}
	});
	const [assembly] = plan.operations;
	assert.deepEqual(assembly.position, [10, 2, -1]);
	assert.deepEqual(assembly.rotation, [0, 90, 0]);
	for (const [actual, expected] of [
		[assembly.parts[0].position, [2, 0, 0]],
		[assembly.parts[0].motion.from, [2, 0, 0]],
		[assembly.parts[0].motion.to, [5, 0, 0]]
	]) {
		assert(actual.every((lane, index) => Math.abs(lane - expected[index]) < 1e-12));
	}
	assert.deepEqual(assembly.parts[0].size, [0.5, 0.3, 0.24]);
	assert.deepEqual(assembly.parts[1].position, [0, 0.25, 0]);
	assert.deepEqual(assembly.parts[1].pivot, [0, 0.01, 0]);
	assert.equal(assembly.parts[1].parent, 'mast');
	assert.deepEqual(assembly.repeat, { count: 2, step: [4, 0, 0] });
});

test('a follow camera resolves a moving part to typed attachments and rejects ambiguity', async () => {
	const { request } = await planPreflight(
		{ ...input, subjects: -1, parts: -1, instances: -1, still: false },
		noProviders
	);
	const view = {
		kind: 'camera',
		eye: [3, 2, -8],
		target: zero,
		fov: 42,
		follow: { source: 'part', target: part.label.toUpperCase() }
	};
	const assembly = { ...core, label: part.label.toLowerCase(), repeat: undefined };
	const attached = await composePlan({ request, result: draft(assembly, view) }, noProviders);
	const rig = creations(attached, 'entities').find(({ label }) => label === part.label);
	assert.ok(rig);
	assert.deepEqual(
		attached.changes
			.filter(({ at }) => at?.fields[0] === 'camera')
			.filter(({ kind }) => kind === 'reference'),
		['eye_parent', 'target_parent'].map((field) => ({
			kind: 'reference',
			at: { handle: 'settings', fields: ['camera', field] },
			target: { handle: rig.handle, fields: [] }
		}))
	);
	const rejected = await composePlan({ request, result: draft(core, view) }, noProviders);
	assert.deepEqual(rejected.changes, []);
	assert.match(rejected.review.diagnostics[0].actual, /one unambiguous entity/);
	const byAlias = await composePlan(
		{
			request,
			result: draft(assembly, { ...view, follow: { source: 'alias', target: 'selenocarp/mantle' } })
		},
		noProviders
	);
	assert.deepEqual(byAlias.changes, attached.changes);
});

test('assembly labels do not take names requested for visible parts', async () => {
	const { request } = await planPreflight({ ...input, parts: 2, instances: -1 }, noProviders);
	const result = await composePlan(
		{
			request,
			result: draft({
				...core,
				label: 'Mantle',
				repeat: undefined,
				parts: [
					{ ...part, label: 'Mantle' },
					{ ...part, id: 'brace', label: 'Mantle assembly' }
				]
			})
		},
		noProviders
	);
	assert.deepEqual(
		creations(result, 'entities')
			.map(({ label }) => label)
			.toSorted(),
		['Mantle', 'Mantle assembly', 'Mantle assembly 2']
	);
});

test('repair isolates a framing failure to the original camera and retains the scene and checks', async () => {
	const { request: source } = await planPreflight(input, noProviders);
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
	const { request } = await planPreflight(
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
	assert.deepEqual(prepared.finishConstraints, [
		{ kind: 'choices', path: ['authoring'], allow: ['settings-only'] },
		{ kind: 'max-items', path: ['backgroundGradient'], max: 0 }
	]);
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
	const initial = await planPreflight(large, noProviders);
	assert.equal(initial.request.stage, 'outline');
	const prepared = preparePlan(initial.request);
	assert.equal(prepared.finishMethod, 'finish-outline');
	assert.deepEqual(prepared.finishConstraints, [
		{
			kind: 'choices',
			path: ['decision', 'outline', 'items', '[]'],
			allow: ['assembly', 'background', 'camera']
		}
	]);
	const premature = await composePlan(
		{ request: initial.request, result: draft(core) },
		noProviders
	);
	assert.deepEqual(premature.changes, []);
	assert.match(premature.review.diagnostics[0].actual, /Review a structural outline/);
	const reason = 'The moving leaf cannot stay still. Which requirement should I keep?';
	const conflict = await composePlan(
		{
			request: initial.request,
			result: normalizeModelOutline({ decision: { kind: 'conflict', reason } })
		},
		noProviders
	);
	assert.deepEqual(conflict.changes, []);
	assert.equal(conflict.review.diagnostics[0].actual, reason);
	const boundedSummary = 'a'.repeat(510) + 'é';
	const settingsOutline = normalizeModelOutline({
		decision: {
			kind: 'outline',
			summary: boundedSummary + '👍',
			items: [
				{ action: 'camera', label: 'Shot', description: 'Set the output camera.' },
				{ action: 'background', label: 'Sky', description: 'Set the gradient.' }
			]
		}
	});
	assert.equal(settingsOutline.outline.summary, boundedSummary);
	assert.deepEqual(
		settingsOutline.outline.items.map(({ key }) => key),
		['camera', 'background']
	);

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
	const proposed = await planPreflight(captured, noProviders);
	const normalized = normalizeModelOutline({
		decision: {
			kind: 'outline',
			summary: outline.summary,
			items: outline.items.map(({ kind: action, ...item }) => ({ ...item, action }))
		}
	});
	const reviewed = await composePlan(
		{ request: proposed.request, result: normalized },
		noProviders
	);
	assert.deepEqual(reviewed, { changes: [], outline });
	const expanded = await planPreflight({ ...captured, outline: reviewed.outline }, noProviders);
	assert.equal(expanded.request.stage, 'expand');
	assert.deepEqual(expanded.request.source, proposed.request.source);
	assert.deepEqual(expanded.routes, proposed.routes);
	const missing = await composePlan({ request: expanded.request, result: draft() }, noProviders);
	assert.deepEqual(missing.changes, []);
	assert.match(
		missing.review.diagnostics[0].actual,
		/Missing the approved assembly item “selenocarp”/
	);
	const extra = await composePlan(
		{ request: expanded.request, result: draft(core, { ...core, key: 'other' }) },
		noProviders
	);
	assert.deepEqual(extra.changes, []);
	assert.match(extra.review.diagnostics[0].actual, /Expand each approved outline item once/);
	const built = await composePlan({ request: expanded.request, result: draft(core) }, noProviders);
	assert.equal(creations(built, 'surfaces').length, 4);
});

test('a rejected draft can be replanned without preserving invalid operations or an unsolicited outline', async () => {
	const { request } = await planPreflight(input, noProviders);
	const outline = {
		summary: 'A layered selenocarp',
		items: [
			{ key: core.key, kind: 'assembly', label: core.label, description: 'Two layered parts' }
		]
	};
	const blocked = await composePlan({ request, result: { ...draft(core), outline } }, noProviders);
	assert.deepEqual(blocked.changes, []);
	assert.equal(blocked.inspection, undefined);
	assert.match(blocked.review.diagnostics[0].actual, /outline must precede/);
	const { request: repair } = await planPreflight(
		{
			...input,
			repair: {
				diagnostics: [
					{
						...blocked.review.diagnostics[0],
						constraint: false,
						subjects: []
					}
				],
				omittedDiagnostics: 0
			}
		},
		noProviders
	);
	const prepared = preparePlan(repair);
	assert.equal(prepared.finishMethod, undefined);
	assert.match(prepared.instructions, /set outline to \[\]/i);
	assert.match(prepared.instructions, /allowed changes are assembly, background, camera/);
	assert.match(JSON.parse(prepared.input).repair.issues[0].actual, /outline must precede/);
	assert(
		creations(await composePlan({ request: repair, result: draft(core) }, noProviders), 'surfaces')
			.length
	);
});

test('a still brief reports attempted motion before a malformed attachment', async () => {
	const { request } = await planPreflight(input, noProviders);
	const result = await composePlan(
		{
			request,
			result: draft({
				...core,
				parts: [
					{
						...part,
						parent: core.key,
						motion: { property: 'rotation', startS: 0, endS: 2, from: zero, to: [0, 90, 0] }
					}
				]
			})
		},
		noProviders
	);
	assert.deepEqual(result.changes, []);
	assert.match(
		result.review.diagnostics[0].actual,
		/requires a still scene.*draft adds local motion/
	);
});

test('a declared conflict blocks even when the response suggests a partial scene', async () => {
	const { request } = await planPreflight(input, noProviders);
	const blockingConflict =
		'The same panel cannot stay still and rotate. Which requirement should I keep?';
	const result = await composePlan(
		{ request, result: { ...draft(core), blockingConflict } },
		noProviders
	);
	assert.deepEqual(result.changes, []);
	assert.equal(result.review.diagnostics[0].actual, blockingConflict);
});

test('an infeasible brief with no edits retains the model explanation in the blocked review', async () => {
	const { request } = await planPreflight(input, noProviders);
	const result = await composePlan(
		{
			request,
			result: {
				operations: [],
				interpretation: 'The stillness requirement conflicts with the requested rotation.',
				limitations: ['Choose movement or stillness.']
			}
		},
		noProviders
	);
	assert.deepEqual(result.changes, []);
	assert.equal(result.review.diagnostics[0].severity, 'error');
	assert(
		result.review.diagnostics.some(({ actual }) =>
			actual.includes('conflicts with the requested rotation')
		)
	);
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
	const { request, routes } = await planPreflight(
		{
			...input,
			brief: 'Build a hinged panel with a pivot.',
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

	const unrelated = await planPreflight(input, features);
	assert.deepEqual(unrelated.routes, []);
	assert.deepEqual(JSON.parse(preparePlan(unrelated.request).input).recipes, []);
	const savedRecipe = entries[8];
	const selection = recipeSelection(savedRecipe);
	assert(routes.every(({ implementation }) => implementation !== savedRecipe.implementation));
	const required = await planPreflight(
		{
			...input,
			parts: -1,
			instances: -1,
			snapshot: {
				...snapshot,
				fields: [...snapshot.fields, field('settings', ['generation', 'recipe'], 'str', selection)]
			}
		},
		features
	);
	assert.equal(required.routes[0].implementation, savedRecipe.implementation);
	const requiredPrompt = preparePlan(required.request).input;
	assert.equal(JSON.parse(requiredPrompt).requiredRecipe, 'r1');
	assert(!requiredPrompt.includes(selection));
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

test('planner text limits use UTF-8 bytes and keep complete characters', async () => {
	const brief = '灯'.repeat(1000);
	const { request } = await planPreflight({ ...input, brief, editable: '🛰'.repeat(129) }, noProviders);
	const { intent } = JSON.parse(preparePlan(request).input);
	assert.equal(intent.brief, brief);
	assert.equal(intent.editable, '🛰'.repeat(128));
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
	const { request } = await planPreflight(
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
