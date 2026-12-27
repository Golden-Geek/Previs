import { originLimits } from '../origins.ts';
import { maxRequestedCount, planScopes, planningModes } from '../planning.ts';
import { entityParentDepth, sceneCapacity } from '../provider-limits.ts';
import { clipMeters, framingDefaults } from './framing.ts';

const emptyReference = { Reference: { uuid: '00000000-0000-0000-0000-000000000000' } };
const zero = [0, 0, 0];
export const capacity = sceneCapacity;
export const namespace = 'studio.previs';
export const settingsType = namespace + ':scene-settings';
export const backgroundKinds = ['clear', 'gradient', 'texture'];
export const metersPerUnitDefault = 1;
export const optics = { enabled: false, amount: 0.65 };
export const geometryShapes = [
	'box',
	'sphere',
	'cylinder',
	'cone',
	'capsule',
	'plane',
	'rounded',
	'ring',
	'beam',
	'resource'
];

const field = (id, label, definition) => ({ id, label, help: '', required: true, definition });
const parameter = (id, label, value, constraints = { policy: 'ClampAdapt' }) =>
	field(id, label, { kind: 'parameter', default: value, constraints });
const text = (id, label, value = '') => parameter(id, label, { Str: value });
const flag = (id, label, value = false) => parameter(id, label, { Bool: value });
const number = (id, label, value = 0) => parameter(id, label, { Float: value });
const compatible = (entry, help = entry.help) => ({
	...entry,
	help,
	required: false,
	compatibleAddition: true
});
const integer = (id, label, value = 0) => parameter(id, label, { Int: value });
const requestedCount = (id, label) => ({
	...parameter(
		id,
		label,
		{ Int: -1 },
		{ policy: 'Reject', range: { kind: 'uniform', min: -1, max: maxRequestedCount } }
	),
	help: 'Use -1 when the brief leaves this count unspecified.'
});
const point = (id, label, value = zero) => parameter(id, label, { Vec3: value });
const paint = (id, label, value) => parameter(id, label, { Color: value });
const reference = (id, label) => parameter(id, label, emptyReference);
const choice = (id, label, value, values) =>
	parameter(
		id,
		label,
		{ Enum: value },
		{
			policy: 'Reject',
			enum_options: values.map((entry) => ({
				variant_id: entry,
				label: entry.replaceAll('_', ' '),
				value: { Enum: entry }
			}))
		}
	);
const folder = (id, label, fields) =>
	field(id, label, { kind: 'folder', fields, canBeDisabled: false });
const collection = (id, label, fields, maxRows, rowCanBeDisabled = false, rowDepth) =>
	field(id, label, {
		kind: 'collection',
		fields,
		minRows: 0,
		maxRows,
		rowCanBeDisabled,
		rowDepth
	});
const authored = (id, label, fields) => ({
	id: namespace + ':' + id,
	schema: id === 'scene-settings' ? 2 : 1,
	label,
	help: '',
	fields
});
const key = (label = 'Logical key') => text('key', label);
const frame = () => [point('position', 'Position'), point('rotation', 'Rotation')];
const interval = () => [number('start_s', 'Start seconds'), number('end_s', 'End seconds', 1)];
const overrides = () => collection('overrides', 'Overrides', [text('property', 'Property')], 8);
const record = (id, label, fields, maxRows, enabled = true) =>
	collection(id, label, [key(), ...fields], maxRows, enabled);

function input() {
	return [
		choice('type', 'Value type', 'number', [
			'number',
			'integer',
			'bool',
			'enum',
			'color',
			'vector',
			'reference'
		]),
		choice('unit', 'Unit', 'scalar', ['scalar', 'm', 'deg', 's', 'direction']),
		number('minimum', 'Minimum number'),
		number('maximum', 'Maximum number', 1),
		number('number_value', 'Number value'),
		integer('minimum_int', 'Minimum integer'),
		integer('maximum_int', 'Maximum integer', 1),
		integer('integer_value', 'Integer value'),
		flag('bool_value', 'Boolean value'),
		collection('choices', 'Choices', [key('Option')], originLimits.choices),
		text('selected', 'Selected option'),
		paint('color_value', 'Color value', [1, 1, 1, 1]),
		point('minimum_vector', 'Minimum vector'),
		point('maximum_vector', 'Maximum vector', [1, 1, 1]),
		point('vector_value', 'Vector value'),
		reference('reference_value', 'Reference value')
	];
}

