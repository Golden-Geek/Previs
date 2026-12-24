// Compiled with the same ES target as a Golden decision. Keep identity domains
// and reference values disjoint even though each key is a string on the wire.
import type { Address, Change, Literal, Proposal } from '../../scene/changes.ts';
import {
	handle,
	invocation,
	localId,
	logicalKey,
	subjectId,
	type ResourceHandle,
	type NodeUuid
} from '../../scene/identity.ts';
import type { AuthoredRow, CapturedRow, Entity, LocalRow, Track } from '../../scene/types.ts';

declare const uuid: NodeUuid;
declare const authored: AuthoredRow;
declare const captured: CapturedRow;
const member = localId('pivot');
const key = logicalKey(invocation('left'), member);
const root = handle('settings');
const at: Address = { handle: handle('e1'), fields: [localId('parent')] };

const result: Proposal = {
	changes: [
		{
			kind: 'create',
			handle: at.handle,
			parent: { handle: root, fields: [localId('parts')] },
			branch: 'row',
			label: 'Pivot'
		},
		{
			kind: 'set',
			at: { handle: at.handle, fields: [localId('scale')] },
			value: { kind: 'float', value: 1 }
		},
		{ kind: 'reference', at, target: { handle: handle('e2'), fields: [] } },
		{ kind: 'reference', at },
		{ kind: 'move', handle: at.handle, parent: { handle: root, fields: [localId('parts')] } },
		{ kind: 'enable', at: { handle: at.handle, fields: [] }, enabled: false },
		{ kind: 'delete', handle: at.handle }
	]
};

// @ts-expect-error a fragment may only reference local records
const localParent: Entity<typeof member>['parent'] = captured.handle;
// @ts-expect-error intent subjects have no authority over local rows
const briefParent: Entity<typeof member>['parent'] = subjectId('pivot');
// @ts-expect-error resource links require approved handles
const asset: ResourceHandle = 'arbitrary/file.png';
// @ts-expect-error a provider cannot introduce a project UUID
const rawParent: Entity<typeof member>['parent'] = uuid;
// @ts-expect-error a captured view cannot be persisted as a Golden row
const persistent: AuthoredRow = captured;
// @ts-expect-error a Golden row has no session handle
const scoped: CapturedRow = authored;
// @ts-expect-error a logical member key confers no authority to address a row
const deletion: Change = { kind: 'delete', handle: key };
// @ts-expect-error references have a dedicated operation and never take UUID literals
const link: Literal = { kind: 'reference', value: uuid };
// @ts-expect-error a proposal cannot approve itself
const approved: Proposal = { changes: result.changes, review: 'accept' };
// @ts-expect-error a name is not a component kind
const unknown: LocalRow['kind'] = 'subject';
const keys: Extract<Track<typeof member>, { channel: 'rotation' }>['keys'] = [
	// @ts-expect-error rotation tracks do not mix numeric and vector keyframes
	{ timeS: 0, value: 1 }
];
