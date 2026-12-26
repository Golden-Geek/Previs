import { planPermission, planRecipePicker, planService } from '../planning.ts';
import {
	backgroundKinds,
	capacity,
	geometryShapes,
	metersPerUnitDefault,
	namespace,
	optics,
	settingsType,
	types
} from './authored.mjs';
import { arrangementTools } from './arrange.ts';
import { detachTool } from './assembly-origins.ts';
import { motionTools } from './animate.ts';
import { cameraTools } from './camera.ts';
import { constructionTools } from './construction.ts';
import { clipMeters, framingDefaults } from './framing.ts';
import { reviewedAuthor, reviewedRebuild, reviewedScope } from './reviewed-tool-wire.mjs';
import { socketTools } from './sockets.ts';
import { worldTools } from './world.ts';

const camera = {
	eye: ['camera', 'eye'],
	target: ['camera', 'target'],
	fov: ['camera', 'fov'],
	focus: ['camera', 'focus_m'],
	eyeParent: ['camera', 'eye_parent'],
	targetParent: ['camera', 'target_parent'],
	targetBounds: ['camera', 'target_bounds']
};
const uniforms = [
	['eye', camera.eye],
	['aim', camera.target],
	['fov', camera.fov],
	['backgroundEnabled', ['world', 'background', 'enabled']],
	['sky', ['world', 'background', 'top']],
	['backgroundBottom', ['world', 'background', 'bottom']],
	['groundEnabled', ['world', 'ground', 'enabled']],
	['groundHeight', ['world', 'ground', 'height']],
	['groundColor', ['world', 'ground', 'color']],
	['gridEnabled', ['world', 'grid', 'enabled']],
	['gridSpacing', ['world', 'grid', 'spacing']],
	['horizonEnabled', ['world', 'horizon']],
	['fogEnabled', ['world', 'fog', 'enabled']],
	['fogDensity', ['world', 'fog', 'density']],
	['fogColor', ['world', 'fog', 'color']],
	['lightingEnabled', ['world', 'lighting', 'enabled']],
	['ambient', ['world', 'lighting', 'ambient']],
	['lightIntensity', ['world', 'lighting', 'intensity']],
	['shadowsEnabled', ['world', 'shadows']]
];
const geometryField = (field) => ({
	path: [field],
	through: { collection: ['geometries'], link: ['geometry'] }
});
const uniformChoices = [
	['backgroundKind', { path: ['world', 'background', 'kind'], keys: backgroundKinds }]
];
const optionalUniforms = [
	[
		'metersPerUnit',
		{ path: ['world', 'meters_per_unit'], fallback: [metersPerUnitDefault, 0, 0, 0] }
	],
	['focusDistance', { path: camera.focus, fallback: [framingDefaults.focus, 0, 0, 0] }],
	['defocusAmount', { path: ['camera', 'optics_amount'], fallback: [optics.amount, 0, 0, 0] }]
];
const uniformNames = [...uniforms, ...uniformChoices, ...optionalUniforms].map(([name]) => name);
const rasterInputs = [['world', 'background', 'image']];
const columns = [
	['origin', { kind: 'world-position' }],
	['orientation', { kind: 'world-rotation' }],
	['scale', { kind: 'world-scale' }],
	['center', { kind: 'bounds-center' }],
	['size', { kind: 'bounds-size' }],
	[
		'color',
		{
			kind: 'surface-field',
			field: { path: ['color'], through: { collection: ['materials'], link: ['material'] } },
			fallback: ['draw', 'color']
		}
	],
	['shape', { kind: 'surface-choice', field: geometryField('shape'), keys: geometryShapes }],
	['radius', { kind: 'surface-field', field: geometryField('radius') }],
	['thickness', { kind: 'surface-field', field: geometryField('thickness') }],
	['castsShadow', { kind: 'surface-field', field: { path: ['casts_shadow'] } }]
];
const draws = ['surface', 'shadow'];
const registers = ['extent', 'procedure', 'projectionEye', 'right', 'up', 'forward', 'view'];
const procedureRegisters = 2;
const parameters = registers.length - procedureRegisters + uniformNames.length;
const views = [
	{ id: 'depth', label: 'Depth', enabled: true },
	{
		id: 'color',
		label: 'Color',
		enabled: true,
		resolveWhen: ['camera', 'optics_enabled'],
		resolveFallback: optics.enabled
	}
];
const radialSegments = 16;
const hemisphereSteps = 4;
const roundFaceSteps = 4;
const quadVertices = 6;
const backgroundVertices = 3;
const environmentVertices = backgroundVertices + quadVertices;
const bindings = { frame: 0, pool: 1, parts: 2, rows: 3, resolve: 19, backgroundImage: 20 };

export const triangleProgram = {
	shader: 'scene.wgsl',
	capacity: capacity * draws.length,
	stride: columns.length * 16,
	vertices:
		environmentVertices +
		Math.max(radialSegments * (2 * hemisphereSteps + 1), 6 * roundFaceSteps ** 2) * quadVertices,
	parameters,
	inputs: 1,
	rasterInputs: rasterInputs.length,
	resolve: views.some(({ resolveWhen }) => resolveWhen)
};

