import { organize } from './folders';
import { defineExtension, schema } from '@golden/sdk';
import { frameGuides } from './guides';
const guideNumber = schema.number(-1e12, 1e12);
const lane = schema.list(guideNumber, 4, 4);
const guideVector = schema.list(guideNumber, 3, 3);
const guideInputs = schema.record([
	schema.field('uniforms', schema.list(lane, 22)),
	schema.field('rows', schema.list(schema.list(lane, 30), 128, 0))
]);
const guides = schema.record([
	schema.field('eye', guideVector),
	schema.field('target', guideVector),
	schema.field('roll', guideNumber),
	schema.field('fov', schema.number(1, 179)),
	schema.field(
		'items',
		schema.list(
			schema.record([
				schema.field('form', schema.enum(['box', 'sphere', 'anchor', 'skip'])),
				schema.field('center', guideVector),
				schema.field('rotation', guideVector),
				schema.field('size', guideVector)
			]),
			128,
			0
		)
	)
]);
import { focusPrompt, validateFocus } from './focus';
import { problems } from './generation';
import { composeScript, sampleScript, prepareScript } from './custom';

const owner = 'studio.previs';
const settings = 'studio.previs:settings';
const scalarEndpoint = {
	kind: 'parameter',
	default: { Float: 0 },
	constraints: { policy: 'Reject' }
} as const;
const colorEndpoint = {
	kind: 'parameter',
	default: { Color: [0, 0, 0, 1] },
	constraints: { policy: 'Reject' }
} as const;
const scalarEndpoints = [['scalar_from'], ['scalar_to']];
const colorEndpoints = [['color_from'], ['color_to']];
const gpu = { kind: 'gpu', scope: 'triangles' } as const;
const scope = 'plan';
const key = 'studio.previs.plan@1';
const budget = { maxInputBytes: 65536, maxOutputBytes: 65536, timeoutMs: 400 };
const text = schema.string(1024);
const triple = schema.list(schema.number(-1000, 1000), 3, 3);
const id = schema.string(32);
const seconds = schema.number(0, 86400);
const sceneObjects = schema.field(
	'objects',
	schema.list(
		schema.record([
			schema.field('id', id),
			schema.field(
				'shape',
				schema.enum([
					'box',
					'sphere',
					'cylinder',
					'cone',
					'ring',
					'terrain',
					'pine',
					'rock',
					'cloud',
					'bird',
					'traveler',
					'omni',
					'spot',
					'directional',
					'grove',
					'flock',
					'cloudbank',
					'ridge'
				])
			),
			schema.field('position', triple),
			schema.field('rotation', triple),
			schema.field('size', triple),
			schema.field('color', triple)
		]),
		64,
		0
	)
);
const cameras = schema.field(
	'cameras',
	schema.list(
		schema.record([
			schema.field('cue', schema.integer(0, 63)),
			schema.field('eye', triple),
			schema.field('target', triple),
			schema.field('fov', schema.number(10, 130))
		]),
		64,
		1
	)
);
const actions = schema.field(
	'actions',
	schema.list(
		schema.record([
			schema.field('target', id),
			schema.field(
				'channel',
				schema.enum([
					'position',
					'passing',
					'rotation',
					'size',
					'color',
					'emission',
					'roughness',
					'power',
					'reach',
					'cone',
					'softness',
					'sky',
					'horizon',
					'floor',
					'tint',
					'sun',
					'intensity',
					'grid',
					'roll'
				])
			),
			schema.field('start', seconds),
			schema.field('end', seconds),
			schema.field('from', triple),
			schema.field('to', triple)
		]),
		96
	)
);
const script = schema.string(8192);
const modelScene = schema.record([sceneObjects, cameras, actions, schema.field('script', script)]);
const baked = schema.record([
	schema.field(
		'objects',
		schema.list(
			schema.record([
				schema.field('id', id),
				schema.field('shape', id),
				schema.field('power', schema.number(0, 1000), false),
				schema.field('reach', schema.number(0.1, 1000), false),
				schema.field('cone', schema.number(1, 175), false),
				schema.field('softness', schema.number(0, 1), false),
				schema.field('position', triple),
				schema.field('rotation', triple),
				schema.field('size', triple),
				schema.field('color', triple),
				schema.field('vertices', schema.list(triple, 8, 3), false),
				schema.field('faces', schema.list(triple, 8, 1), false)
			]),
			64,
			0
		)
	),
	schema.field(
		'actions',
		schema.list(
			schema.record([
				schema.field('target', id),
				schema.field('channel', id),
				schema.field('start', seconds),
				schema.field('end', seconds),
				schema.field('from', triple),
				schema.field('to', triple)
			]),
			96
		)
	)
]);
const proposal = schema.record([
	sceneObjects,
	cameras,
	actions,
	schema.field('script', script, false),
	schema.field('baked', baked, false),
	schema.field('scriptIssue', schema.string(200), false),
	schema.field('referenceGuided', schema.boolean(), false)
]);
const frame = schema.integer(0, 86400000);
const reviewFrames = schema.list(frame, 8, 1);
const references = schema.list(
	schema.record([
		schema.field('caption', schema.string(131072)),
		schema.field('at', schema.number(0, 86400), false)
	]),
	8,
	1
);
const numbers = schema.list(schema.number(-1000000, 1000000), 4, 1);
const objectRow = schema.record([
	schema.field('name', schema.string(1024)),
	schema.field('group', schema.string(1024), false),
	schema.field('enabled', schema.boolean(), false),
	schema.field('context', schema.record([schema.field('shape', numbers)]), false),
	schema.field('property', schema.string(128), false),
	schema.field('blend', schema.enum(['override', 'add']), false),
	schema.field('start', schema.number(0, 86400), false),
	schema.field('duration', schema.number(0, 86400), false),
	schema.field(
		'values',
		schema.record([
			schema.field('position', numbers, false),
			schema.field('rotation', numbers, false),
			schema.field('size', numbers, false),
			schema.field('color', numbers, false),
			schema.field('roughness', numbers, false),
			schema.field('emission', numbers, false),
			schema.field('power', numbers, false),
			schema.field('reach', numbers, false),
			schema.field('cone', numbers, false),
			schema.field('softness', numbers, false),
			schema.field('from', numbers, false),
			schema.field('to', numbers, false)
		])
	)
]);
const currentScene = schema.record([
	schema.field('rows', schema.list(objectRow, 128, 0)),
	schema.field('added', schema.list(schema.string(1024), 128, 0)),
	schema.field('disabled', schema.list(schema.string(1024), 128, 0)),
	schema.field('removed', schema.list(schema.string(1024), 128, 0))
]);
const brief = schema.record([
	schema.field('currentScene', currentScene, false),
	schema.field('references', references, false),
	schema.field(
		'frameSize',
		schema.record([
			schema.field('width', schema.integer(1, 16384)),
			schema.field('height', schema.integer(1, 16384))
		]),
		false
	),
	schema.field('adjustable', schema.string(4096), false),
	schema.field('shake', schema.number(0, 5), false),
	schema.field('shake_speed', schema.number(0.1, 8), false),
	schema.field('allow_script', schema.boolean(), false),
	schema.field('fps', schema.integer(1, 1000), false),
	schema.field('roll', schema.number(-360, 360), false),
	schema.field('background_speed', schema.number(0, 500), false),
	schema.field('visual_review', schema.boolean(), false),
	schema.field('review_rounds', schema.integer(0, 5), false),
	schema.field('previous', proposal, false),
	schema.field('reviewFrames', reviewFrames, false),
	schema.field('openingFrame', schema.boolean(), false),
	schema.field('description', schema.string(4096)),
	schema.field('follow', schema.string(1024), false),
	schema.field('duration', seconds),
	schema.field('seed', schema.integer(0, 2147483647)),
	schema.field(
		'cues',
		schema.list(
			schema.record([
				schema.field('at', seconds),
				schema.field('scene', text),
				schema.field('motion', text),
				schema.field('camera', text),
				schema.field('cut', schema.boolean())
			]),
			64
		)
	)
]);
const issues = schema.list(schema.string(200), 12);
const finished = schema.record([
	schema.field('proposal', modelScene),
	schema.field('issues', issues)
]);
const vectorValue = schema.record([
	schema.field('parameter', schema.record([schema.field('Vec3', triple)]))
]);
const textValue = schema.record([
	schema.field('parameter', schema.record([schema.field('Str', id)]))
]);
const colorValue = schema.record([
	schema.field(
		'parameter',
		schema.record([schema.field('Color', schema.list(schema.number(0, 1), 4, 4))])
	)
]);
const worldFields = schema.record([
	schema.field('sky', colorValue, false),
	schema.field('horizon', colorValue, false),
	schema.field('floor', colorValue, false),
	schema.field('sun_tint', colorValue, false),
	schema.field('sun', vectorValue, false),
	schema.field(
		'intensity',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(0, 10))]))
		]),
		false
	),
	schema.field(
		'grid',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(0, 1))]))
		]),
		false
	)
]);
const meshValue = schema.record([
	schema.field(
		'folder',
		schema.record([
			schema.field('vertex_0', vectorValue),
			schema.field('vertex_1', vectorValue),
			schema.field('vertex_2', vectorValue),
			schema.field('vertex_3', vectorValue),
			schema.field('vertex_4', vectorValue),
			schema.field('vertex_5', vectorValue),
			schema.field('vertex_6', vectorValue),
			schema.field('vertex_7', vectorValue),
			schema.field('face_0', vectorValue),
			schema.field('face_1', vectorValue),
			schema.field('face_2', vectorValue),
			schema.field('face_3', vectorValue),
			schema.field('face_4', vectorValue),
			schema.field('face_5', vectorValue),
			schema.field('face_6', vectorValue),
			schema.field('face_7', vectorValue)
		])
	)
]);
const trackVector = schema.record([
	schema.field(
		'parameter',
		schema.record([schema.field('Vec3', schema.list(schema.number(-86400, 86400), 3, 3))])
	)
]);
const trackScalar = schema.record([
	schema.field('parameter', schema.record([schema.field('Float', schema.number(-86400, 86400))]))
]);
const objectValue = schema.record([
	schema.field(
		'power',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(0, 1000))]))
		]),
		false
	),
	schema.field(
		'reach',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(0.1, 1000))]))
		]),
		false
	),
	schema.field(
		'cone',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(1, 175))]))
		]),
		false
	),
	schema.field(
		'softness',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(0, 1))]))
		]),
		false
	),
	schema.field('passing', trackVector, false),
	schema.field('mesh', meshValue, false),
	schema.field('key', textValue),
	schema.field('group', textValue, false),
	schema.field(
		'shape',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Int', schema.integer(0, 14))]))
		])
	),
	schema.field('position', vectorValue),
	schema.field('rotation', vectorValue),
	schema.field('size', vectorValue),
	schema.field('color', colorValue),
	schema.field(
		'variant',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Int', schema.integer(0, 65535))]))
		]),
		false
	),
	schema.field(
		'cycle',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(-1000, 1000))]))
		]),
		false
	),
	schema.field(
		'emission',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(0, 10))]))
		]),
		false
	),
	schema.field(
		'roughness',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(0.04, 1))]))
		]),
		false
	)
]);
const cameraFields = schema.record([
	schema.field('shake_clock', trackVector, false),
	schema.field(
		'roll',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(-360, 360))]))
		]),
		false
	),
	schema.field('eye', vectorValue),
	schema.field('target', vectorValue),
	schema.field(
		'fov',
		schema.record([
			schema.field('parameter', schema.record([schema.field('Float', schema.number(10, 130))]))
		])
	)
]);
const trackValue = schema.record([
	schema.field('target', textValue),
	schema.field(
		'property',
		schema.record([schema.field('parameter', schema.record([schema.field('Enum', id)]))])
	),
	schema.field('from', trackVector),
	schema.field('to', trackVector),
	schema.field('scalar_from', trackScalar, false),
	schema.field('scalar_to', trackScalar, false),
	schema.field('color_from', colorValue, false),
	schema.field('color_to', colorValue, false)
]);
const clipValue = schema.record([
	schema.field('layer', schema.integer(0, 65)),
	schema.field('label', schema.string(128)),
	schema.field('startFrame', schema.integer(0, 86400000)),
	schema.field('endFrame', schema.integer(1, 86400000)),
	schema.field(
		'fields',
		schema.record([
			schema.field(
				'tracks',
				schema.record([schema.field('collection', schema.list(trackValue, 4, 1))])
			)
		])
	)
]);
const layerValue = schema.record([
	schema.field('label', schema.string(128)),
	schema.field('fields', schema.record([schema.field('group', textValue)]))
]);
const pose = schema.record([
	schema.field(
		'baseline',
		schema.record([
			schema.field(
				'collection',
				schema.list(schema.record([schema.field('identity', textValue)]), 64)
			)
		]),
		false
	),
	schema.field('world', schema.record([schema.field('folder', worldFields)]), false),
	schema.field('camera', schema.record([schema.field('folder', cameraFields)])),
	schema.field(
		'objects',
		schema.record([
			schema.field(
				'grouped',
				schema.list(
					schema.record([
						schema.field('path', schema.list(schema.string(128), 2)),
						schema.field('fields', objectValue)
					]),
					64,
					1
				)
			)
		])
	)
]);
const composed = schema.record([
	schema.field('proposal', proposal),
	schema.field('issues', issues),
	schema.field('warnings', issues),
	schema.field('summary', schema.string(256)),
	schema.field('allowImageReview', schema.boolean()),
	schema.field('repairLimit', schema.integer(0, 5)),
	schema.field('settings', pose, false),
	schema.field('reviewFrames', reviewFrames, false),
	schema.field('layers', schema.list(layerValue, 66), false),
	schema.field('clips', schema.list(clipValue, 161), false)
]);
const focusKey = 'studio.previs.focus@1';
const focusFields = [
	'position',
	'rotation',
	'size',
	'color',
	'roughness',
	'emission',
	'power',
	'reach',
	'cone',
	'softness'
];
const focusNames = [
	'position',
	'rotation',
	'size',
	'color',
	'roughness',
	'emission',
	'power',
	'reach',
	'cone',
	'softness',
	'from',
	'to'
];
const focusInput = schema.record([
	schema.field('references', references, false),
	schema.field('prompt', schema.string(8192)),
	schema.field('rows', schema.list(objectRow, 256, 1))
]);
const changes = schema.field(
	'changes',
	schema.list(
		schema.record([
			schema.field('slot', schema.integer(0, 255)),
			schema.field('field', schema.enum(focusNames)),
			schema.field('value', numbers)
		]),
		512
	)
);
const updates = schema.record([changes]);
const focusBudget = { maxInputBytes: 196608, maxOutputBytes: 196608, timeoutMs: 400 };
export default defineExtension({
	id: owner,
	name: 'Previs',
	version: '0.29.0',
	description:
		'Block a shot in the 3D Editor. Double-click the cue bar in the Sequence Editor to write timed scene, motion and camera directions. Edit animation blocks and route Color or Depth from Channels.',
	presentation: {
		author: 'MapGyver',
		summary: 'Plan shots with timed directions, editable 3D objects and camera cuts.',
		tags: ['Previsualization', '3D', 'Camera', 'Animation', 'Timeline'],
		icon: 'assets/icon.png',
		screenshots: [
			{
				path: 'assets/traveler.jpg',
				caption: 'A traveler walks toward a glowing gate as a flock crosses the mountain pass.'
			},
			{
				path: 'assets/primitives.jpg',
				caption:
					'Two spheres, a stepped staircase, a pedestal, a column and a cone on the ground grid.'
			},
			{ path: 'assets/wire.jpg', caption: 'Wireframe view of a sphere in the default lighting.' },
			{
				path: 'assets/depth.jpg',
				caption: 'Linear depth for the same shot. Distant surfaces appear lighter.'
			}
		]
	},
	assets: [
		'assets/icon.png',
		'assets/traveler.jpg',
		'assets/primitives.jpg',
		'assets/wire.jpg',
		'assets/depth.jpg',
		'stage.json',
		'stage.wgsl'
	],
	requires: [
		{ id: 'mapgyver.media.source', major: 1, minMinor: 19 },
		{ id: 'golden.video.triangles', major: 1, minMinor: 1 }
	],
	permissions: [
		{ kind: 'gpu', scope: 'triangles', required: true },
		{ kind: 'service', scope, required: true },
		{ kind: 'aiGeneration', scope, required: false }
	],
	views: [
		{ id: 'stage', label: '3D Editor', target: settings, module: 'ui/guide.js', category: '3D' }
	],
	ui: [{ entry: 'guide.ts', path: 'ui/guide.js' }],
	usesServices: [
		{ owner, key: focusKey, methods: ['prepare', 'finish', 'compose-generation'] },
		{
			owner,
			key,
			methods: [
				'prepare',
				'finish',
				'finish-structured',
				'compose-generation',
				'sample-generation',
				'frame-guides'
			]
		}
	],
	publishesServices: [
		{
			owner,
			key: focusKey,
			minor: 1,
			effect: 'readOnly',
			cancellation: 'cancel',
			methods: [
				{
					id: 'prepare',
					handler: 'focus-prepare',
					scope,
					budget: focusBudget,
					input: schema.document(focusInput),
					output: schema.document(
						schema.record([
							schema.field('instructions', schema.string(2048)),
							schema.field('input', schema.string(131072)),
							schema.field('imageCount', schema.integer(0, 8))
						])
					)
				},
				{
					id: 'finish',
					handler: 'focus-finish',
					scope,
					budget: focusBudget,
					input: schema.document(updates),
					output: schema.document(updates)
				},
				{
					id: 'compose-generation',
					handler: 'focus-compose',
					scope,
					budget: focusBudget,
					input: schema.document(
						schema.record([schema.field('request', focusInput), schema.field('result', updates)])
					),
					output: schema.document(
						schema.record([changes, schema.field('issue', schema.string(256), false)])
					)
				}
			]
		},
		{
			owner,
			key,
			minor: 3,
			effect: 'readOnly',
			cancellation: 'cancel',
			methods: [
				{
					id: 'prepare',
					handler: 'prepare',
					scope,
					budget: focusBudget,
					input: schema.document(brief),
					output: schema.document(
						schema.record([
							schema.field('instructions', schema.string(8192)),
							schema.field('input', schema.string(131072)),
							schema.field('finishMethod', schema.enum(['finish', 'finish-structured'])),
							schema.field('imageCount', schema.integer(0, 8))
						])
					)
				},
				{
					id: 'finish',
					handler: 'finish',
					scope,
					budget,
					input: schema.document(modelScene),
					output: schema.document(finished)
				},
				{
					id: 'finish-structured',
					handler: 'finish-structured',
					scope,
					budget,
					input: schema.document(schema.record([sceneObjects, cameras, actions])),
					output: schema.document(finished)
				},
				{
					id: 'compose-generation',
					handler: 'compose-generation',
					scope,
					budget: { maxInputBytes: 196608, maxOutputBytes: 196608, timeoutMs: 500 },
					input: schema.document(
						schema.record([schema.field('request', brief), schema.field('result', finished)])
					),
					output: schema.document(composed)
				},
				{
					id: 'frame-guides',
					handler: 'frame-guides',
					scope,
					budget: { maxInputBytes: 196608, maxOutputBytes: 196608, timeoutMs: 400 },
					input: schema.document(guideInputs),
					output: schema.document(guides)
				},
				{
					id: 'sample-generation',
					handler: 'sample-generation',
					scope,
					budget: { maxInputBytes: 196608, maxOutputBytes: 196608, timeoutMs: 500 },
					input: schema.document(
						schema.record([
							schema.field('request', brief),
							schema.field('proposal', proposal),
							schema.field('frame', frame)
						])
					),
					output: schema.document(schema.record([schema.field('settings', pose)]))
				}
			]
		}
	],
	authoredTypes: [
		{
			id: 'studio.previs:settings',
			label: 'Previs',
			help: '',
			schema: 6,
			fields: [
				{
					id: 'directions',
					label: 'Direction',
					required: true,
					help: '',
					definition: {
						kind: 'folder',
						canBeDisabled: false,
						fields: [
							{
								id: 'description',
								label: 'Scene',
								help: 'Describe the world and visual intent. Add timed changes on cues.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Str: '' },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'adjustable',
								label: 'What should be adjustable?',
								help: 'List any controls you know you need, such as background speed, shake or seat color. Other settings can stay editable too.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Str: '' },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'follow',
								label: 'Follow subject',
								help: 'Enter an object ID to bake tracking into the generated camera blocks. Leave blank for free framing.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Str: '' },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'seed',
								label: 'Seed',
								help: 'Repeatable procedural choices.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Int: 1 },
									constraints: {
										policy: 'Reject',
										range: { kind: 'uniform', min: 0, max: 2147483647 }
									}
								}
							},
							{
								id: 'layers',
								label: 'Layer granularity',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Enum: 'Groups' },
									constraints: {
										policy: 'Reject',
										enum_options: [
											{ variant_id: 'combined', label: 'Combined', value: { Enum: 'Combined' } },
											{
												variant_id: 'camera_and_scene',
												label: 'Camera and scene',
												value: { Enum: 'Camera and scene' }
											},
											{ variant_id: 'groups', label: 'Groups', value: { Enum: 'Groups' } },
											{ variant_id: 'objects', label: 'Objects', value: { Enum: 'Objects' } }
										]
									}
								}
							},
							{
								id: 'blocks',
								label: 'Block granularity',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Enum: 'Cues' },
									constraints: {
										policy: 'Reject',
										enum_options: [
											{
												variant_id: 'whole_animation',
												label: 'Whole animation',
												value: { Enum: 'Whole animation' }
											},
											{ variant_id: 'shots', label: 'Shots', value: { Enum: 'Shots' } },
											{ variant_id: 'cues', label: 'Cues', value: { Enum: 'Cues' } },
											{ variant_id: 'actions', label: 'Actions', value: { Enum: 'Actions' } }
										]
									}
								}
							},
							{
								id: 'allow_script',
								label: 'Custom JavaScript',
								help: 'Allow one generated script to build editable objects and motion in an isolated runtime. Playback uses only baked data.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Bool: false },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'visual_review',
								label: 'Visual review',
								help: 'Show Review frames to send a preview to the selected model only when you click it.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Bool: false },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'review_rounds',
								label: 'Review rounds',
								help: 'Maximum number of revision passes.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Int: 2 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 5 } }
								}
							}
						]
					}
				},
				{
					id: 'camera',
					label: 'Camera',
					required: true,
					help: '',
					definition: {
						kind: 'folder',
						canBeDisabled: false,
						fields: [
							{
								id: 'eye',
								label: 'Eye',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [4.6, 2.7, -7] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'target',
								label: 'Target',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [0, 0.9, 0] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'fov',
								label: 'Field of View',
								help: 'Base vertical angle in degrees. Override tracks supply the animated angle. Add tracks offset this angle.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 36 },
									constraints: {
										policy: 'ClampAdapt',
										range: { kind: 'uniform', min: 10, max: 130 }
									}
								}
							},
							{
								id: 'shake',
								label: 'Camera shake',
								help: 'Angular strength in degrees. Set to zero for a steady shot.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 5 } }
								}
							},
							{
								id: 'shake_speed',
								label: 'Shake speed',
								help: 'Base frequency in cycles per second.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 1.2 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0.1, max: 8 } }
								}
							},
							{
								id: 'shake_clock',
								label: 'Shake timing',
								help: 'Generated camera track. Progress, start in seconds and duration in seconds.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [0, 0, 0] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'roll',
								label: 'Roll',
								help: 'Degrees',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: -360, max: 360 } }
								}
							},
							{
								id: 'optics',
								label: 'Depth of Field',
								help: '',
								required: true,
								definition: {
									kind: 'folder',
									canBeDisabled: false,
									fields: [
										{
											id: 'enabled',
											label: 'Enable Depth of Field',
											help: 'Apply lens blur to the camera’s Color channel.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Bool: false },
												constraints: { policy: 'Reject' }
											}
										},
										{
											id: 'focus',
											label: 'Focus Distance',
											help: 'Distance in metres along the camera view. Use zero to focus on the camera target.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Float: 0 },
												constraints: {
													policy: 'ClampAdapt',
													range: { kind: 'uniform', min: 0, max: 2000 }
												}
											}
										},
										{
											id: 'aperture',
											label: 'Blur Amount',
											help: 'Controls how strongly objects in front of and behind the focus distance blur.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Float: 0.5 },
												constraints: {
													policy: 'ClampAdapt',
													range: { kind: 'uniform', min: 0, max: 1 }
												}
											}
										}
									]
								}
							}
						]
					}
				},
				{
					id: 'world',
					label: 'Environment',
					required: true,
					help: '',
					definition: {
						kind: 'folder',
						canBeDisabled: false,
						fields: [
							{
								id: 'sky',
								label: 'Sky',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Color: [0.07, 0.23, 0.46, 1] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'horizon',
								label: 'Horizon',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Color: [1, 0.7, 0.44, 1] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'floor',
								label: 'Ground',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Color: [0.13, 0.21, 0.24, 1] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'background_speed',
								label: 'Background speed (km/h)',
								help: 'Speed of Passing tracks at their original length. Set to zero to freeze the scenery.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 100 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 500 } }
								}
							},
							{
								id: 'grid',
								label: 'Grid opacity',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0.32 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 1 } }
								}
							},
							{
								id: 'sun',
								label: 'Sun direction',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [-0.65, 0.8, -0.36] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'sun_tint',
								label: 'Sun color',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Color: [1, 0.84, 0.62, 1] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'intensity',
								label: 'Intensity',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 1.25 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 10 } }
								}
							}
						]
					}
				},
				{
					id: 'render',
					label: 'Rendering',
					required: true,
					help: '',
					definition: {
						kind: 'folder',
						canBeDisabled: false,
						fields: [
							{
								id: 'style',
								label: 'Style',
								help: '0 Shaded, 1 Flat, 2 Wireframe.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Int: 0 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 2 } }
								}
							},
							{
								id: 'wire',
								label: 'Wire color',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Color: [0.95, 0.97, 1, 1] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'opacity',
								label: 'Wire opacity',
								help: 'Wire overlay for shaded and flat rendering.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 1 } }
								}
							},
							{
								id: 'width',
								label: 'Wire thickness',
								help: 'Pixels',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 1 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0.25, max: 6 } }
								}
							}
						]
					}
				},
				{
					id: 'depth',
					label: 'Depth mapping',
					required: true,
					help: '',
					definition: {
						kind: 'folder',
						canBeDisabled: false,
						fields: [
							{
								id: 'near',
								label: 'Near',
								help: 'Meters from camera.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 999 } }
								}
							},
							{
								id: 'far',
								label: 'Far',
								help: 'Meters from camera.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 32 },
									constraints: {
										policy: 'Reject',
										range: { kind: 'uniform', min: 0.01, max: 1000 }
									}
								}
							},
							{
								id: 'invert',
								label: 'Invert',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Bool: false },
									constraints: { policy: 'Reject' }
								}
							}
						]
					}
				},
				{
					id: 'baseline',
					label: 'Generation baseline',
					help: 'IDs from the last applied generation. Used to compare additions and removals.',
					required: true,
					definition: {
						kind: 'collection',
						minRows: 0,
						initialRows: 1,
						maxRows: 128,
						fields: [
							{
								id: 'identity',
								label: 'Original ID',
								required: true,
								help: 'Object name at generation time.',
								definition: {
									kind: 'parameter',
									default: { Str: 'subject' },
									constraints: { policy: 'Reject' }
								}
							}
						]
					}
				},
				{
					id: 'objects',
					label: 'Objects',
					required: true,
					help: '',
					definition: {
						kind: 'collection',
						minRows: 0,
						initialRows: 1,
						folderDepth: 2,
						rowCanBeDisabled: true,
						maxRows: 128,
						fields: [
							{
								id: 'key',
								label: 'Object ID',
								help: 'Stable name for tracks. Use a unique name.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Str: 'subject' },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'group',
								label: 'Group',
								help: 'Logical group for animation layers.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Str: 'scene' },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'shape',
								label: 'Shape',
								help: '0 Box, 1 Sphere, 2 Cylinder, 3 Cone, 4 Ring, 5 Terrain, 6 Pine, 7 Rock, 8 Cloud, 9 Bird, 10 Traveler, 11 Mesh, 12 Omni light, 13 Spot light, 14 Directional light.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Int: 1 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 14 } }
								}
							},
							{
								id: 'position',
								label: 'Position',
								help: 'Center in meters.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [0, 1, 0] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'rotation',
								label: 'Rotation',
								help: 'Euler angles in degrees.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [0, 0, 0] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'size',
								label: 'Size',
								help: 'Full dimensions in meters.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [2, 2, 2] },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0.01, max: 500 } }
								}
							},
							{
								id: 'color',
								label: 'Base color',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Color: [0.97, 0.19, 0.045, 1] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'power',
								label: 'Light intensity',
								help: 'Brightness at one metre for spot and omni lights. Directional intensity is constant.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 18 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 1000 } }
								}
							},
							{
								id: 'reach',
								label: 'Light range (m)',
								help: 'Spot and omni lights fade smoothly to zero at this distance.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 12 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0.1, max: 1000 } }
								}
							},
							{
								id: 'cone',
								label: 'Spot cone (degrees)',
								help: 'Full angle of the spotlight beam. Local +Z points along the beam.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 55 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 1, max: 175 } }
								}
							},
							{
								id: 'softness',
								label: 'Spot edge',
								help: 'Fraction of the cone angle used to feather the edge.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0.28 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 1 } }
								}
							},
							{
								id: 'roughness',
								label: 'Roughness',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0.34 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0.04, max: 1 } }
								}
							},
							{
								id: 'passing',
								label: 'Passing scenery',
								help: 'Track progress, source seconds and signed repeat length in metres along X. Zero length keeps this object stationary.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [0, 0, 0] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'cycle',
								label: 'Motion cycle',
								help: 'One full stride or wing beat per unit.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0 },
									constraints: {
										policy: 'Reject',
										range: { kind: 'uniform', min: -1000, max: 1000 }
									}
								}
							},
							{
								id: 'mesh',
								label: 'Mesh',
								help: 'Local vertices and triangle indices for Shape 11.',
								required: true,
								definition: {
									kind: 'folder',
									canBeDisabled: false,
									fields: [
										{
											id: 'vertex_0',
											label: 'Vertex 0',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'vertex_1',
											label: 'Vertex 1',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'vertex_2',
											label: 'Vertex 2',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'vertex_3',
											label: 'Vertex 3',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'vertex_4',
											label: 'Vertex 4',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'vertex_5',
											label: 'Vertex 5',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'vertex_6',
											label: 'Vertex 6',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'vertex_7',
											label: 'Vertex 7',
											help: 'Local XYZ, scaled by the object size.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: -0.5, max: 0.5 }
												}
											}
										},
										{
											id: 'face_0',
											label: 'Face 0',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										},
										{
											id: 'face_1',
											label: 'Face 1',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										},
										{
											id: 'face_2',
											label: 'Face 2',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										},
										{
											id: 'face_3',
											label: 'Face 3',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										},
										{
											id: 'face_4',
											label: 'Face 4',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										},
										{
											id: 'face_5',
											label: 'Face 5',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										},
										{
											id: 'face_6',
											label: 'Face 6',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										},
										{
											id: 'face_7',
											label: 'Face 7',
											help: 'Three vertex indices starting at zero. Repeat a vertex to hide the face.',
											required: true,
											definition: {
												kind: 'parameter',
												default: { Vec3: [0, 0, 0] },
												constraints: {
													policy: 'Reject',
													range: { kind: 'uniform', min: 0, max: 7 }
												}
											}
										}
									]
								}
							},
							{
								id: 'variant',
								label: 'Variation',
								help: 'Seed for the procedural model.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Int: 0 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 65535 } }
								}
							},
							{
								id: 'emission',
								label: 'Emission',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Float: 0 },
									constraints: { policy: 'Reject', range: { kind: 'uniform', min: 0, max: 10 } }
								}
							}
						]
					}
				}
			]
		},
		{
			id: 'studio.previs:cue',
			label: 'Direction',
			help: '',
			schema: 1,
			fields: [
				{
					id: 'scene',
					label: 'Scene',
					help: 'Set the environment or describe what changes at this cue.',
					required: true,
					definition: { kind: 'parameter', default: { Str: '' }, constraints: { policy: 'Reject' } }
				},
				{
					id: 'motion',
					label: 'Animation',
					help: 'Describe movement and actions.',
					required: true,
					definition: { kind: 'parameter', default: { Str: '' }, constraints: { policy: 'Reject' } }
				},
				{
					id: 'camera',
					label: 'Camera',
					help: 'Describe framing or a camera move.',
					required: true,
					definition: { kind: 'parameter', default: { Str: '' }, constraints: { policy: 'Reject' } }
				},
				{
					id: 'cut',
					label: 'Camera cut',
					help: 'Switch the camera immediately at this cue.',
					required: true,
					definition: {
						kind: 'parameter',
						default: { Bool: false },
						constraints: { policy: 'Reject' }
					}
				}
			]
		},
		{
			id: 'studio.previs:layer',
			label: 'Animation',
			help: '',
			schema: 1,
			fields: [
				{
					id: 'group',
					label: 'Object or group',
					help: 'Track group controlled by this layer.',
					required: true,
					definition: {
						kind: 'parameter',
						default: { Str: 'scene' },
						constraints: { policy: 'Reject' }
					}
				}
			]
		},
		{
			id: 'studio.previs:clip',
			label: 'Animation block',
			help: '',
			schema: 2,
			fields: [
				{
					id: 'tracks',
					label: 'Tracks',
					required: true,
					help: '',
					definition: {
						kind: 'collection',
						minRows: 1,
						maxRows: 128,
						fields: [
							{
								id: 'target',
								label: 'Target',
								help: 'Object ID or reserved camera or world target.',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Str: 'subject' },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'property',
								label: 'Property',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Enum: 'Position' },
									constraints: {
										policy: 'Reject',
										enum_options: [
											{ variant_id: 'position', label: 'Position', value: { Enum: 'Position' } },
											{
												variant_id: 'passing',
												label: 'Passing scenery',
												value: { Enum: 'Passing' }
											},
											{ variant_id: 'rotation', label: 'Rotation', value: { Enum: 'Rotation' } },
											{ variant_id: 'size', label: 'Size', value: { Enum: 'Size' } },
											{ variant_id: 'color', label: 'Color', value: { Enum: 'Color' } },
											{ variant_id: 'eye', label: 'Eye', value: { Enum: 'Eye' } },
											{ variant_id: 'target', label: 'Target', value: { Enum: 'Target' } },
											{ variant_id: 'fov', label: 'Field of View', value: { Enum: 'Fov' } },
											{
												variant_id: 'shake_clock',
												label: 'Shake timing',
												value: { Enum: 'Clock' }
											},
											{ variant_id: 'roll', label: 'Roll', value: { Enum: 'Roll' } },
											{ variant_id: 'sky', label: 'Sky', value: { Enum: 'Sky' } },
											{ variant_id: 'horizon', label: 'Horizon', value: { Enum: 'Horizon' } },
											{ variant_id: 'floor', label: 'Floor', value: { Enum: 'Floor' } },
											{ variant_id: 'tint', label: 'Tint', value: { Enum: 'Tint' } },
											{ variant_id: 'grid', label: 'Grid', value: { Enum: 'Grid' } },
											{ variant_id: 'cycle', label: 'Cycle', value: { Enum: 'Cycle' } },
											{ variant_id: 'sun', label: 'Sun', value: { Enum: 'Sun' } },
											{ variant_id: 'intensity', label: 'Intensity', value: { Enum: 'Intensity' } },
											{ variant_id: 'emission', label: 'Emission', value: { Enum: 'Emission' } },
											{ variant_id: 'power', label: 'Light intensity', value: { Enum: 'Power' } },
											{ variant_id: 'reach', label: 'Light range (m)', value: { Enum: 'Reach' } },
											{ variant_id: 'cone', label: 'Spot cone (degrees)', value: { Enum: 'Cone' } },
											{ variant_id: 'softness', label: 'Spot edge', value: { Enum: 'Softness' } },
											{ variant_id: 'roughness', label: 'Roughness', value: { Enum: 'Roughness' } }
										]
									}
								}
							},
							{
								id: 'from',
								label: 'From',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [0, 1, 0] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'to',
								label: 'To',
								help: '',
								required: true,
								definition: {
									kind: 'parameter',
									default: { Vec3: [1, 1, 0] },
									constraints: { policy: 'Reject' }
								}
							},
							{
								id: 'weight',
								label: 'Progress',
								required: true,
								help: '',
								definition: { kind: 'curve', enabled: true, canBeDisabled: false }
							},
							{
								id: 'scalar_from',
								label: 'From',
								help: '',
								required: false,
								compatibleAddition: true,
								definition: scalarEndpoint
							},
							{
								id: 'scalar_to',
								label: 'To',
								help: '',
								required: false,
								compatibleAddition: true,
								definition: scalarEndpoint
							},
							{
								id: 'color_from',
								label: 'From',
								help: '',
								required: false,
								compatibleAddition: true,
								definition: colorEndpoint
							},
							{
								id: 'color_to',
								label: 'To',
								help: '',
								required: false,
								compatibleAddition: true,
								definition: colorEndpoint
							},
							{
								id: 'blend',
								label: 'Blend',
								help: 'Override uses the From and To values directly. Add treats them as offsets from the original value.',
								required: false,
								compatibleAddition: true,
								definition: {
									kind: 'parameter',
									default: { Enum: 'Override' },
									constraints: {
										policy: 'Reject',
										enum_options: [
											{ variant_id: 'override', label: 'Override', value: { Enum: 'Override' } },
											{ variant_id: 'add', label: 'Add', value: { Enum: 'Add' } }
										]
									}
								}
							}
						]
					}
				}
			]
		}
	],
	contributes: [
		{
			id: 'source',
			contract: 'mapgyver.media.source',
			major: 1,
			kind: 'contribute',
			data: {
				label: 'Previs',
				category: 'generators',
				icon: 'media',
				settings,
				renderer: 'draw',
				output: 'triangles',
				editor: 'stage',
				generation: {
					referenceImages: true,
					frameGuides: true,
					cueTitles: true,
					focus: {
						service: focusKey,
						baseline: { collection: ['baseline'], key: 'identity' },
						collection: ['objects'],
						key: 'key',
						group: 'group',
						context: ['shape'],
						fields: focusFields,
						tracks: { target: 'target', property: 'property', fields: ['from', 'to'] }
					},
					service: key,
					frameSize: true,
					settings: [
						['directions', 'description'],
						['directions', 'adjustable'],
						['directions', 'follow'],
						['directions', 'seed'],
						['directions', 'visual_review'],
						['directions', 'review_rounds'],
						['directions', 'allow_script'],
						['world', 'background_speed'],
						['camera', 'shake'],
						['camera', 'shake_speed'],
						['camera', 'roll']
					],
					cueFields: [['scene'], ['motion'], ['camera'], ['cut']]
				},
				clipLayout: {
					layers: ['directions', 'layers'],
					blocks: ['directions', 'blocks'],
					target: ['target'],
					lookup: { collection: ['objects'], key: ['key'], group: ['group'] },
					marker: ['cut'],
					layerModes: [
						{ value: 'Combined', by: 'all', label: 'Animation' },
						{ value: 'Camera and scene', by: 'partition', separate: 'camera', label: 'Scene' },
						{ value: 'Groups', by: 'lookup' },
						{ value: 'Objects', by: 'target' }
					],
					blockModes: [
						{ value: 'Whole animation', by: 'all' },
						{ value: 'Shots', by: 'markers' },
						{ value: 'Cues', by: 'cues' },
						{ value: 'Actions', by: 'source' }
					]
				},
				timeline: {
					cue: 'studio.previs:cue',
					layer: 'studio.previs:layer',
					clip: 'studio.previs:clip',
					tracks: 'tracks'
				},
				geometry: {
					animation: {
						target: ['target'],
						property: ['property'],
						from: ['from'],
						to: ['to'],
						progress: ['weight'],
						blend: ['blend'],
						rowKey: ['key'],
						outputs: [
							{ target: 'camera', property: 'Eye', path: ['camera', 'eye'], mode: 'linear' },
							{ target: 'camera', property: 'Target', path: ['camera', 'target'], mode: 'linear' },
							{
								target: 'camera',
								property: 'Fov',
								path: ['camera', 'fov'],
								mode: 'linear',
								endpoints: scalarEndpoints
							},
							{
								target: 'camera',
								property: 'Clock',
								path: ['camera', 'shake_clock'],
								mode: 'linear'
							},
							{
								target: 'camera',
								property: 'Roll',
								path: ['camera', 'roll'],
								mode: 'linear',
								endpoints: scalarEndpoints
							},
							{
								target: 'world',
								property: 'Sky',
								path: ['world', 'sky'],
								mode: 'linear',
								endpoints: colorEndpoints
							},
							{
								target: 'world',
								property: 'Horizon',
								path: ['world', 'horizon'],
								mode: 'linear',
								endpoints: colorEndpoints
							},
							{
								target: 'world',
								property: 'Floor',
								path: ['world', 'floor'],
								mode: 'linear',
								endpoints: colorEndpoints
							},
							{
								target: 'world',
								property: 'Tint',
								path: ['world', 'sun_tint'],
								mode: 'linear',
								endpoints: colorEndpoints
							},
							{
								target: 'world',
								property: 'Grid',
								path: ['world', 'grid'],
								mode: 'linear',
								endpoints: scalarEndpoints
							},
							{ property: 'Cycle', path: ['cycle'], mode: 'linear', endpoints: scalarEndpoints },
							{ property: 'Passing', path: ['passing'], mode: 'linear' },
							{ target: 'world', property: 'Sun', path: ['world', 'sun'], mode: 'linear' },
							{
								target: 'world',
								property: 'Intensity',
								path: ['world', 'intensity'],
								mode: 'linear',
								endpoints: scalarEndpoints
							},
							{ property: 'Position', path: ['position'], mode: 'linear' },
							{ property: 'Rotation', path: ['rotation'], mode: 'rotation' },
							{ property: 'Size', path: ['size'], mode: 'linear' },
							{ property: 'Color', path: ['color'], mode: 'linear', endpoints: colorEndpoints },
							{
								property: 'Emission',
								path: ['emission'],
								mode: 'linear',
								endpoints: scalarEndpoints
							},
							{ property: 'Power', path: ['power'], mode: 'linear', endpoints: scalarEndpoints },
							{ property: 'Reach', path: ['reach'], mode: 'linear', endpoints: scalarEndpoints },
							{ property: 'Cone', path: ['cone'], mode: 'linear', endpoints: scalarEndpoints },
							{
								property: 'Softness',
								path: ['softness'],
								mode: 'linear',
								endpoints: scalarEndpoints
							},
							{
								property: 'Roughness',
								path: ['roughness'],
								mode: 'linear',
								endpoints: scalarEndpoints
							}
						]
					},
					views: [
						{
							id: 'color',
							label: 'Color',
							enabled: true,
							resolveWhen: ['camera', 'optics', 'enabled']
						},
						{ id: 'depth', label: 'Depth', enabled: false }
					],
					uniforms: [
						['camera', 'eye'],
						['camera', 'target'],
						['camera', 'fov'],
						['camera', 'roll'],
						['world', 'sky'],
						['world', 'horizon'],
						['world', 'floor'],
						['world', 'grid'],
						['world', 'sun'],
						['world', 'sun_tint'],
						['world', 'intensity'],
						['render', 'style'],
						['render', 'wire'],
						['render', 'opacity'],
						['render', 'width'],
						['depth', 'near'],
						['depth', 'far'],
						['depth', 'invert'],
						['camera', 'shake'],
						['camera', 'shake_speed'],
						['camera', 'shake_clock'],
						['world', 'background_speed'],
						['camera', 'optics', 'focus'],
						['camera', 'optics', 'aperture']
					],
					collection: ['objects'],
					drawEmpty: true,
					fields: [
						['shape'],
						['position'],
						['rotation'],
						['size'],
						['color'],
						['roughness'],
						['emission'],
						['cycle'],
						['variant'],
						['mesh', 'vertex_0'],
						['mesh', 'vertex_1'],
						['mesh', 'vertex_2'],
						['mesh', 'vertex_3'],
						['mesh', 'vertex_4'],
						['mesh', 'vertex_5'],
						['mesh', 'vertex_6'],
						['mesh', 'vertex_7'],
						['mesh', 'face_0'],
						['mesh', 'face_1'],
						['mesh', 'face_2'],
						['mesh', 'face_3'],
						['mesh', 'face_4'],
						['mesh', 'face_5'],
						['mesh', 'face_6'],
						['mesh', 'face_7'],
						['passing'],
						['power'],
						['reach'],
						['cone'],
						['softness']
					],
					instancesPerRow: 2,
					spatial: {
						items: {
							key: 'key',
							minimum: 0,
							presets: [
								{
									id: 'cube',
									label: 'Cube',
									folders: ['Props', 'Primitives'],
									values: [
										{ field: 'shape', value: { Int: 0 } },
										{ field: 'group', value: { Str: 'props' } }
									]
								},
								{
									id: 'sphere',
									label: 'Sphere',
									folders: ['Props', 'Primitives'],
									values: [
										{ field: 'shape', value: { Int: 1 } },
										{ field: 'group', value: { Str: 'props' } }
									]
								},
								{
									id: 'cylinder',
									label: 'Cylinder',
									folders: ['Props', 'Primitives'],
									values: [
										{ field: 'shape', value: { Int: 2 } },
										{ field: 'group', value: { Str: 'props' } }
									]
								},
								{
									id: 'cone',
									label: 'Cone',
									folders: ['Props', 'Primitives'],
									values: [
										{ field: 'shape', value: { Int: 3 } },
										{ field: 'group', value: { Str: 'props' } }
									]
								},
								{
									id: 'ring',
									label: 'Ring',
									folders: ['Props', 'Primitives'],
									values: [
										{ field: 'shape', value: { Int: 4 } },
										{ field: 'group', value: { Str: 'props' } }
									]
								},
								{
									id: 'omni',
									label: 'Omni light',
									folders: ['Lighting'],
									values: [
										{ field: 'shape', value: { Int: 12 } },
										{ field: 'group', value: { Str: 'lights' } },
										{ field: 'position', value: { Vec3: [0, 4, -3] } },
										{ field: 'rotation', value: { Vec3: [0, 0, 0] } },
										{ field: 'size', value: { Vec3: [0.35, 0.35, 0.35] } },
										{ field: 'color', value: { Color: [1, 0.9, 0.75, 1] } },
										{ field: 'power', value: { Float: 24 } }
									]
								},
								{
									id: 'spot',
									label: 'Spot light',
									folders: ['Lighting'],
									values: [
										{ field: 'shape', value: { Int: 13 } },
										{ field: 'group', value: { Str: 'lights' } },
										{ field: 'position', value: { Vec3: [0, 4, -3] } },
										{ field: 'rotation', value: { Vec3: [-53, 0, 0] } },
										{ field: 'size', value: { Vec3: [0.35, 0.35, 0.35] } },
										{ field: 'color', value: { Color: [1, 0.9, 0.75, 1] } },
										{ field: 'power', value: { Float: 36 } }
									]
								},
								{
									id: 'directional',
									label: 'Directional light',
									folders: ['Lighting'],
									values: [
										{ field: 'shape', value: { Int: 14 } },
										{ field: 'group', value: { Str: 'lights' } },
										{ field: 'position', value: { Vec3: [0, 4, -3] } },
										{ field: 'rotation', value: { Vec3: [-53, 0, 0] } },
										{ field: 'size', value: { Vec3: [0.35, 0.35, 0.35] } },
										{ field: 'color', value: { Color: [1, 0.9, 0.75, 1] } },
										{ field: 'power', value: { Float: 1 } }
									]
								},
								{
									id: 'terrain',
									label: 'Terrain',
									folders: ['Environment', 'Landscape'],
									values: [
										{ field: 'shape', value: { Int: 5 } },
										{ field: 'group', value: { Str: 'environment' } }
									]
								},
								{
									id: 'pine',
									label: 'Pine',
									folders: ['Environment', 'Vegetation'],
									values: [
										{ field: 'shape', value: { Int: 6 } },
										{ field: 'group', value: { Str: 'environment' } }
									]
								},
								{
									id: 'rock',
									label: 'Rock',
									folders: ['Environment', 'Landscape'],
									values: [
										{ field: 'shape', value: { Int: 7 } },
										{ field: 'group', value: { Str: 'environment' } }
									]
								},
								{
									id: 'cloud',
									label: 'Cloud',
									folders: ['Environment', 'Sky'],
									values: [
										{ field: 'shape', value: { Int: 8 } },
										{ field: 'group', value: { Str: 'environment' } }
									]
								},
								{
									id: 'bird',
									label: 'Bird',
									folders: ['Actors', 'Birds'],
									values: [
										{ field: 'shape', value: { Int: 9 } },
										{ field: 'group', value: { Str: 'actors' } }
									]
								},
								{
									id: 'traveler',
									label: 'Traveler',
									folders: ['Actors', 'Characters'],
									values: [
										{ field: 'shape', value: { Int: 10 } },
										{ field: 'group', value: { Str: 'actors' } }
									]
								}
							]
						},
						objects: [
							{ path: ['objects'], position: ['position'], rotation: ['rotation'], scale: ['size'] }
						],
						camera: {
							path: ['camera'],
							eye: ['eye'],
							target: ['target'],
							fov: ['fov'],
							roll: ['roll']
						}
					}
				}
			}
		},
		{
			id: 'draw',
			contract: 'golden.video.triangles',
			major: 1,
			kind: 'contribute',
			execution: 'video',
			permissions: [gpu],
			data: { program: 'stage.json' }
		}
	],
	activate(ctx) {
		ctx.services.bind('focus-prepare', focusPrompt);
		ctx.services.bind('frame-guides', frameGuides);
		ctx.services.bind('focus-finish', (value) => value);
		ctx.services.bind('focus-compose', validateFocus);
		ctx.services.bind('prepare', (brief) => prepareScript(brief));
		ctx.services.bind('finish', (proposal) => ({
			proposal,
			issues: proposal.script ? [] : problems(proposal)
		}));
		// Normalize only after Golden has decoded the three-field provider response.
		ctx.services.bind('finish-structured', (value) => ({
			proposal: { ...value, script: '' },
			issues: problems(value)
		}));
		ctx.services.bind('sample-generation', (input) => ({
			settings: organize(sampleScript(input).settings)
		}));
		ctx.services.bind('compose-generation', async (input, { scripts }) => {
			const draft = await composeScript(input, scripts);
			const allowImageReview = input.request.visual_review === true;
			if ('settings' in draft && draft.settings)
				return {
					...draft,
					settings: {
						...organize(draft.settings),
						baseline: {
							collection: draft.settings.objects.collection.map((row) => ({ identity: row.key }))
						}
					},
					allowImageReview
				};
			return { ...draft, settings: undefined, allowImageReview };
		});
	}
});
