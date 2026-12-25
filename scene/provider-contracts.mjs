import { originLimits } from './origins.ts';

export const providerOwner = 'studio.previs';
export const providerKeys = {
	recipe: 'studio.previs.recipe@1',
	motion: 'studio.previs.motion@1',
	check: 'studio.previs.check@1'
};

// Every call also has a byte budget. The expansion allowance in a request is
// intersected with these wire limits and the current scene's remaining space.
export const providerLimits = {
	rows: originLimits.outputs,
	tracks: 48,
	keys: 32,
	arguments: originLimits.arguments,
	choices: originLimits.choices,
	targets: 32,
	sockets: 32,
	samples: 48,
	diagnostics: 32,
	durationS: 3600,
	inputBytes: 64 * 1024,
	outputBytes: 128 * 1024,
	timeoutMs: 1000
};

export function providerContracts(s) {
	const limit = providerLimits;
	const fields = (required, optional = {}) => [
		...Object.entries(required).map(([name, value]) => s.field(name, value)),
		...Object.entries(optional).map(([name, value]) => s.field(name, value, false))
	];
	const record = (required, optional) => s.record(fields(required, optional));
	const variants = (tag, choices) =>
		s.taggedUnion(
			tag,
			choices.map(([name, required, optional]) => s.variant(name, fields(required, optional)))
		);
	const key = s.string(64);
	const label = s.string(128);
	const summary = s.string(320);
	const flag = s.boolean();
	const numeric = s.number(-1e6, 1e6);
	const distance = s.number(0, 1e6);
	const positive = s.number(1e-6, 1e6);
	const vector = s.list(numeric, 3, 3);
	const dimensions = s.list(positive, 3, 3);
	const fraction = s.number(0, 1);
	const rgba = s.list(fraction, 4, 4);
	const seed = s.integer(0, 0xffffffff);
	const time = s.number(0, limit.durationS);
	const interval = record({ startS: time, endS: time });
	const frame = { position: vector, rotation: vector };
	const bounds = record({ center: vector, size: s.list(distance, 3, 3) });
	const property = s.enum(['position', 'pivot', 'rotation', 'scale']);
	const units = s.enum(['m', 'deg', 's', 'scalar']);
	const vectorUnits = s.enum(['m', 'deg', 'direction']);
	const referenceTypes = s.enum(['entity', 'surface', 'socket', 'joint', 'camera']);
	const integer = s.integer(-2147483648, 2147483647);
	const enumChoices = s.list(key, limit.choices, 1);
	const range = (value) => ({ min: value, max: value });
	const scalarArg = (value) => ({ unit: units, value });
	const vectorArg = { unit: vectorUnits, value: vector };
	const argument = variants('kind', [
		['number', { key, ...scalarArg(numeric) }],
		['integer', { key, ...scalarArg(integer) }],
		['bool', { key, value: flag }],
		['enum', { key, value: key }],
		['color', { key, value: rgba }],
		['vector', { key, ...vectorArg }],
		['reference', { key, value: key }]
	]);
	const controlInput = variants('kind', [
		['number', { ...scalarArg(numeric), ...range(numeric) }],
		['integer', { ...scalarArg(integer), ...range(integer) }],
		['bool', { value: flag }],
		['enum', { choices: enumChoices, value: key }],
		['color', { value: rgba }],
		['vector', { ...vectorArg, ...range(vector) }],
		['reference', { value: key }]
	]);
	const spec = { key, label, required: flag };
	const inputSpec = variants('kind', [
		['number', { ...spec, unit: units, ...range(numeric) }, { default: numeric }],
		['integer', { ...spec, unit: units, ...range(integer) }, { default: integer }],
		['bool', spec, { default: flag }],
		['enum', { ...spec, choices: enumChoices }, { default: key }],
		['color', spec, { default: rgba }],
		['vector', { ...spec, unit: vectorUnits, ...range(vector) }, { default: vector }],
		['reference', { ...spec, target: referenceTypes }]
	]);
	const count = (max) => s.integer(0, max);
	const expansion = {
		transforms: count(limit.rows),
		drawables: count(limit.rows),
		components: count(limit.rows),
		tracks: count(limit.tracks),
		keys: count(limit.tracks * limit.keys)
	};
	const remaining = record({
		...expansion,
		depth: count(64),
		instances: count(limit.rows),
		samples: count(limit.samples)
	});
	const descriptor = s.document(
		record({
			label,
			summary,
			capabilities: s.list(key, 16, 1),
			search: s.list(s.string(64), 16),
			inputs: s.list(inputSpec, limit.arguments),
			outputs: s.list(key, 16),
			attachments: s.list(record({ key, label }), limit.sockets),
			requires: s.list(key, 16),
			estimate: record(expansion)
		})
	);
	const argumentsList = s.list(argument, limit.arguments);
	const socket = record({ key, ...frame });
	const sockets = s.list(socket, limit.sockets);
	const trackFields = {
		kind: s.enum(['track']),
		id: key,
		label,
		enabled: flag,
		target: record({ role: s.enum(['row']), entity: key }),
		space: s.enum(['local']),
		interval,
		blend: s.enum(['override', 'add']),
		loop: flag
	};
	const keys = (value) => s.list(record({ timeS: time, value }), limit.keys, 1);
	const track = variants('channel', [
		[
			'rotation',
			{
				...trackFields,
				property: s.enum(['rotation']),
				unit: s.enum(['deg']),
				interpolation: s.enum(['angular', 'rotation', 'step']),
				keys: keys(vector)
			}
		],
		[
			'vector',
			{
				...trackFields,
				property: s.enum(['position', 'pivot']),
				unit: s.enum(['m']),
				interpolation: s.enum(['linear', 'step']),
				keys: keys(vector)
			}
		],
		[
			'number',
			{
				...trackFields,
				property: s.enum(['scale']),
				unit: s.enum(['scalar']),
				interpolation: s.enum(['linear', 'step']),
				keys: keys(numeric)
			}
		]
	]);
	const shape = variants('kind', [
		...['box', 'sphere', 'cylinder', 'cone', 'capsule', 'plane'].map((name) => [name, {}]),
		['rounded', { radius: positive }],
		['ring', { thickness: positive }]
	]);
	const member = { id: key, label, enabled: flag };
	const rows = s.list(
		variants('kind', [
			['entity', { ...member, ...frame, pivot: vector, scale: positive }, { parent: key }],
			['geometry', { ...member, shape, bounds }],
			['material', { ...member, color: rgba, roughness: fraction, emission: distance }],
			[
				'surface',
				{
					...member,
					entity: key,
					geometry: key,
					material: key,
					dimensions,
					visible: flag,
					castsShadow: flag,
					receivesShadow: flag
				}
			],
			['socket', { ...member, owner: key, ...frame }],
			[
				'joint',
				{ ...member, owner: key, ...frame, axis: vector, minDeg: numeric, maxDeg: numeric },
				{ child: key }
			],
			[
				'group',
				{
					...member,
					prototype: key,
					seed,
					layout: variants('kind', [
						['spacing', { step: vector }],
						['path', { points: s.list(vector, limit.rows, 2) }]
					]),
					members: s.list(
						record({ key, entity: key, overrides: s.list(key, limit.arguments) }),
						limit.rows,
						1
					)
				}
			],
			[
				'control',
				{
					...member,
					input: controlInput,
					binding: variants('mode', [
						['live', { target: key, property: key }],
						['rebuild', { argument: key }]
					])
				}
			]
		]),
		limit.rows,
		1
	);
	const tracks = s.list(track, limit.tracks);
	const localReferences = s.list(
		record({ handle: key, type: referenceTypes, label }),
		limit.targets
	);
	const observations = s.list(
		record({
			atS: time,
			camera: record({ eye: vector, aim: vector, aspect: positive, fovYDeg: s.number(1, 179) }),
			targets: s.list(record({ handle: key, bounds }), limit.targets)
		}),
		limit.samples,
		1
	);
	const diagnostic = record(
		{
			code: key,
			severity: s.enum(['info', 'warning']),
			message: summary,
			targets: s.list(key, limit.targets),
			metrics: s.list(record({ key, value: numeric, unit: units }), 12)
		},
		{ interval, suggestion: summary }
	);

	function publish(key, documentation, input, output) {
		return {
			owner: providerOwner,
			key,
			minor: 0,
			documentation,
			input: s.document(input),
			output: s.document(output),
			contribution: descriptor,
			participation: ['provide'],
			cardinality: 'single',
			selection: 'none',
			classes: ['quickJs'],
			permissions: [],
			budget: {
				maxInputBytes: limit.inputBytes,
				maxOutputBytes: limit.outputBytes,
				timeoutMs: limit.timeoutMs
			},
			defaultImplementation: null,
			fallback: 'rejectInvocation',
			preparation: 'prepare',
			retirement: 'cancel'
		};
	}
	return [
		publish(
			providerKeys.recipe,
			'Build a self-contained editable fragment in the supplied local frame.',
			record({
				seed,
				args: argumentsList,
				attachment: record(frame),
				sockets,
				references: localReferences,
				detail: s.enum(['draft', 'standard', 'fine']),
				remaining
			}),
			record({ kind: s.enum(['fragment']), root: key, rows, tracks }, { bounds })
		),
		publish(
			providerKeys.motion,
			'Propose local timeline tracks for the approved target handles.',
			record({
				seed,
				args: argumentsList,
				interval,
				phase: fraction,
				fps: s.integer(1, 240),
				remaining,
				targets: s.list(
					record({
						handle: key,
						...frame,
						pivot: vector,
						scale: positive,
						sockets,
						properties: s.list(property, 4, 1)
					}),
					limit.targets,
					1
				)
			}),
			record({ tracks })
		),
		publish(
			providerKeys.check,
			'Inspect sampled bounds and report advisory diagnostics without changing the draft.',
			record({
				args: argumentsList,
				interval,
				metersPerUnit: positive,
				samples: observations,
				targets: s.list(record({ handle: key, label }), limit.targets),
				goals: s.list(
					record(
						{
							key,
							targets: s.list(key, limit.targets),
							description: summary
						},
						{ margin: s.number(0, 0.49) }
					),
					limit.diagnostics
				)
			}),
			record({ diagnostics: s.list(diagnostic, limit.diagnostics) })
		)
	];
}
