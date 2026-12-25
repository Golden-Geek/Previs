import type { Change, Literal, Proposal } from '../changes.ts';
import { compile } from '../compile.ts';
import type { Cost } from '../cost.ts';
import { invocation, localId, logicalKey } from '../identity.ts';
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
	components: 3,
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
	return 'Select siblings in the 3D Editor to arrange their pivots in the parent’s local axes. Align and mirror use the first selected pivot. To attach a part, select a socket frame first, then the part.';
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
	let drawable: { id: string; size: Vec3 } | undefined;
	switch (id) {
		case 'add-transform':
			rows = [entity('root', 'Transform')];
			break;
		case 'add-box':
			rows = [entity('root', 'Box')];
			drawable = { id: 'root', size: [1, 1, 1] };
			break;
		case 'add-hinge':
			rows = [
				entity('root', 'Hinge'),
				entity('panel', 'Panel', 'root', [-1, 0, 0]),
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
			drawable = { id: 'panel', size: [2, 1.2, 0.12] };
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
	if (!drawable) return proposal;

	const key = logicalKey(placement, localId(drawable.id));
	const writes = proposal.changes.find(
		(change) =>
			change.kind === 'set' &&
			change.at.fields[0] === 'key' &&
			change.value.kind === 'str' &&
			change.value.value === key
	);
	if (writes?.kind !== 'set') throw Error('The drawable has no compiled entity.');
	const value = (field: string, literal: Literal): Change => ({
		kind: 'set',
		at: { handle: writes.at.handle, fields: [localId('draw'), localId(field)] },
		value: literal
	});
	return {
		changes: [
			...proposal.changes,
			value('enabled', { kind: 'bool', value: true }),
			value('size', { kind: 'vec3', value: drawable.size })
		]
	};
}