function world() {
	return folder('world', 'World', [
		folder('ground', 'Ground', [
			flag('enabled', 'Show ground'),
			number('height', 'Ground height'),
			paint('color', 'Ground color', [0.2, 0.24, 0.28, 1])
		]),
		folder('grid', 'Grid', [flag('enabled', 'Show grid'), number('spacing', 'Spacing', 1)]),
		folder('background', 'Background', [
			flag('enabled', 'Show background', true),
			choice('kind', 'Background type', 'gradient', backgroundKinds),
			paint('top', 'Top color', [0.16, 0.23, 0.33, 1]),
			paint('bottom', 'Bottom color', [0.04, 0.06, 0.09, 1]),
			text('resource', 'Recipe texture handle'),
			compatible(
				parameter('image', 'Background image', emptyReference, {
					policy: 'Reject',
					reference: {
						root: 'EngineRoot',
						target_kind: 'AnyNode',
						allowed_node_types: [
							'mapgyver.media',
							'mapgyver.media.reference',
							'mapgyver.media.channel'
						]
					}
				})
			)
		]),
		folder('fog', 'Fog', [
			flag('enabled', 'Show fog'),
			number('density', 'Density'),
			paint('color', 'Fog color', [0.65, 0.72, 0.8, 1])
		]),
		folder('lighting', 'Lighting', [
			flag('enabled', 'Use lighting', true),
			paint('ambient', 'Ambient color', [1, 1, 1, 1]),
			number('intensity', 'Intensity', 1)
		]),
		flag('horizon', 'Show horizon'),
		flag('shadows', 'Cast shadows'),
		point('gravity_direction', 'Layout gravity', [0, -1, 0]),
		compatible(
			parameter(
				'meters_per_unit',
				'Metres per scene unit',
				{ Float: metersPerUnitDefault },
				{ policy: 'Reject', range: { kind: 'uniform', min: 0.001, max: 1000 } }
			),
			'Converts scene distances to metres for camera clipping, Depth and fog.'
		)
	]);
}

function entities() {
	return collection(
		'entities',
		'Entities',
		[
			key(),
			...frame(),
			point('pivot', 'Pivot'),
			number('scale', 'Uniform scale', 1),
			folder('draw', 'Inline surface', [
				flag('enabled', 'Draw surface'),
				point('center', 'Bounds center'),
				point('size', 'Bounds size', [1, 1, 1]),
				paint('color', 'Color', [0.75, 0.53, 0.27, 1])
			]),
			reference('origin', 'Recipe origin'),
			overrides(),
			{ ...flag('socket_frame', 'Socket frame'), required: false, compatibleAddition: true }
		],
		capacity,
		true,
		entityParentDepth
	);
}

function origins() {
	return record(
		'origins',
		'Recipe origins',
		[
			reference('parent', 'Parent invocation'),
			text('implementation', 'Implementation ID'),
			text('version', 'Package version'),
			text('contract', 'Contract key'),
			integer('minor', 'Contract minor'),
			text('revision', 'Provider revision'),
			integer('seed', 'Seed'),
			integer('build_revision', 'Build revision'),
			collection(
				'arguments',
				'Arguments',
				[
					key('Argument ID'),
					...input(),
					compatible(text('child_input', 'Child provider slot')),
					compatible(text('child_choice', 'Child provider choice'))
				],
				originLimits.arguments
			),
			collection(
				'outputs',
				'Outputs',
				[key(), reference('member', 'Member')],
				originLimits.outputs
			),
			collection('removed', 'Removed members', [key()], originLimits.outputs),
			compatible(flag('has_placement', 'Recorded placement')),
			compatible(point('attachment_position', 'Build position in metres')),
			compatible(point('attachment_rotation', 'Build rotation in degrees')),
			compatible(choice('detail', 'Build detail', 'standard', ['draft', 'standard', 'fine'])),
			compatible(text('generated_fingerprint', 'Generated output fingerprint'))
		],
		originLimits.origins,
		false
	);
}

