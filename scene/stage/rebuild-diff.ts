import type { Address, Change, Proposal } from '../changes.ts';
import { Budget, bytes, type Cost } from '../cost.ts';
import { handle, localId, parseLogicalKey, type Handle, type LogicalKey } from '../identity.ts';
import { originLimits } from '../origins.ts';
import type { CaptureReader, CaptureValue, SceneCapture } from './capture.ts';
import type { CapturedOrigin, OriginMembership } from './read-origins.ts';

type Create = Extract<Change, { kind: 'create' }>;
type Assignment = Extract<Change, { kind: 'set' | 'reference' }>;
type Override = NonNullable<NonNullable<Proposal['review']>['overrides']>[number];
type Diagnostic = NonNullable<NonNullable<Proposal['review']>['diagnostics']>[number];

function index(proposal: Proposal, settings: Handle) {
	const created = new Map<Handle, Create>();
	const assignments = new Map<Handle, Map<string, Assignment>>();
	const children = new Map<Handle, Map<string, Handle[]>>();
	const enabled = new Map<Handle, boolean>();
	for (const change of proposal.changes) {
		if (change.kind === 'create') {
			created.set(change.handle, change);
			const branches = children.get(change.parent.handle) ?? new Map<string, Handle[]>();
			const path = change.parent.fields.join('/');
			const rows = branches.get(path) ?? [];
			rows.push(change.handle);
			branches.set(path, rows);
			children.set(change.parent.handle, branches);
		} else if (change.kind === 'set' || change.kind === 'reference') {
			const fields = assignments.get(change.at.handle) ?? new Map<string, Assignment>();
			fields.set(change.at.fields.join('/'), change);
			assignments.set(change.at.handle, fields);
		} else if (change.kind === 'enable') enabled.set(change.at.handle, change.enabled);
	}
	const origin = children.get(settings)?.get('origins')?.[0];
	if (!origin) throw Error('A recipe rebuild needs one compiled origin');
	const key = (row: Handle) => {
		const field = assignments.get(row)?.get('key');
		return field?.kind === 'set' && field.value.kind === 'str' ? field.value.value : undefined;
	};
	const outputs = new Map<string, { member: Handle; receipt: Handle; key: LogicalKey }>();
	for (const receipt of children.get(origin)?.get('outputs') ?? []) {
		const link = assignments.get(receipt)?.get('member');
		const logical = key(receipt);
		if (!logical || link?.kind !== 'reference' || !link.target || !created.has(link.target.handle))
			throw Error('Missing compiled member for recipe output');
		const member = link.target.handle;
		const segment = assignments.get(member)?.get('segment');
		const slot = segment?.kind === 'set' ? `${logical}:${segment.value.value}` : logical;
		if (outputs.has(slot)) throw Error('Duplicate compiled recipe member ' + slot);
		outputs.set(slot, { member, receipt, key: parseLogicalKey(logical) });
	}
	return { origin, created, assignments, children, enabled, outputs, key };
}

function capturedKey(reader: CaptureReader, row: Handle, name = 'key') {
	const field = reader
		.fields(row)
		.find(({ at }) => at.fields.length === 1 && at.fields[0] === name);
	return field?.value.kind === 'str' ? field.value.value : undefined;
}

function sameAddress(a: Address, b: Address) {
	return a.handle === b.handle && a.fields.join('/') === b.fields.join('/');
}

function entityPlacement(place: Address) {
	return !place.fields.length || place.fields.join('/') === 'entities';
}

function sameValue(a: CaptureValue | undefined, b: CaptureValue | undefined) {
	if (a === undefined || b === undefined || a.kind !== b.kind) return false;
	if (a.kind === 'reference' && b.kind === 'reference')
		return (
			!a.unavailable &&
			!b.unavailable &&
			a.target?.handle === b.target?.handle &&
			a.target?.fields.join('/') === b.target?.fields.join('/')
		);
	if (a.kind === 'reference' || b.kind === 'reference') return false;
	const right = b.value;
	if (Array.isArray(a.value) && Array.isArray(right))
		return a.value.length === right.length && a.value.every((value, i) => value === right[i]);
	return a.value === b.value;
}

