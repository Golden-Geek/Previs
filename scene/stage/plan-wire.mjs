import { coreShapes, lengthUnits, operationsByScope } from '../planned-scene.ts';
import {
	countKinds,
	maxRequestedCount,
	planPermission,
	planScopes,
	planService,
	planningModes
} from '../planning.ts';
import { modelFields, shotFramings } from '../revision.ts';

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
	const unit = s.enum(lengthUnits);
	const distanceVector = record({ coordinates: s.list(s.number(-1e9, 1e9), 3, 3), unit });
	const dimensions = record({ coordinates: s.list(s.number(0.001, 1e9), 3, 3), unit });
	const thickness = record({ value: s.number(0.000001, 1e9), unit });
	const count = s.integer(0, maxRequestedCount);
	const requestedCount = s.integer(-1, maxRequestedCount);
	const seconds = s.number(0, 3600);
	const distance = s.number(0, 1e6);
	const fov = s.number(1, 175);
	const optionalLists = (fields) =>
		Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, s.list(value, 1)]));
	const requiredRecord = (required, optional = {}) =>
		record({ ...required, ...optionalLists(optional) });
	const outlineShape = (shape, model = false) =>
		shape({
			summary: text,
			items: s.list(
				shape(
					{
						key: s.string(64),
						kind: model
							? s.enum([...new Set(Object.values(operationsByScope).flat())])
							: s.string(64),
						label: s.string(128),
						description: text
					},
					{ option: s.string(64) }
				),
				32,
				1
			)
		});
	const outline = outlineShape(record);
	const outlineText = { label: s.string(128), description: text };
	const outlineItem = { key: local, ...outlineText };
	const outlineRoute = { ...outlineItem, option: local };
	const modelOutline = record({
		decision: variants('kind', [
			[
				'outline',
				{
					summary: s.string(4096),
					items: s.list(
						variants('action', [
							['assembly', outlineItem],
							['use-recipe', outlineRoute],
							['background', outlineText],
							['camera', outlineText],
							['pose', outlineItem],
							['revision', outlineItem],
							['rebuild', outlineRoute]
						]),
						32,
						1
					)
				}
			],
			['conflict', { reason: text }]
		])
	});
	const finishedOutline = record(
		{ interpretation: text, limitations: s.list(text, 8), operations: s.list(s.boolean(), 0) },
		{ outline, blockingConflict: text }
	);
	const frame = { position, rotation };
	const pose = s.enum(['position', 'rotation']);
	const subject = s.string(96);
	const cameraFollow = record({ source: s.enum(['alias', 'part']), target: subject });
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
	const control = (model) =>
		variants('property', [
			['scale', { label, min: scale, max: scale, ...(model ? { initial: s.list(scale, 1) } : {}) }],
			['position', { label, min: position, max: position }],
			['pivot', { label, min: position, max: position }],
			['rotation', { label, min: rotation, max: rotation }]
		]);
	const part = (shape, model) =>
		shape(
			{
				id: local,
				...(model ? { partLabel: label } : { label }),
				position: model ? distanceVector : position,
				rotation,
				shape: s.enum(coreShapes),
				size: model ? dimensions : size,
				color
			},
			{
				parent: local,
				pivot: model ? distanceVector : position,
				...(model ? {} : { scale }),
				wallThickness: model ? thickness : s.number(0.000001, 1e6),
				controls: s.list(control(model), 4),
				motion: model
					? variants('channel', [
							['position', { ...interval, from: distanceVector, to: distanceVector }],
							['rotation', { ...interval, from: position, to: position }]
						])
					: record({ property: pose, ...interval, from: position, to: position })
			}
		);
	const endpoint = [
		['vector', { value: position }],
		['number', { value: s.number(-1e6, 1e6) }]
	];
	const setValues = [
		...endpoint,
		['color', { value: color }],
		['enabled', { value: s.boolean() }],
		['framing', { value: s.enum(shotFramings) }]
	];
	const trackEndpoint = { end: s.enum(['from', 'to']), value: variants('type', endpoint) };
	const otherEdits = [
		['attach', { parent: local }],
		['detach', {}],
		['remove', {}],
		['add-track', { label, property: pose, ...interval, from: position, to: position }]
	];
	const setEdits = setValues.map(([kind, { value }]) => [
		`set-${kind}`,
		{ field: s.enum(modelFields(kind, false)), value }
	]);
	const revision = (model) => ({
		key: local,
		target: local,
		edit: variants('action', [
			...(model
				? setEdits
				: [
						['set', { field: local, value: variants('type', setValues) }],
						['track-endpoint', trackEndpoint]
					]),
			...otherEdits
		])
	});
	const draftShape = (model) => {
		const shape = model ? requiredRecord : record;
		const counts = s.list(shape({ of: s.enum(countKinds), count }, { excerpt: s.string(256) }), 3);
		const lens = model
			? { eye: distanceVector, aim: distanceVector, fov }
			: { eye: position, target: position, fov };
		const cut = record({ atS: seconds, ...lens });
		const gradient = { top: color, bottom: color };
		const assembly = [
			'assembly',
			{
				key: local,
				...(model ? { assemblyLabel: label } : { label }),
				...(model
					? {
							assemblyPlacement: variants('frame', [
								['world', {}],
								['assembly-local', { position: distanceVector, rotation }],
								['world-with-origin', { position: distanceVector, rotation }]
							])
						}
					: frame),
				parts: s.list(part(shape, model), 32, 1)
			},
			{
				[model ? 'copies' : 'repeat']: record({
					count: s.integer(1, 64),
					step: model ? distanceVector : position
				})
			}
		];
		const operations = [
			model ? ['assembly', { ...assembly[1], ...optionalLists(assembly[2]) }] : assembly,
			['use-recipe', { key: local, alias: local, ...frame, args }],
			['pose', { target: local, property: pose, value: position }],
			...(model
				? []
				: [
						['background', {}, gradient],
						['camera', {}, { ...lens, cuts: s.list(cut, 8, 1), follow: cameraFollow }]
					]),
			['revision', revision(model)],
			...(model ? [['track-endpoint', { key: local, target: local, ...trackEndpoint }]] : []),
			['rebuild', { key: local, target: local }]
		];
		return shape(
			{
				interpretation: text,
				limitations: s.list(text, 8),
				...(model
					? {
							authoring: variants('kind', [
								['scene', { operations: s.list(variants('action', operations), 32, 1) }],
								['settings-only', {}]
							]),
							counts,
							backgroundGradient: s.list(requiredRecord({}, gradient), 1),
							cameraView: s.list(
								requiredRecord({ timelineCuts: s.list(cut, 8) }, { ...lens, follow: cameraFollow }),
								1
							)
						}
					: { operations: s.list(variants('kind', operations), 32) })
			},
			{
				...(model ? {} : { checks: s.list(capturedCheck, 24), counts }),
				outline: outlineShape(shape, model)
			}
		);
	};
	const draft = draftShape(false);
	const finishedDraft = s.record([...draft.fields, s.field('blockingConflict', text, false)]);
	const modelDraft = s.record([
		...draftShape(true).fields,
		s.field('blockingConflict', s.list(text, 1)),
		s.field('reviewChecks', s.list(checks, 24))
	]);
	const repairKeys = ['interpretation', 'limitations', 'operations'];
	const modelRepair = s.record(
		modelDraft.fields.filter(({ name }) =>
			['interpretation', 'limitations', 'authoring', 'backgroundGradient', 'cameraView'].includes(
				name
			)
		)
	);
	const repairDraft = s.record(draft.fields.filter(({ name }) => name !== 'outline'));
	const finishedRepair = s.record(draft.fields.filter(({ name }) => repairKeys.includes(name)));
	const id = s.string(64);
	const context = record({
		checks: s.list(record({ check: capturedCheck, subjects: s.list(id, 64) }), 32),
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
	const intent = record({
		brief: s.string(4000),
		scope: s.enum(planScopes.filter((scope) => scope !== 'auto')),
		counts: s.list(record({ of: s.enum(countKinds), count, source: s.enum(['user']) }), 3),
		still: s.boolean()
	});
	const request = record(
		{
			source: retainedSnapshot,
			intent,
			stage: s.enum(['draft', 'outline', 'expand']),
			choices: s.list(record({ alias: local, recipe: recipeRoute }, { origin: id }), 8),
			cueTimes: s.list(seconds, 1024),
			hasCameraClips: s.boolean(),
			prompt
		},
		{
			requiredRecipe: local,
			outline,
			repair: record({ draft: repairDraft, keys: s.list(id, 32, 1) }),
			revisionTargets: s.list(local, 32),
			trackTargets: s.list(local, 32)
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
	const observationInput = record({ context, observations: staged });
	const path = s.list(s.string(64), 12, 1);
	const finishConstraints = s.list(
		variants('kind', [
			['choices', { path, allow: s.list(s.string(64), 64, 1) }],
			['max-items', { path, max: s.integer(0, 256) }]
		]),
		16
	);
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
	return [
		service(planService, [
			method('preflight', capture, preflightResult(request)),
			method(
				'prepare',
				request,
				record(
					{ input: prompt, instructions: s.string(8192) },
					{ finishMethod: s.enum(['finish-repair', 'finish-outline']), finishConstraints }
				)
			),
			method('finish', modelDraft, finishedDraft),
			method('finish-outline', modelOutline, finishedOutline),
			method('finish-repair', modelRepair, finishedRepair),
			method('compose-generation', record({ request, result: finishedDraft }), generationProposal),
			method(
				'inspect-generation',
				observationInput,
				record({ diagnostics: s.list(reports(['info', 'warning', 'error'], true), 256) })
			),
			method('refine-generation', observationInput, record({ timesNs: s.list(s.string(20), 256) }))
		])
	];
}
