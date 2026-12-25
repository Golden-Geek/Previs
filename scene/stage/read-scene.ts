import type { Handle } from '../identity.ts';
import { CaptureReader, type SceneCapture } from './capture.ts';

const collections = {
	entity: 'entities',
	geometry: 'geometries',
	material: 'materials',
	surface: 'surfaces',
	light: 'lights',
	socket: 'sockets',
	joint: 'joints',
	group: 'groups',
	control: 'controls',
	camera: 'cameras',
	shot: 'shots',
	origin: 'origins'
} as const;
type RecordKind = keyof typeof collections | 'cue' | 'track';

// Keep physical rows and their typed fields addressable even when an authored
// key is blank or shared by several track segments. Drafts can also contain
// empty links and links to targets outside the capture.
export function readScene(input: SceneCapture) {
	const reader = new CaptureReader(input);
	const records = new Map<RecordKind, readonly Handle[]>();
	for (const kind of Object.keys(collections) as (keyof typeof collections)[]) {
		records.set(kind, reader.rows(reader.settings, collections[kind]));
	}
	records.set(
		'cue',
		reader.roots.filter(({ root }) => root === 'cue').map(({ handle }) => handle)
	);
	records.set(
		'track',
		reader.roots.flatMap(({ handle, root }) =>
			root === 'clip' ? reader.rows(handle, 'tracks') : []
		)
	);

	const occupied: Handle[] = [];
	const invocations = new Set<string>();
	for (const { handle } of input.items) {
		occupied.push(handle);
		for (const { at, value } of reader.fields(handle)) {
			// Include keys in origin arguments, outputs and removed member rows.
			if (at.fields.length === 1 && at.fields[0] === 'key' && value.kind === 'str') {
				invocations.add(value.value.split('/')[0]!);
			}
		}
	}
	const basis = {
		seed: reader.value(reader.settings, 'int', 'seed') >>> 0,
		durationS: Number(input.timeline?.durationNs ?? '1000000000') / 1e9,
		fps: input.timeline?.fps ?? 30
	};
	return { reader, records, occupied, invocations, basis };
}