export function rebuildDiff(
	reader: CaptureReader,
	snapshot: SceneCapture,
	origin: CapturedOrigin,
	membership: OriginMembership,
	compiled: Proposal,
	previous: Proposal | undefined,
	policy: {
		readonly acceptGenerated: boolean;
		readonly removeRetired: boolean;
		readonly occupied?: readonly Handle[];
	},
	limits: Cost
): Proposal {
	const draft = index(compiled, reader.settings);
	const baseline = previous && index(previous, reader.settings);
	const live = new Map<string, { receipt: Handle; member: Handle }>();
	const missing = new Set<string>();
	for (const { handle: receipt, key, member } of membership.outputs) {
		if (!member) {
			missing.add(key);
			continue;
		}
		const segment = reader
			.fields(member)
			.find(({ at }) => at.fields.length === 1 && at.fields[0] === 'segment');
		const slot = segment?.value.kind === 'int' ? `${key}:${segment.value.value}` : key;
		if (live.has(slot)) throw Error('Duplicate live recipe member ' + slot);
		live.set(slot, { receipt, member });
	}
	const remap = new Map<Handle, Handle>();
	const oldRemap = new Map<Handle, Handle>();
	const prior = new Map<Handle, Handle>();
	const provenance = new Set<Handle>();
	const suppressed = new Set<Handle>();
	const diagnostics: Diagnostic[] = [];
	const overrides: Override[] = [];
	const changes: Change[] = [];
	const budget = new Budget(limits);
	const emit = (change: Change) => {
		budget.edit(change);
		changes.push(change);
	};
	function skip(row: Handle) {
		suppressed.add(row);
		for (const children of draft.children.get(row)?.values() ?? []) children.forEach(skip);
	}
	function pair(row: Handle, current: Handle, old?: Handle, internal = false) {
		remap.set(row, current);
		if (internal) provenance.add(row);
		if (old) {
			oldRemap.set(old, current);
			prior.set(row, old);
		}
		for (const [path, rows] of draft.children.get(row) ?? []) {
			// Spatial descendants are paired independently by their output keys.
			if (!path || (row === draft.origin && path === 'outputs')) continue;
			const candidates = reader.rows(current, ...path.split('/'));
			const before = old ? (baseline?.children.get(old)?.get(path) ?? []) : [];
			const byKey = new Map(candidates.map((item) => [capturedKey(reader, item), item]));
			const oldKeys = new Map(before.map((item) => [baseline?.key(item), item]));
			for (const [i, child] of rows.entries()) {
				const key = draft.key(child);
				const match = key === undefined ? undefined : byKey.get(key);
				if (match) pair(child, match, oldKeys.get(key), internal);
				else if (
					key === undefined &&
					before.length === candidates.length &&
					before[i] &&
					candidates[i]
				)
					pair(child, candidates[i]!, before[i], internal);
				else if (key === undefined && candidates.length) skip(child);
			}
		}
	}
	pair(draft.origin, origin.handle, baseline?.origin, true);
	const nextArguments = new Set(
		(draft.children.get(draft.origin)?.get('arguments') ?? []).map(draft.key)
	);
	for (const item of reader.rows(origin.handle, 'arguments')) {
		const key = capturedKey(reader, item);
		if (key?.startsWith('child:') && !nextArguments.has(key))
			emit({ kind: 'delete', handle: item });
	}
	const tombstones = new Set(origin.removed);
	for (const [slot, next] of draft.outputs) {
		const current = live.get(slot);
		const old = baseline?.outputs.get(slot);
		if (!current) {
			if (tombstones.has(next.key) || (missing.has(next.key) && (old || !baseline))) {
				skip(next.member);
				skip(next.receipt);
			}
			continue;
		}
		const place = draft.created.get(next.member)!.parent;
		const item = reader.item(current.member);
		if (
			item.branch === 'root' ||
			(entityPlacement(place)
				? !entityPlacement(item.parent)
				: item.parent.fields.join('/') !== place.fields.join('/'))
		)
			throw Error('The recipe changed the kind of retained member ' + next.key);
		pair(next.member, current.member, old?.member);
		pair(next.receipt, current.receipt, old?.receipt, true);
	}
	for (const [slot, current] of live) {
		const old = baseline?.outputs.get(slot);
		if (old) oldRemap.set(old.member, current.member);
	}

	const remapAddress = (at: Address, aliases: ReadonlyMap<Handle, Handle> = remap): Address => ({
		handle: aliases.get(at.handle) ?? at.handle,
		fields: at.fields
	});
	function valueOf(change: Assignment, aliases?: ReadonlyMap<Handle, Handle>): CaptureValue {
		if (change.kind === 'set') return change.value;
		return change.target
			? { kind: 'reference', target: remapAddress(change.target, aliases) }
			: { kind: 'reference' };
	}
	const frozenFields = new Map(
		snapshot.fields.map((field) => [`${field.at.handle}/${field.at.fields.join('/')}`, field])
	);
	function write(change: Assignment) {
		const at = remapAddress(change.at);
		const path = at.fields.join('/');
		const existing = frozenFields.get(`${at.handle}/${path}`);
		const value = valueOf(change);
		if (existing && sameValue(existing.value, value)) return;
		if (remap.has(change.at.handle) && (!existing || existing.readOnly)) return;
		const old = prior.get(change.at.handle);
		const original = old ? baseline?.assignments.get(old)?.get(path) : undefined;
		const local =
			existing &&
			!provenance.has(change.at.handle) &&
			(!original || !sameValue(existing.value, valueOf(original, oldRemap)));
		if (local && overrides.length < 256)
			overrides.push({ at, decision: policy.acceptGenerated ? 'accept-generated' : 'keep-local' });
		if (local && !policy.acceptGenerated) return;
		if (change.kind === 'reference' && change.target && suppressed.has(change.target.handle))
			throw Error('A generated member needs a part that was removed locally');
		emit(
			change.kind === 'reference'
				? {
						kind: 'reference',
						at,
						...(change.target ? { target: remapAddress(change.target) } : {})
					}
				: { ...change, at }
		);
	}
	const activeClips = new Set<Handle>();
	for (const change of compiled.changes) {
		if (change.kind === 'create') {
			if (suppressed.has(change.handle)) continue;
			const current = remap.get(change.handle);
			if (current) {
				if (!entityPlacement(change.parent)) continue;
				const item = reader.item(current);
				if (item.branch !== 'row') continue;
				const parent = remapAddress(change.parent);
				if (sameAddress(item.parent, parent)) continue;
				const old = prior.get(change.handle);
				const original = old ? baseline?.created.get(old)?.parent : undefined;
				const local = !original || !sameAddress(item.parent, remapAddress(original, oldRemap));
				if (local) {
					diagnostics.push({
						code: localId('attachment-override'),
						severity: 'info',
						expected: 'Generated attachment',
						actual: policy.acceptGenerated
							? 'Replaced the local attachment.'
							: 'Kept the local attachment.',
						subjects: [current]
					});
					if (!policy.acceptGenerated) continue;
				}
				if (suppressed.has(change.parent.handle))
					throw Error('A generated member needs a parent that was removed locally');
				emit({ kind: 'move', handle: current, parent });
				continue;
			}
			if (suppressed.has(change.parent.handle))
				throw Error('A generated member needs a parent that was removed locally');
			if (change.parent.fields[0] === 'tracks') activeClips.add(change.parent.handle);
			emit({ ...change, parent: remapAddress(change.parent) });
		} else if (change.kind === 'set' || change.kind === 'reference') {
			if (!suppressed.has(change.at.handle)) write(change);
		} else if (change.kind === 'enable' && !suppressed.has(change.at.handle)) {
			const current = remap.get(change.at.handle);
			const old = prior.get(change.at.handle);
			if (
				!current ||
				(reader.item(current).enabled !== change.enabled &&
					(policy.acceptGenerated ||
						(old && reader.item(current).enabled === (baseline?.enabled.get(old) ?? true))))
			)
				emit({ ...change, at: remapAddress(change.at) });
		} else if (
			change.kind === 'bind' &&
			!suppressed.has(change.anchor.handle) &&
			!suppressed.has(change.member.handle)
		) {
			if (!remap.has(change.member.handle) || !remap.has(change.anchor.handle))
				emit({
					kind: 'bind',
					anchor: remapAddress(change.anchor),
					member: remapAddress(change.member)
				});
		}
	}
	const retired = [...live].filter(([slot]) => !draft.outputs.has(slot));
	if (policy.removeRetired) {
		const removed = new Set(retired.map(([, { member }]) => member));
		const moved = new Map(
			changes.flatMap((change) =>
				change.kind === 'move' ? [[change.handle, change.parent] as const] : []
			)
		);
		for (const item of snapshot.items) {
			if (item.branch !== 'row' || removed.has(item.handle)) continue;
			const parent = moved.get(item.handle) ?? item.parent;
			if (!parent.fields.length && removed.has(parent.handle))
				throw Error('Move the remaining children before removing their retired recipe parent.');
		}
		for (const [, { receipt, member }] of retired) {
			emit({ kind: 'delete', handle: receipt });
			const parent = reader.parentRow(member);
			if (!parent || !removed.has(parent)) emit({ kind: 'delete', handle: member });
		}
	} else if (retired.length) {
		diagnostics.push({
			code: localId('kept-members'),
			severity: 'warning',
			expected: 'Current recipe output',
			actual: `Kept ${retired.length} authored ${retired.length === 1 ? 'part' : 'parts'} the provider no longer returns.`,
			remedy: 'Review again and confirm removal to delete those parts.'
		});
	}
	const saved = new Set(
		reader.rows(origin.handle, 'removed').map((item) => capturedKey(reader, item))
	);
	if (new Set([...tombstones, ...saved]).size > originLimits.outputs)
		throw Error('Too many deleted recipe members');
	let n = 0;
	const used = new Set([
		...snapshot.items.map(({ handle }) => handle),
		...draft.created.keys(),
		...(policy.occupied ?? [])
	]);
	for (const key of tombstones) {
		if (saved.has(key)) continue;
		let output: Handle;
		do output = handle('tombstone' + n++);
		while (used.has(output));
		used.add(output);
		emit({
			kind: 'create',
			handle: output,
			parent: { handle: origin.handle, fields: [localId('removed')] },
			branch: 'row',
			label: key.slice(0, 128)
		});
		emit({
			kind: 'set',
			at: { handle: output, fields: [localId('key')] },
			value: { kind: 'str', value: key }
		});
	}
	for (const { handle: receipt, key, member } of membership.outputs) {
		if (!member && tombstones.has(key)) emit({ kind: 'delete', handle: receipt });
	}
	const timelineAppend = compiled.timelineAppend?.flatMap((layer) => {
		const clips = layer.clips.filter(({ handle }) => activeClips.has(handle));
		return clips.length ? [{ ...layer, clips }] : [];
	});
	const review = {
		...(diagnostics.length ? { diagnostics } : {}),
		...(overrides.length ? { overrides } : {})
	};
	if (timelineAppend?.length) budget.charge('outputBytes', bytes(JSON.stringify(timelineAppend)));
	if (diagnostics.length || overrides.length)
		budget.charge('outputBytes', bytes(JSON.stringify(review)));
	return {
		changes,
		...(timelineAppend?.length ? { timelineAppend } : {}),
		...(diagnostics.length || overrides.length ? { review } : {})
	};
}
