import type { MotionSite, MotionTargetSite } from '../compose-providers.ts';
import { logicalKey, type Handle } from '../identity.ts';
import type { CapturedMember, Placement } from '../types.ts';

export function jointMotionTargets(
	placement: Placement | undefined,
	captured: readonly CapturedMember[],
	selected: Handle | undefined
): MotionSite['targets'] {
	const targets = new Map<string, MotionTargetSite>();
	if (placement) {
		for (const row of placement.fragment.rows) {
			if (row.kind !== 'joint' || !row.enabled || !row.child) continue;
			targets.set(row.id, {
				key: logicalKey(placement.invocation, row.child),
				properties: ['rotation'],
				sockets: [],
				joint: { key: row.id, axis: [...row.axis], minDeg: row.minDeg, maxDeg: row.maxDeg }
			});
		}
		return targets;
	}
	if (!selected) return targets;
	const rowsByParent = new Map<Handle, Handle[]>();
	const keys = new Map<Handle, CapturedMember['key']>();
	for (const row of captured) {
		if (row.kind !== 'entity' || !row.enabled) continue;
		keys.set(row.handle, row.key);
		if (!row.parent) continue;
		const siblings = rowsByParent.get(row.parent) ?? [];
		siblings.push(row.handle);
		rowsByParent.set(row.parent, siblings);
	}
	const assembly = new Set([selected]);
	for (const parent of assembly) {
		for (const child of rowsByParent.get(parent) ?? []) assembly.add(child);
	}
	for (const row of captured) {
		if (row.kind !== 'joint' || !row.enabled || !row.child || !assembly.has(row.child)) continue;
		const key = keys.get(row.child);
		if (!key) continue;
		targets.set(row.handle, {
			key,
			properties: ['rotation'],
			sockets: [],
			joint: { key: row.handle, axis: [...row.axis], minDeg: row.minDeg, maxDeg: row.maxDeg }
		});
	}
	return targets;
}
