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

export function generationService(
	s,
	{ record, variants, snapshot, args, catalog, proposal, preflightResult, menuResult }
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
	const capturedVector = s.list(s.number(), 3, 3);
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
	const draftShape = (model) => {
		const shape = model ? requiredRecord : record;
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
						['camera', { eye: position, target: position, fov: s.number(1, 179) }]
					]),
					32
				)
			},
			{
				inferredCounts: s.list(record({ of: s.enum(countKinds), count }), 3),
				outline: outlineShape(shape)
			}
		);
	};
	const draft = draftShape(false);
	const modelDraft = draftShape(true);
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
	const row = record(
		{
			key: s.string(129),
			handle: s.string(64),
			label: s.string(1024),
			kind: local,
			enabled: s.boolean()
		},
		{
			parent: s.string(64),
			position: capturedVector,
			rotation: capturedVector,
			pivot: capturedVector,
			scale: s.number(),
			child: s.string(64),
			axis: capturedVector,
			minDeg: s.number(),
			maxDeg: s.number(),
			target: record({ role: local }, { entity: s.string(64), camera: s.string(64) }),
			property: s.string(64),
			interval: record({ startS: seconds, endS: seconds }),
			blend: s.enum(['add', 'override'])
		}
	);
	const scene = record({
		settings: s.string(64),
		atS: seconds,
		fps: s.number(1, 240),
		durationS: seconds,
		seed: s.integer(0, 0xffffffff),
		metresPerUnit: s.number(),
		occupied: s.list(s.string(64), 4096),
		rows: s.list(row, 4096),
		origins: s.list(record({ invocation: s.string(64) }), 256),
		selected: s.list(s.string(64), 64)
	});
	const request = record(
		{
			scene,
			intent,
			stage: s.enum(['draft', 'outline', 'expand']),
			choices: s.list(record({ alias: local, recipe: catalog }), 8),
			replacement: s.list(s.string(64), 4096),
			prompt
		},
		{ requiredRecipe: local, outline }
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
		{ outline }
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
	const generationProposal = s.record([...proposal.fields, s.field('outline', outline, false)]);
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
			method('prepare', request, record({ input: prompt, instructions: s.string(8192) })),
			method('finish', modelDraft, draft),
			method('compose-generation', record({ request, result: draft }), generationProposal)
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