export function shaderLayout(source) {
	const constants = new Map([
		['frameLanes', parameters + procedureRegisters],
		['instancesPerRow', draws.length],
		['backgroundVertices', backgroundVertices],
		['environmentVertices', environmentVertices],
		['radialSegments', radialSegments],
		['hemisphereSteps', hemisphereSteps],
		['roundFaceSteps', roundFaceSteps],
		['nearMeters', clipMeters.near],
		['farMeters', clipMeters.far],
		...geometryShapes.map((name, index) => ['shape_' + name, index + 1]),
		...backgroundKinds.map((name, index) => ['background_' + name, index + 1]),
		...uniformNames.map((name, index) => ['uniform_' + name, registers.length + index]),
		...registers.map((name, index) => ['register_' + name, index]),
		...views.map(({ id }, index) => ['view_' + id, index]),
		...draws.map((name, index) => ['draw_' + name, index]),
		...Object.entries(bindings).map(([name, index]) => ['binding_' + name, index]),
		['partFields', columns.map(([name]) => `    ${name}: vec4f,`).join('\n')],
		[
			'partEncoder',
			columns
				.map((_, index) => `        textureLoad(entities, vec2i(${index}, row), 0)`)
				.join(',\n')
		]
	]);
	return source.replace(/\{\{(\w+)\}\}/g, (_, name) => {
		const value = constants.get(name);
		if (value === undefined) throw Error('Unknown scene shader binding ' + name);
		return String(value);
	});
}

const output = (role, property, path, mode, scalar = false) => ({
	role,
	property,
	path,
	mode,
	from: [scalar ? 'from_number' : 'from_vector'],
	to: [scalar ? 'to_number' : 'to_vector']
});

