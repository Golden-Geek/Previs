import { originLimits } from '../origins.ts';
import { providerContracts } from '../provider-contracts.mjs';
import { generationService } from './plan-wire.mjs';

export const reviewedAuthor = 'studio.previs.author@1';
export const reviewedRebuild = 'studio.previs.rebuild@1';
export const reviewedScope = 'provider-authoring';

export function reviewedServices(s) {
	const fields = (required, optional = {}) => [
		...Object.entries(required).map(([name, value]) => s.field(name, value)),
		...Object.entries(optional).map(([name, value]) => s.field(name, value, false))
	];
	const record = (required, optional) => s.record(fields(required, optional));
	const variants = (tag, values) =>
		s.taggedUnion(
			tag,
			values.map(([name, required, optional]) => s.variant(name, fields(required, optional)))
		);
	const id = s.string(64);
	const name = s.string(128);
	const label = s.string(1024);
	const text = s.string(192);
	const number = s.number();
	const int = s.integer(-2147483648, 2147483647);
	const frame = s.integer(0, Number.MAX_SAFE_INTEGER);
	const bool = s.boolean();
	const vec = (n) => s.list(number, n, n);
	const vec3 = vec(3);
	const unit = s.enum(['m', 'deg', 's', 'scalar']);
	const axes = s.enum(['m', 'deg', 'direction']);
	const address = record({ handle: id, fields: s.list(id, 16) });
	const operations = ['create', 'set', 'reference', 'move', 'enable', 'delete', 'rename', 'bind'];
	const root = s.enum(['settings', 'cue', 'layer', 'clip']);
	const literal = (limit, enumeration, references = false) =>
		variants('kind', [
			['bool', { value: bool }],
			['int', { value: int }],
			['float', { value: number }],
			['str', { value: s.string(limit) }],
			['enum', { value: enumeration }],
			['vec2', { value: vec(2) }],
			['vec3', { value: vec3 }],
			['color', { value: vec(4) }],
			...(references ? [['reference', {}, { target: address, unavailable: bool }]] : [])
		]);
	const changes = s.list(
		variants('kind', [
			['create', { handle: id, parent: address, branch: s.enum(['row', 'folder']), label: name }],
			['set', { at: address, value: literal(8192, s.string(256)) }],
			['reference', { at: address }, { target: address }],
			['move', { handle: id, parent: address }, { after: id }],
			['enable', { at: address, enabled: bool }],
			['delete', { handle: id }],
			['rename', { handle: id, label: name }],
			['bind', { anchor: address, member: address }]
		]),
		4096
	);
	// Requiredness and order intentionally match media source 2's native review contract.
	const reports = (severity, constraint) =>
		s.record([
			s.field('code', id),
			s.field('severity', s.enum(severity)),
			s.field('subjects', s.list(id, 16, 1), false),
			s.field('time', record({ startNs: s.string(20), lengthNs: s.string(20) }), false),
			s.field('expected', s.string(512)),
			s.field('actual', s.string(512)),
			s.field('remedy', s.string(512), false),
			...(constraint ? [s.field('constraint', bool, false)] : [])
		]);
	const proposal = record(
		{ changes },
		{
			review: record(
				{},
				{
					replacements: s.list(record({ removed: id, added: id }), 256, 1),
					overrides: s.list(
						record({
							at: record({ handle: id, fields: s.list(id, 16, 1) }),
							decision: s.enum(['keep-local', 'accept-generated', 'detach'])
						}),
						256,
						1
					),
					diagnostics: s.list(reports(['info', 'warning', 'error'], true), 256, 1)
				}
			),
			timelineAppend: s.list(
				record({
					handle: id,
					label: name,
					clips: s.list(
						record({ handle: id, label: name, startFrame: frame, endFrame: frame }),
						192,
						1
					)
				}),
				16,
				1
			)
		}
	);
	const itemFields = {
		handle: id,
		label,
		enabled: bool,
		branch: s.enum(['root', 'row', 'folder'])
	};
	const itemDetails = {
		parent: address,
		root,
		schema: text,
		ownerLabel: label,
		timeNs: s.string(32),
		startNs: s.string(32),
		lengthNs: s.string(32)
	};
	const rawScene = {
		items: s.list(
			record(itemFields, { ...itemDetails, layerLabel: label, effectiveEnabled: bool }),
			4096
		),
		fields: s.list(
			record({ at: address, label, value: literal(65536, id, true), readOnly: bool }),
			4096
		)
	};
	const extent = record({ width: number, height: number });
	const timeline = record({ fps: number, durationNs: s.string(32), atNs: s.string(32) });
	const snapshot = record(
		{
			...rawScene,
			selected: s.list(id, 4096),
			operations: s.list(s.enum(operations), 8, 1),
			extent
		},
		{ timeline, reviewView: id }
	);
	const retainedSnapshot = record({
		items: rawScene.items,
		fields: s.list(record({ at: address, value: literal(65536, id, true), readOnly: bool }), 4096),
		selected: s.list(id, 4096),
		timeline
	});
	const pose = record(
		{
			atNs: s.string(32),
			selection: s.list(record({ handle: id }, { bounds: record({ min: vec3, max: vec3 }) }), 64)
		},
		{
			frame,
			camera: record({ eye: vec3, target: vec3, roll: number }, { fov: number, focus: number })
		}
	);
	const observations = record(
		{ snapshot: record(rawScene), extent },
		{ timeline, poseSamples: s.list(pose, 33) }
	);
	const stagedItem = s.record([
		...fields(itemFields, itemDetails),
		s.field('effectiveEnabled', bool),
		s.field('layerLabel', label, false)
	]);
	const stagedSelection = record(
		{ handle: id, active: bool, origin: vec3, pin: vec3, rotation: vec(4), scale: number },
		{ localAngles: vec3, bounds: record({ min: vec3, max: vec3 }) }
	);
	const staged = record(
		{ snapshot: record({ items: s.list(stagedItem, 4096), fields: rawScene.fields }), extent },
		{
			reviewView: id,
			timeline,
			poseSamples: s.list(
				record(
					{ atNs: s.string(20), selection: s.list(stagedSelection, 64) },
					{
						camera: record(
							{ eye: vec3, target: vec3, roll: number },
							{ fov: number, focus: number }
						)
					}
				),
				256,
				1
			)
		}
	);
	const recipe = providerContracts(s)[0];
	const descriptor = recipe.contribution.root;
	const args = recipe.input.root.fields.find(({ name }) => name === 'args').schema;
	const catalog = record({
		contract: s.string(192),
		implementation: s.string(192),
		revision: s.string(64),
		minor: s.integer(0, 65535),
		version: s.string(128),
		childInputs: s.list(id, 16),
		descriptor
	});
	const recipeRoute = s.record(
		catalog.fields
			.map((field) =>
				field.name === 'descriptor'
					? s.field(
							'descriptor',
							s.record(
								descriptor.fields.filter(({ name }) =>
									['inputs', 'estimate', 'requires'].includes(name)
								)
							)
						)
					: field
			)
			.filter(({ name }) => name !== 'childInputs')
	);
	const childBindings = s.list(record({ input: id, choice: s.string(64) }), 8);
	const group = s.enum(['recipes', 'motion', 'checks']);
	const userEntry = { group, id: s.string(24), option: s.string(256), args, context: args };
	const selection = record({ entries: s.list(record(userEntry, { target: id }), 16, 1) });
	// This is an internal handoff from the capture reader. Fields are selected by
	// the qualified row type before providers can observe them.
	const captured = record(
		{ key: s.string(129), handle: id, label, enabled: bool, kind: id },
		{
			position: vec3,
			rotation: vec3,
			pivot: vec3,
			scale: number,
			parent: id,
			axis: vec3,
			minDeg: number,
			maxDeg: number,
			child: id,
			target: record({ role: s.enum(['row', 'camera', 'global']) }, { entity: id, camera: id }),
			property: id,
			interval: record({ startS: number, endS: number }),
			blend: s.enum(['add', 'override'])
		}
	);
	const context = record(
		{
			settings: id,
			seed: s.integer(0, 0xffffffff),
			fps: frame,
			durationS: number,
			metresPerUnit: number,
			occupied: s.list(id, 4096),
			rows: s.list(captured, 4096),
			origins: s.list(record({ invocation: id }), originLimits.origins),
			selected: s.list(id, 64),
			entries: s.list(
				record(
					{ group, id, call: id, route: catalog, args, context: args },
					{ target: id, children: childBindings }
				),
				16
			)
		},
		{ issue: s.string(512) }
	);
	const menuInputs = () => {
		const base = { key: id, label: name, required: bool };
		const scalar = (units, value) => ({ ...base, unit: units, min: value, max: value });
		return s.list(
			variants('kind', [
				['number', scalar(unit, number), { default: number }],
				['integer', scalar(unit, int), { default: int }],
				['vector', scalar(axes, vec3), { default: vec3 }],
				['color', base, { default: vec(4) }],
				['bool', base, { default: bool }],
				['enum', { ...base, choices: s.list(id, 8, 1) }, { default: id }],
				['reference', { ...base, choices: s.list(record({ key: id, label: name }), 64) }]
			]),
			16
		);
	};
	const menuOption = s.record([
		s.field('key', s.string(256)),
		s.field('label', name),
		s.field('source', text, false),
		s.field('detail', s.string(512), false),
		s.field('inputs', menuInputs())
	]);
	const menuResult = record({
		groups: s.list(
			s.record([
				s.field('key', id),
				s.field('label', name),
				s.field('limit', s.integer(1, 16)),
				s.field('targetGroup', id, false),
				s.field('targets', s.list(record({ key: id, label: name }), 64), false),
				s.field('inputs', menuInputs()),
				s.field('options', s.list(menuOption, 64))
			]),
			8,
			1
		)
	});
	const method = (id, input, output, handler = id) => ({
		id,
		handler,
		scope: reviewedScope,
		input: s.document(input),
		output: s.document(output),
		budget: { maxInputBytes: 256 * 1024, maxOutputBytes: 256 * 1024, timeoutMs: 2000 }
	});
	const preflightResult = (request) =>
		record({
			request,
			routes: s.list(
				record(
					{ handle: id, contract: text, implementation: text, revision: s.string(64) },
					{
						children: s.list(record({ input: id, handle: s.string(64) }), 8)
					}
				),
				16
			)
		});
	const rebuildSelection = record({
		entries: s.list(
			record({
				group: s.enum(['recipe']),
				id: s.string(24),
				option: s.string(256),
				args,
				context: args
			}),
			1,
			1
		)
	});
	const rebuildRequest = record(
		{ snapshot, input: rebuildSelection },
		{
			issue: s.string(512),
			origin: id,
			route: catalog,
			children: childBindings,
			baselineRoute: s.enum(['recipe', 'baseline'])
		}
	);
	return [
		{
			owner: 'studio.previs',
			key: reviewedAuthor,
			minor: 0,
			effect: 'readOnly',
			cancellation: 'cancel',
			methods: [
				method('provider-menu', snapshot, menuResult),
				method('preflight', record({ snapshot, input: selection }), preflightResult(context)),
				method('compose', context, proposal),
				method(
					'inspect-draft',
					record({ request: context, observations }),
					record({ diagnostics: s.list(reports(['info', 'warning'], false), 256) })
				)
			]
		},
		{
			owner: 'studio.previs',
			key: reviewedRebuild,
			minor: 0,
			effect: 'readOnly',
			cancellation: 'cancel',
			methods: [
				method('rebuild-menu', snapshot, menuResult),
				method(
					'preflight',
					record({ snapshot, input: rebuildSelection }),
					preflightResult(rebuildRequest),
					'rebuild-preflight'
				),
				method('rebuild', rebuildRequest, proposal)
			]
		},
		...generationService(s, {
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
		})
	];
}
