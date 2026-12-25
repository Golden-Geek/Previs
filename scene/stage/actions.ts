import type { Proposal } from '../changes.ts';
import { compile } from '../compile.ts';
import type { Cost } from '../cost.ts';
import { invocation, localId } from '../identity.ts';
import type { LocalRow, Plan, Vec3 } from '../types.ts';
import { arrange, arrangementTools } from './arrange.ts';
import { detachGenerators, detachTool } from './assembly-origins.ts';
import type { SceneCapture } from './capture.ts';
import { construction, constructionTools, maxSpans } from './construction.ts';
import { geometry, material, surface, transform, zero } from './parts.ts';
import { readScene } from './read-scene.ts';
import { socketAction, socketTools } from './sockets.ts';

const limits: Cost = {
	inputBytes: 32768,
	outputBytes: 65536,
	transforms: 2 * maxSpans,
	drawables: 2 * maxSpans - 1,
	components: 2 * maxSpans + 2,
	depth: 4,
	instances: maxSpans,
	geometryBytes: 0,
	lights: 0,
	tracks: 0,
	keys: 0,
	samples: maxSpans,
	nodes: 64,
	links: 80,
	changes: 512
};

export default function render() {
	return 'Add a box, then edit its Shape under Geometry, Dimensions under Surfaces, and Color under Materials. Select siblings in the 3D Editor for arrangement and construction. Sweep uses the selected pivots in order. To repeat a surface, select the prototype first, then two or more placement pivots. To attach a part, select a socket frame first, then the part.';
}

function box(entity: string, label: string, dimensions: Vec3): LocalRow[] {
	return [
		geometry('geometry', label + ' geometry', { kind: 'box' }, dimensions),
		material('material', label + ' material'),
		surface('surface', label + ' surface', {
			entity: localId(entity),
			geometry: localId('geometry'),
			material: localId('material'),
			dimensions
		})
	];
}

function authorRows(id: string): LocalRow[] {
	switch (id) {
		case 'add-transform':
			return [transform('root', 'Transform')];
		case 'add-box':
			return [transform('root', 'Box'), ...box('root', 'Box', [1, 1, 1])];
		case 'add-hinge':
			return [
				transform('root', 'Hinge'),
				transform('panel', 'Panel', { parent: localId('root'), pivot: [-1, 0, 0] }),
				...box('panel', 'Panel', [2, 1.2, 0.12]),
				{
					id: localId('hinge'),
					kind: 'joint',
					label: 'Panel hinge',
					enabled: true,
					owner: localId('root'),
					child: localId('panel'),
					position: zero,
					rotation: zero,
					axis: [0, 1, 0],
					minDeg: -180,
					maxDeg: 180
				},
				{
					id: localId('tip'),
					kind: 'socket',
					label: 'Panel tip',
					enabled: true,
					owner: localId('panel'),
					position: [1, 0, 0],
					rotation: zero
				},
				{
					id: localId('scale'),
					kind: 'control',
					label: 'Hinge scale',
					enabled: true,
					input: { kind: 'number', unit: 'scalar', min: 0.01, max: 100, value: 1 },
					binding: { mode: 'live', target: localId('root'), property: localId('scale') }
				}
			];
		default:
			throw Error('Unknown scene tool.');
	}
}

export function action({
	id,
	input
}: {
	readonly id: string;
	readonly input: SceneCapture;
}): Proposal {
	const scene = readScene(input);
	if (id === detachTool.id) return detachGenerators(scene, input.selected ?? []);
	const arrangement = arrangementTools.find((tool) => tool.id === id);
	if (arrangement) return arrange(arrangement, scene, input.selected ?? []);
	const { reader, basis, invocations, occupied } = scene;
	let sequence = 1;
	while (invocations.has('manual' + sequence)) sequence++;
	const placement = invocation('manual' + sequence);
	const socket = socketTools.find((tool) => tool.id === id);
	if (socket || id === 'socket-from-record')
		return socketAction(socket?.id ?? 'socket-from-record', scene, input.selected ?? [], placement);
	const tool = constructionTools.find((entry) => entry.id === id);
	const { rows, links } = tool
		? construction(tool, scene, input.selected ?? [], placement)
		: { rows: authorRows(id), links: undefined };
	const plan: Plan = {
		scope: 'add',
		...basis,
		placements: [{ invocation: placement, fragment: { kind: 'fragment', rows } }]
	};
	const { proposal } = compile(
		plan,
		{
			settings: reader.settings,
			staticInsertion: { ...basis, invocations, ...(links?.size ? { links } : {}) },
			cues: new Map(),
			clips: new Map(),
			occupied
		},
		limits
	);
	return proposal;
}
