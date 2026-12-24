import type { Cost } from '../../../scene/cost.ts';
import { handle, logicalKey, type LogicalKey, type Handle } from '../../../scene/identity.ts';
import type { Plan } from '../../../scene/types.ts';
import type { Capture } from '../../../scene/validate.ts';

export const limits: Cost = {
	inputBytes: 262144,
	outputBytes: 524288,
	nodes: 512,
	components: 512,
	depth: 64,
	transforms: 256,
	drawables: 128,
	lights: 16,
	instances: 128,
	geometryBytes: 1048576,
	tracks: 128,
	keys: 512,
	samples: 512,
	links: 1024,
	changes: 4096
};

// Simulate the host supplying distinct slots by logical key. Reordering
// a fragment cannot influence which clip receives a segment.
export function capture(plan: Plan): Capture {
	const cues = new Map<LogicalKey, Handle>();
	const clips = new Map<LogicalKey, Handle[]>();
	const slots = plan.placements.flatMap(({ invocation, fragment }) =>
		fragment.rows.map((row) => ({ row, key: logicalKey(invocation, row.id) }))
	);
	slots.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	let next = 0;
	for (const { row, key } of slots) {
		if (row.kind === 'cue') cues.set(key, handle('cue' + next++));
		if (row.kind === 'track')
			clips.set(
				key,
				Array.from({ length: Math.max(1, row.keys.length - 1) }, () => handle('clip' + next++))
			);
	}
	return { settings: handle('settings'), cues, clips };
}