const gpu = { kind: 'gpu', scope: 'triangles' };
const tool = 'scene-tools';
const animationView = 'animate';
const worldView = 'world';
const cameraView = 'frame';
const tools = [
	detachTool,
	{ id: 'add-transform', label: 'Add transform' },
	{ id: 'add-box', label: 'Add box' },
	{ id: 'add-hinge', label: 'Add linked hinge' },
	...constructionTools,
	...arrangementTools.map(({ id, label }) => ({ id, label })),
	...socketTools
];
export const definition = {
	id: namespace,
	name: 'Previs Scene',
	version: '0.30.0-alpha.25',
	description:
		'Build editable assemblies with local transforms, typed motion and a shared inspection view.',
	presentation: {
		author: 'MapGyver',
		summary: 'Author local transforms, assembly links and timeline motion.',
		tags: ['Previsualization', '3D', 'Animation'],
		icon: 'assets/icon.png'
	},
	assets: ['assets/icon.png', 'scene.wgsl', 'scene.json', 'sdk/arguments.ts', 'sdk/README.md'],
	requires: [
		{ id: 'mapgyver.media.source', major: 2, minMinor: 22 },
		{ id: 'golden.video.triangles', major: 1, minMinor: 2 }
	],
	permissions: [
		{ ...gpu, required: true },
		{ kind: 'service', scope: reviewedScope, required: false },
		{ kind: 'service', scope: planPermission, required: false },
		{ kind: 'aiGeneration', scope: planPermission, required: false },
		...[tool, animationView, worldView, cameraView].flatMap((scope) =>
			['projectRead', 'command', 'projectWrite'].map((kind) => ({
				kind,
				scope,
				required: false
			}))
		)
	],
	usesServices: [
		{
			owner: namespace,
			key: reviewedAuthor,
			methods: ['provider-menu', 'preflight', 'compose', 'inspect-draft']
		},
		{ owner: namespace, key: reviewedRebuild, methods: ['rebuild-menu', 'preflight', 'rebuild'] },
		{
			owner: namespace,
			key: planService,
			methods: [
				'preflight',
				'prepare',
				'finish',
				'finish-repair',
				'compose-generation',
				'inspect-generation',
				'refine-generation'
			]
		},
		{
			owner: namespace,
			key: planRecipePicker,
			methods: ['recipe-menu', 'preflight', 'choose-recipe']
		}
	],
	authoredTypes: types,
	views: [
		{
			id: 'scene',
			label: '3D Editor',
			target: settingsType,
			module: 'ui/guide.js',
			category: '3D'
		},
		{ id: tool, label: 'Scene tools', target: settingsType, module: 'ui/tools.js' },
		{ id: animationView, label: 'Animate', target: settingsType, module: 'ui/animate.js' },
		{ id: worldView, label: 'World', target: settingsType, module: 'ui/world.js' },
		{ id: cameraView, label: 'Frame', target: settingsType, module: 'ui/camera.js' }
	],
	ui: [
		{ entry: 'stage/guide.ts', path: 'ui/guide.js' },
		{ entry: 'stage/actions.ts', path: 'ui/tools.js' },
		{ entry: 'stage/animate.ts', path: 'ui/animate.js' },
		{ entry: 'stage/world.ts', path: 'ui/world.js' },
		{ entry: 'stage/camera.ts', path: 'ui/camera.js' }
	],
	contributes: [
		{
			id: 'source',
			contract: 'mapgyver.media.source',
			major: 2,
			kind: 'contribute',
			data: {
				label: 'Previs Scene',
				category: 'generators',
				icon: 'media',
				settings: settingsType,
				output: 'triangles',
				renderer: 'draw',
				editor: 'scene',
				timeline: {
					cue: namespace + ':scene-cue',
					layer: namespace + ':scene-layer',
					clip: namespace + ':scene-clip',
					tracks: 'tracks'
				},
				generation: {
					service: planService,
					settings: [
						...[
							'brief',
							'scope',
							'planning',
							'subjects',
							'parts',
							'instances',
							'still',
							'editable',
							'exclusions',
							'capabilities'
						].map((alias) => ({ alias, path: ['generation', alias] })),
						{ alias: 'cameraGoal', path: ['generation', 'camera_goal'] }
					],
					cueFields: [],
					cueTitles: true,
					frameSize: true,
					outlines: true,
					inspection: true,
					repairs: true
				},
				geometry: {
					views,
					reviewView: 'color',
					collection: ['entities'],
					duplicateKeys: { row: ['key'], track: ['key'] },
					duplicateRows: [
						{ collection: ['surfaces'], owner: ['entity'], key: ['key'] },
						{ collection: ['lights'], owner: ['entity'], key: ['key'] },
						{ collection: ['sockets'], owner: ['owner'], key: ['key'] },
						{ collection: ['joints'], owner: ['owner'], key: ['key'] },
						{ collection: ['controls'], owner: ['target'], key: ['key'] },
						{ collection: ['cameras'], owner: ['rig'], key: ['key'] }
					],
					duplicateIndex: {
						collection: ['origins'],
						key: ['key'],
						parent: ['parent'],
						rowLink: ['origin'],
						entries: ['outputs'],
						entryTarget: ['member'],
						entryKey: ['key'],
						exclusions: { collection: ['removed'], key: ['key'] }
					},
					spatial: {
						parent: ['parent'],
						position: ['position'],
						rotation: ['rotation'],
						pivot: ['pivot'],
						scale: ['scale'],
						boundsCenter: ['draw', 'center'],
						boundsSize: ['draw', 'size'],
						drawable: ['draw', 'enabled']
					},
					surface: {
						collection: ['surfaces'],
						owner: ['entity'],
						visible: ['visible'],
						boundsCenter: geometryField('center'),
						boundsSize: { path: ['dimensions'] }
					},
					camera,
					animation: {
						role: ['role'],
						target: ['target'],
						property: ['property'],
						progress: ['progress'],
						blend: ['blend'],
						outputs: [
							output('row', 'rotation', ['rotation'], 'angular'),
							output('row', 'position', ['position'], 'linear'),
							output('row', 'pivot', ['pivot'], 'linear'),
							output('row', 'scale', ['scale'], 'linear', true),
							output('camera', 'eye', camera.eye, 'linear'),
							output('camera', 'target', camera.target, 'linear'),
							output('camera', 'fov_y_deg', camera.fov, 'linear', true),
							output('camera', 'focus', camera.focus, 'linear', true)
						]
					},
					uniforms: uniforms.map(([, path]) => path),
					uniformChoices: uniformChoices.map(([, binding]) => binding),
					optionalUniforms: optionalUniforms.map(([, binding]) => binding),
					rasterInputs,
					columns: columns.map(([, spec]) => spec),
					instancesPerRow: draws.length,
					drawEmpty: true
				},
				proposals: {
					roots: ['settings', 'cue', 'layer', 'clip'],
					operations: ['create', 'set', 'reference', 'move', 'enable', 'delete', 'rename', 'bind'],
					reviewMetadata: true,
					timelineAppend: true,
					tools: [
						{
							id: 'choose-generation-recipe',
							label: 'Choose recipe for generation',
							view: tool,
							reviewedService: {
								key: planRecipePicker,
								action: 'choose-recipe',
								menu: 'recipe-menu'
							}
						},
						{
							id: 'rebuild-generator',
							label: 'Rebuild generated assembly',
							view: tool,
							reviewedService: { key: reviewedRebuild, action: 'rebuild', menu: 'rebuild-menu' }
						},
						{
							id: 'compose-providers',
							label: 'Compose with providers',
							view: tool,
							reviewedService: {
								key: reviewedAuthor,
								action: 'compose',
								menu: 'provider-menu',
								inspection: { method: 'inspect-draft', poseSamples: { count: 4, spanSeconds: 2 } }
							}
						},
						...tools.map((entry) => ({ ...entry, view: tool })),
						...motionTools.map(({ id, label }) => ({ id, label, view: animationView })),
						...worldTools.map((entry) => ({ ...entry, view: worldView })),
						...cameraTools.map((entry) => ({ ...entry, view: cameraView }))
					]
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
			data: { program: 'scene.json' }
		}
	]
};
