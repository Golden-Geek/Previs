import type { Proposal } from '../changes.ts';
import { compile } from '../compile.ts';
import type { Cost } from '../cost.ts';
import { invocation, localId } from '../identity.ts';
import type { LocalRow, Plan, Vec3 } from '../types.ts';
import { arrange, arrangementTools } from './arrange.ts';
import type { SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';
import { socketAction, socketTools } from './sockets.ts';

const limits: Cost = {
	inputBytes: 16384,
	outputBytes: 16384,
	transforms: 3,
	drawables: 2,
	components: 6,
	depth: 4,
	instances: 2,
	geometryBytes: 0,
	lights: 0,
	tracks: 0,
	keys: 0,
	samples: 0,
	nodes: 32,
	links: 32,
	changes: 256
};
const zero: Vec3 = [0, 0, 0];

export default function render() {
	return 'Add a box, then edit its Shape under Geometry, Dimensions under Surfaces, and Color under Materials. Select siblings in the 3D Editor to arrange their pivots in the parent’s local axes. Align and mirror use the first selected pivot. To attach a part, select a socket frame first, then the part.';
}

const entity = (id: string, label: string, parent?: string, pivot = zero): LocalRow => ({
	id: localId(id),
	kind: 'entity',
	label,
	enabled: true,
	position: zero,
	rotation: zero,
	pivot,
	scale: 1,
	...(parent ? { parent: localId(parent) } : {})
});

function box(entity: string, label: string, dimensions: Vec3): LocalRow[] {
	const geometry = localId('geometry');
	const material = localId('material');
	return [
		{
			id: geometry,
			kind: 'geometry',
			label: label + ' geometry',
			enabled: true,
			shape: { kind: 'box' },
			bounds: { center: zero, size: dimensions }
		},
		{
			id: material,
			kind: 'material',
			label: label + ' material',
			enabled: true,
			color: [0.75, 0.53, 0.27, 1],
			roughness: 0.5,
			emission: 0
		},
		{
			id: localId('surface'),
			kind: 'surface',
			label: label + ' surface',
			enabled: true,
			entity: localId(entity),
			geometry,
			material,
			dimensions,
			visible: true,
			castsShadow: true,
			receivesShadow: true
		}
	];
}

export function action({
	id,
	input
}: {
	readonly id: string;
	readonly input: SceneCapture;
}): Proposal {
	const scene = readScene(input);
	const arrangement = arrangementTools.find((tool) => tool.id === id);
	if (arrangement) return arrange(arrangement, scene, input.selected ?? []);
	const { reader, basis, invocations, occupied } = scene;
	let sequence = 1;
	while (invocations.has('manual' + sequence)) sequence++;
	const placement = invocation('manual' + sequence);
	const socket = socketTools.find((tool) => tool.id === id);
	if (socket) return socketAction(socket, scene, input.selected ?? [], placement);
	let rows: LocalRow[];
	switch (id) {
		case 'add-transform':
			rows = [entity('root', 'Transform')];
			break;
		case 'add-box':
			rows = [entity('root', 'Box'), ...box('root', 'Box', [1, 1, 1])];
			break;
		case 'add-hinge':
			rows = [
				entity('root', 'Hinge'),
				entity('panel', 'Panel', 'root', [-1, 0, 0]),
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
			break;
		default:
			throw Error('Unknown scene tool.');
	}
	const plan: Plan = {
		scope: 'add',
		...basis,
		placements: [{ invocation: placement, fragment: { kind: 'fragment', rows } }]
	};
	const { proposal } = compile(
		plan,
		{
			settings: reader.settings,
			staticInsertion: { ...basis, invocations },
			cues: new Map(),
			clips: new Map(),
			occupied
		},
		limits
	);
	return proposal;
}