function sceneRecords() {
	return [
		record(
			'geometries',
			'Geometry',
			[
				point('center', 'Bounds center'),
				point('size', 'Nominal dimensions', [1, 1, 1]),
				choice('shape', 'Shape', 'box', geometryShapes),
				number('radius', 'Corner radius'),
				number('thickness', 'Wall thickness'),
				point('start', 'Beam start'),
				point('end', 'Beam end'),
				text('resource', 'Resource handle'),
				number('bytes', 'Resource bytes')
			],
			capacity
		),
		record(
			'materials',
			'Materials',
			[
				paint('color', 'Color', [0.75, 0.53, 0.27, 1]),
				number('roughness', 'Roughness', 0.5),
				number('emission', 'Emission')
			],
			capacity
		),
		record(
			'surfaces',
			'Surfaces',
			[
				reference('entity', 'Entity'),
				reference('geometry', 'Geometry'),
				reference('material', 'Material'),
				point('dimensions', 'Dimensions', [1, 1, 1]),
				flag('visible', 'Visible', true),
				flag('casts_shadow', 'Casts shadow'),
				flag('receives_shadow', 'Receives shadow')
			],
			capacity
		),
		record(
			'lights',
			'Lights',
			[
				reference('entity', 'Entity'),
				choice('source', 'Light type', 'point', ['point', 'directional', 'spot']),
				paint('color', 'Color', [1, 1, 1, 1]),
				number('intensity', 'Intensity', 1),
				number('range', 'Range', 10),
				flag('visible', 'Visible', true),
				flag('casts_shadow', 'Casts shadow')
			],
			16
		),
		record('sockets', 'Sockets', [reference('owner', 'Owner'), ...frame()], capacity),
		record(
			'joints',
			'Joints',
			[
				reference('owner', 'Owner'),
				reference('child', 'Child'),
				...frame(),
				point('axis', 'Axis', [0, 1, 0]),
				number('min_deg', 'Minimum degrees', -180),
				number('max_deg', 'Maximum degrees', 180)
			],
			capacity
		),
		record(
			'groups',
			'Instance groups',
			[
				reference('prototype', 'Prototype'),
				integer('seed', 'Seed'),
				choice('layout', 'Layout', 'spacing', ['spacing', 'path']),
				point('step', 'Step', [1, 0, 0]),
				collection('points', 'Path points', [point('position', 'Position')], capacity),
				collection('members', 'Members', [key(), reference('entity', 'Entity'), overrides()], 32)
			],
			16
		),
		record(
			'controls',
			'Exposed controls',
			[
				...input(),
				choice('mode', 'Binding', 'live', ['live', 'rebuild']),
				reference('target', 'Target'),
				text('property', 'Property'),
				text('argument', 'Rebuild argument')
			],
			64
		),
		record(
			'cameras',
			'Camera rigs',
			[
				reference('rig', 'Rig'),
				number('fov_y_deg', 'Vertical field of view', 45),
				number('near', 'Near plane', 0.01),
				number('far', 'Far plane', 1000),
				number('focus', 'Focus distance', 5)
			],
			32
		),
		record(
			'shots',
			'Shots',
			[
				reference('camera', 'Camera'),
				reference('cue', 'Cue'),
				...interval(),
				collection('targets', 'Targets', [reference('entity', 'Entity')], 32),
				choice('framing', 'Framing', 'fixed', ['fixed', 'focus', 'follow', 'orbit']),
				number('margin', 'Safe margin', 0.1)
			],
			64
		)
	];
}

