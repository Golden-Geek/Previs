import {
	invocation,
	logicalKey,
	memberSeed,
	type Handle,
	type Invocation,
	type LocalId,
	type LogicalKey
} from './identity.ts';
import type { CapturedMember, CompositionSnapshot, LocalRow, Plan, RecordData } from './types.ts';

type Kind = LocalRow['kind'];
type Resolve = (id: LocalId, field: string, expected?: Kind) => LogicalKey;
export interface CapturedLink {
	readonly handle: Handle;
	readonly kind: 'entity' | 'geometry' | 'material';
}

// Keep remapping exhaustive. A new component containing a link must decide
// which kind of local record it can address before the compiler can use it.
function qualify(row: RecordData<LocalId>, resolve: Resolve): RecordData<LogicalKey> {
	switch (row.kind) {
		case 'entity': {
			const { parent, ...frame } = row;
			return parent === undefined
				? frame
				: { ...frame, parent: resolve(parent, 'parent', 'entity') };
		}
		case 'surface':
			return {
				...row,
				entity: resolve(row.entity, 'entity', 'entity'),
				geometry: resolve(row.geometry, 'geometry', 'geometry'),
				material: resolve(row.material, 'material', 'material')
			};
		case 'light':
			return { ...row, entity: resolve(row.entity, 'entity', 'entity') };
		case 'socket':
			return { ...row, owner: resolve(row.owner, 'owner', 'entity') };
		case 'joint': {
			const { child, ...frame } = row;
			return {
				...frame,
				owner: resolve(row.owner, 'owner', 'entity'),
				...(child === undefined ? {} : { child: resolve(child, 'child', 'entity') })
			};
		}
		case 'group':
			return {
				...row,
				prototype: resolve(row.prototype, 'prototype', 'entity'),
				members: row.members.map((member) => ({
					...member,
					entity: resolve(member.entity, 'member', 'entity')
				}))
			};
		case 'camera':
			return { ...row, rig: resolve(row.rig, 'rig', 'entity') };
		case 'shot': {
			const { cue, ...shot } = row;
			return {
				...shot,
				camera: resolve(row.camera, 'camera', 'camera'),
				targets: row.targets.map((target) => resolve(target, 'targets', 'entity')),
				...(cue === undefined ? {} : { cue: resolve(cue, 'cue', 'cue') })
			};
		}
		case 'track': {
			const { target, cue, ...track } = row;
			return {
				...track,
				target:
					target.role === 'row'
						? { role: 'row', entity: resolve(target.entity, 'target', 'entity') }
						: target.role === 'camera'
							? { role: 'camera', camera: resolve(target.camera, 'camera', 'camera') }
							: target,
				...(cue === undefined ? {} : { cue: resolve(cue, 'cue', 'cue') })
			};
		}
		case 'control': {
			const { input, binding } = row;
			return {
				...row,
				input:
					input.kind === 'reference' ? { ...input, value: resolve(input.value, 'input') } : input,
				binding:
					binding.mode === 'live'
						? { ...binding, target: resolve(binding.target, 'binding') }
						: binding
			};
		}
		case 'geometry':
		case 'material':
		case 'cue':
			return row;
	}
	row satisfies never;
	throw new Error('Unknown scene record kind');
}

export type Member = RecordData<LogicalKey> & {
	readonly key: LogicalKey;
	readonly invocation: Invocation;
	readonly id: LocalId;
	readonly label: string;
	readonly enabled: boolean;
	readonly seedForVariation: number;
};

// Rebuild from typed fragments on each compilation. No lookup structure,
// qualified copy or derived random state is part of the authored project.
export function indexPlan(
	plan: Plan,
	capturedLinks?: ReadonlyMap<LogicalKey, CapturedLink>,
	motionTargets?: ReadonlyMap<LogicalKey, LogicalKey>
): ReadonlyMap<LogicalKey, Member> {
	const result = new Map<LogicalKey, Member>();
	const seen = new Set<Invocation>();
	for (const { invocation: owner, fragment } of plan.placements) {
		if (fragment.kind !== 'fragment') throw new Error('Expected a local fragment');
		if (seen.has(invocation(owner))) throw new Error('Duplicate invocation ' + owner);
		seen.add(owner);
		const locals = new Map<LocalId, { key: LogicalKey; kind: Kind }>();
		for (const { id, kind } of fragment.rows) {
			const key = logicalKey(owner, id);
			if (locals.has(id) || capturedLinks?.has(key)) throw new Error('Duplicate member ' + key);
			locals.set(id, { key, kind });
		}
		for (const { id, label, enabled, ...data } of fragment.rows) {
			const key = locals.get(id)!.key;
			const record = qualify(data, (target, field, expected) => {
				if (data.kind === 'track' && field === 'target') {
					const admitted = motionTargets?.get(key);
					if (admitted) return admitted;
				}
				const match = locals.get(target);
				if (match && (!expected || match.kind === expected)) return match.key;
				const capturedKey = logicalKey(owner, target);
				const link = capturedLinks?.get(capturedKey);
				const readsExisting =
					(data.kind === 'entity' && field === 'parent') ||
					(data.kind === 'surface' && (field === 'geometry' || field === 'material')) ||
					(data.kind === 'group' && field === 'prototype');
				if (readsExisting && link && link.kind === expected) return capturedKey;
				throw new Error(
					key + '.' + field + ' expected local ' + (expected ?? 'member') + ', got ' + target
				);
			});
			result.set(key, {
				...record,
				key,
				invocation: owner,
				id,
				label,
				enabled,
				seedForVariation: memberSeed(plan.seed, key)
			});
		}
	}
	return result;
}

// Handles are valid for one capture only. Match on the logical pair across captures.
export function indexSnapshot(snapshot: CompositionSnapshot) {
	const byHandle = new Map<Handle, CapturedMember>();
	const byKey = new Map<LogicalKey, CapturedMember>();
	const origins = new Map<Invocation, CompositionSnapshot['origins'][number]>();
	for (const origin of snapshot.origins) {
		if (origins.has(origin.invocation))
			throw new Error('Duplicate captured origin ' + origin.invocation);
		origins.set(origin.invocation, origin);
	}
	for (const row of snapshot.rows) {
		if (byHandle.has(row.handle)) throw new Error('Duplicate captured handle ' + row.handle);
		if (byKey.has(row.key)) throw new Error('Duplicate captured member ' + row.key);
		byHandle.set(row.handle, row);
		byKey.set(row.key, row);
	}
	return { byHandle, byKey, origins };
}
