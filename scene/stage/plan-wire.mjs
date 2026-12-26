import { coreShapes } from '../planned-scene.ts';
import {
	countKinds,
	maxRequestedCount,
	planPermission,
	planRecipePicker,
	planScopes,
	planService,
	planningModes
} from '../planning.ts';
import { revisionFields, shotFramings } from '../revision.ts';

export function generationService(
	s,
	{
		record,
		variants,
		snapshot,
		retainedSnapshot,
		recipeRoute,
		args,
		proposal,
		preflightResult,
		menuResult,
		staged,
		reports
	}
) {
	const local = s.string(32);
	const label = s.string(96);
	const text = s.string(512);
	const prompt = s.string(64 * 1024);
	const position = s.list(s.number(-1e6, 1e6), 3, 3);
	const rotation = s.list(s.number(-360, 360), 3, 3);
	const color = s.list(s.number(0, 1), 4, 4);
	const size = s.list(s.number(0.001, 1e6), 3, 3);
	const count = s.integer(0, maxRequestedCount);
	const requestedCount = s.integer(-1, maxRequestedCount);
	const seconds = s.number(0, 3600);
	const distance = s.number(0, 1e6);
	const fov = s.number(1, 175);
	const optionalLists = (fields) =>
		Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, s.list(value, 1)]));
	const requiredRecord = (required, optional = {}) =>
		record({ ...required, ...optionalLists(optional) });
	const outlineShape = (shape) =>
		shape({
			summary: text,
			items: s.list(
				shape(
					{ key: s.string(64), kind: s.string(64), label: s.string(128), description: text },
					{ option: s.string(64) }
				),
				32,
				1
			)
		});
	const outline = outlineShape(record);
	const frame = { position, rotation };
	const pose = s.enum(['position', 'rotation']);
	const subject = s.string(96);
	const interval = { startS: seconds, endS: seconds };
	const spatial = { subject, ...interval };
	const checkKinds = [
		['framing', { subjects: s.list(subject, 16, 1), ...interval, margin: s.number(0, 0.45) }],
		['pin', { ...spatial, position, toleranceMetres: distance }],
		['hold', { ...spatial, toleranceMetres: distance, toleranceDegrees: s.number(0, 180) }],
		[
			'attachment',
			{ ...spatial, relativeTo: subject, offset: position, toleranceMetres: distance }
		],
		[
			'movement',
			{ ...spatial, space: s.enum(['world', 'screen']), direction: position, minimum: distance }
		],
		[
			'hinge',
			{
				...spatial,
				axis: s.enum(['x', 'y', 'z']),
				minDegrees: s.number(-360, 360),
				maxDegrees: s.number(-360, 360)
			}
		],
		['timing', { subject, property: pose, intervals: s.list(record(interval), 8, 1) }],
		['cut', { atS: seconds, eye: position, target: position, fov }],
		['control', { subject, property: s.enum(['position', 'rotation', 'pivot', 'scale']), label }]
	];
	const checks = variants('kind', checkKinds);
	// Finish validates the complete per-kind check. Internal handoffs keep the
	// same values without repeating the common spatial and temporal fields.
	const capturedCheck = record(
		{ kind: s.enum(checkKinds.map(([kind]) => kind)) },
		Object.assign({}, ...checkKinds.map(([, fields]) => fields))
	);
	const scale = s.number(0.001, 100);
	const control = variants('property', [
		['scale', { label, min: scale, max: scale }],
		['position', { label, min: position, max: position }],
		['pivot', { label, min: position, max: position }],
		['rotation', { label, min: rotation, max: rotation }]
	]);
	const part = (shape) =>
		shape(
			{ id: local, label, ...frame, shape: s.enum(coreShapes), size, color },
			{
				parent: local,
				pivot: position,
				scale,
				controls: s.list(control, 4),
				motion: record({
					property: pose,
					startS: seconds,
					endS: seconds,
					from: position,
					to: position
				})
			}
		);
	const endpoint = [
		['vector', { value: position }],
		['number', { value: s.number(-1e6, 1e6) }]
	];
	const revision = (model) => ({
		key: local,
		target: local,
		edit: variants('action', [
			[
				'set',
				{
					field: model ? s.enum(revisionFields) : local,
					value: variants('type', [
						...endpoint,
						['color', { value: color }],
						['enabled', { value: s.boolean() }],
						['framing', { value: s.enum(shotFramings) }]
					])
				}
			],
			['attach', { parent: local }],
			['detach', {}],
			['remove', {}],
			['track-endpoint', { end: s.enum(['from', 'to']), value: variants('type', endpoint) }],
			['add-track', { label, property: pose, ...interval, from: position, to: position }]
		])
	});
	const draftShape = (model) => {
		const shape = model ? requiredRecord : record;
		const lens = { eye: position, target: position, fov };
		const cuts = { cuts: s.list(record({ atS: seconds, ...lens }), 8, 1) };
		const assembly = [
			'assembly',
			{ key: local, label, ...frame, parts: s.list(part(shape), 32, 1) },
			{ repeat: record({ count: s.integer(1, 64), step: position }) }
		];
		return shape(
			{
				interpretation: text,
				limitations: s.list(text, 8),
				operations: s.list(
					variants('kind', [
						model ? ['assembly', { ...assembly[1], ...optionalLists(assembly[2]) }] : assembly,
						['use-recipe', { key: local, alias: local, ...frame, args }],
						['pose', { target: local, property: pose, value: position }],
						['background', { top: color, bottom: color }],
						model ? ['camera', { ...lens, ...optionalLists(cuts) }] : ['camera', lens, cuts],
						['revision', revision(model)],
						['rebuild', { key: local, target: local }]
					]),
					32
				)
			},
			{
				...(model ? {} : { checks: s.list(capturedCheck, 24) }),
				inferredCounts: s.list(record({ of: s.enum(countKinds), count }), 3),
				outline: outlineShape(shape)
			}
		);
	};
	const draft = draftShape(false);
	const modelDraft = s.record([...draftShape(true).fields, s.field('checks', s.list(checks, 24))]);
	const repairKeys = ['interpretation', 'limitations', 'operations'];
	const modelRepair = s.record(modelDraft.fields.filter(({ name }) => repairKeys.includes(name)));
	const repairDraft = s.record(draft.fields.filter(({ name }) => name !== 'outline'));
	const finishedRepair = s.record(draft.fields.filter(({ name }) => repairKeys.includes(name)));
	const id = s.string(64);
	const context = record({
		checks: s.list(record({ check: capturedCheck, subjects: s.list(id, 64) }), 24),
		counts: s.list(record({ of: s.enum(countKinds), count }), 3),
		subjectGroups: s.list(s.list(id, 64), 32),
		instances: s.list(id, 4096),
		surfaces: s.list(id, 4096),
		limited: s.boolean()
	});
	const repairContext = record({
		draft: repairDraft,
		owners: s.list(record({ key: local, members: s.list(id, 4096) }), 32)
	});
	const repair = record(
		{
			changes: proposal.fields.find(({ name }) => name === 'changes').schema,
			diagnostics: s.list(
				s.record([
					s.field('code', id),
					s.field('severity', s.enum(['info', 'warning', 'error'])),
					s.field('constraint', s.boolean()),
					s.field('source', s.string(256)),
					s.field('subjects', s.list(id, 16)),
					s.field('time', record({ startNs: s.string(20), lengthNs: s.string(20) }), false),
					s.field('expected', s.string(2048)),
					s.field('actual', s.string(2048)),
					s.field('remedy', s.string(2048), false)
				]),
				64,
				1
			),
			omittedDiagnostics: s.integer(0, 0xffffffff)
		},
		{ inspectionContext: repairContext }
	);
	const source = s.enum(['user', 'default']);
	const intent = record({
		brief: s.string(4000),
		scope: s.enum(planScopes.filter((scope) => scope !== 'auto')),
		scopeSource: source,
		counts: s.list(record({ of: s.enum(countKinds), count, source: s.enum(['user']) }), 3),
		still: s.boolean(),
		editable: text,
		cameraGoal: text,
		exclusions: text,
		sources: record({ still: source, editable: source, cameraGoal: source, exclusions: source })
	});
	const request = record(
		{
			source: retainedSnapshot,
			intent,
			stage: s.enum(['draft', 'outline', 'expand']),
			choices: s.list(record({ alias: local, recipe: recipeRoute }, { origin: id }), 8),
			replacement: s.list(s.string(64), 4096),
			cueTimes: s.list(seconds, 1024),
			prompt
		},
		{
			requiredRecipe: local,
			outline,
			repair: record({ draft: repairDraft, keys: s.list(id, 32, 1) }),
			trackFormats: s.list(
				record({ alias: local, channel: s.enum(['vector', 'rotation', 'number']), unit: local }),
				32
			)
		}
	);
	const capture = record(
		{
			brief: s.string(4000),
			scope: s.enum(planScopes),
			subjects: requestedCount,
			parts: requestedCount,
			instances: requestedCount,
			still: s.boolean(),
			editable: text,
			cameraGoal: text,
			exclusions: text,
			capabilities: text,
			planning: s.enum(planningModes),
			duration: seconds,
			fps: s.number(1, 240),
			cues: s.list(record({ at: seconds }, { title: s.string(1024) }), 1024),
			frameSize: record({ width: s.number(), height: s.number() }),
			snapshot
		},
		{ outline, repair }
	);
	const method = (id, input, output, handler = 'scene-' + id) => ({
		id,
		handler,
		scope: planPermission,
		input: s.document(input),
		output: s.document(output),
		budget: { maxInputBytes: 240 * 1024, maxOutputBytes: 240 * 1024, timeoutMs: 2000 }
	});
	const service = (key, methods) => ({
		owner: 'studio.previs',
		key,
		minor: 0,
		effect: 'readOnly',
		cancellation: 'cancel',
		methods
	});
	const pickerRequest = record({ settings: s.string(64), recipe: s.string(256) });
	const observationInput = record({ context, observations: staged });
	const inspection = record(
		{ context },
		{
			sampling: record({ subjects: s.list(id, 64), timesNs: s.list(s.string(20), 256, 1) }),
			repairContext
		}
	);
	const generationProposal = s.record([
		...proposal.fields,
		s.field('outline', outline, false),
		s.field('inspection', inspection, false)
	]);
	const selection = record({
		entries: s.list(
			record({
				group: local,
				id: local,
				option: s.string(256),
				args,
				context: args
			}),
			1,
			1
		)
	});
	return [
		service(planService, [
			method('preflight', capture, preflightResult(request)),
			method(
				'prepare',
				request,
				record(
					{ input: prompt, instructions: s.string(8192) },
					{ finishMethod: s.enum(['finish-repair']) }
				)
			),
			method('finish', modelDraft, draft),
			method('finish-repair', modelRepair, finishedRepair),
			method('compose-generation', record({ request, result: draft }), generationProposal),
			method(
				'inspect-generation',
				observationInput,
				record({ diagnostics: s.list(reports(['info', 'warning', 'error'], true), 256) })
			),
			method('refine-generation', observationInput, record({ timesNs: s.list(s.string(20), 256) }))
		]),
		service(planRecipePicker, [
			method('recipe-menu', snapshot, menuResult),
			method(
				'preflight',
				record({ snapshot, input: selection }),
				preflightResult(pickerRequest),
				'scene-recipe-preflight'
			),
			method('choose-recipe', pickerRequest, proposal)
		])
	];
}