function tracks() {
	return collection(
		'tracks',
		'Tracks',
		[
			key(),
			integer('segment', 'Segment'),
			...interval(),
			choice('role', 'Role', 'row', ['row', 'camera', 'global']),
			reference('target', 'Target'),
			reference('camera', 'Camera'),
			reference('cue', 'Cue'),
			text('property', 'Property', 'rotation'),
			choice('channel', 'Channel', 'rotation', ['rotation', 'vector', 'number']),
			choice('space', 'Space', 'local', ['local', 'world']),
			choice('unit', 'Unit', 'deg', ['deg', 'm', 'scalar', 'direction']),
			choice('interpolation', 'Interpolation', 'angular', [
				'angular',
				'rotation',
				'linear',
				'step'
			]),
			choice('blend', 'Blend', 'override', ['override', 'add']),
			flag('loop', 'Loop'),
			point('from_vector', 'Vector start'),
			point('to_vector', 'Vector end'),
			number('from_number', 'Number start'),
			number('to_number', 'Number end'),
			field('progress', 'Progress', { kind: 'curve', enabled: true, canBeDisabled: false })
		],
		64,
		true,
		4
	);
}

export const types = [
	authored('scene-settings', 'Previs scene', [
		integer('seed', 'Scene seed'),
		number('duration_s', 'Planned duration', 1),
		number('fps', 'Planned frame rate', 30),
		world(),
		folder('camera', 'Output camera', [
			point('eye', 'Eye', [4, 3, -7]),
			point('target', 'Aim'),
			number('fov', 'Vertical field of view', 42),
			reference('eye_parent', 'Eye attachment'),
			reference('target_parent', 'Aim attachment'),
			flag('target_bounds', 'Aim at assembly bounds'),
			compatible(
				parameter(
					'safe_margin',
					'Safe margin',
					{ Float: framingDefaults.margin },
					{ policy: 'Reject', range: { kind: 'uniform', min: 0, max: 0.45 } }
				),
				'Fraction of the image to reserve at each edge when framing.'
			),
			compatible(
				parameter(
					'screen_offset',
					'Screen offset',
					{ Vec2: framingDefaults.offset },
					{ policy: 'Reject', range: { kind: 'uniform', min: -0.5, max: 0.5 } }
				),
				'Placement in normalized screen coordinates. Positive X is right and positive Y is up.'
			),
			compatible(
				parameter(
					'focus_m',
					'Focus distance',
					{ Float: framingDefaults.focus },
					{
						policy: 'Reject',
						range: { kind: 'uniform', min: clipMeters.near, max: clipMeters.far }
					}
				),
				'Distance in metres along the view axis to the subject plane.'
			),
			compatible(flag('optics_enabled', 'Depth of field', optics.enabled)),
			compatible(
				parameter(
					'optics_amount',
					'Defocus amount',
					{ Float: optics.amount },
					{ policy: 'ClampAdapt', range: { kind: 'uniform', min: 0, max: 1 } }
				),
				'Controls the maximum defocus at the output resolution.'
			)
		]),
		entities(),
		origins(),
		...sceneRecords(),
		compatible(
			folder('generation', 'Generate scene', [
				text('brief', 'Brief'),
				choice('scope', 'Scope', 'auto', planScopes),
				choice('planning', 'Planning mode', 'auto', planningModes),
				requestedCount('subjects', 'Subject count'),
				requestedCount('parts', 'Visible part count'),
				requestedCount('instances', 'Repeated instance count'),
				flag('still', 'Keep scene still'),
				text('editable', 'Controls to expose'),
				text('camera_goal', 'Camera goal'),
				text('exclusions', 'Exclusions'),
				text('capabilities', 'Preferred provider capabilities'),
				{
					...text('recipe', 'Selected recipe'),
					help: 'An empty value allows generation to select an installed recipe automatically.'
				}
			]),
			'Count fields use -1 when the brief leaves the count unspecified.'
		)
	]),
	authored('scene-cue', 'Scene cue', [
		key(),
		text('title', 'Shot title'),
		number('at_s', 'Scheduled seconds'),
		flag('cut', 'Camera cut')
	]),
	authored('scene-layer', 'Scene motion layer', []),
	authored('scene-clip', 'Scene motion clip', [tracks()])
];
