// The tag exists only at type-check time. All keys on the wire are strings.
declare const identity: unique symbol;
type Key<T extends string> = string & { readonly [identity]: T };

export type LocalId = Key<'fragment member'>;
export type SubjectId = Key<'brief subject'>;
export type ResourceHandle = Key<'approved resource'>;
export type Invocation = Key<'invocation'>;
export type LogicalKey = Key<'logical member'>;
export type Handle = Key<'proposal handle'>;
export type NodeUuid = Key<'Golden identity'>;

function segment(value: string): string {
	if (
		typeof value !== 'string' ||
		!/^[a-z][a-z0-9_-]{0,63}$/.test(value) ||
		/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
	) {
		throw new Error('Expected a local key');
	}
	return value;
}

export function localId(value: string): LocalId {
	return segment(value) as LocalId;
}

export function subjectId(value: string): SubjectId {
	return segment(value) as SubjectId;
}

export function invocation(value: string): Invocation {
	return segment(value) as Invocation;
}

// Syntax only. The caller must still check membership against the captured scope.
export function handle(value: string): Handle {
	return segment(value) as Handle;
}

export function logicalKey(owner: Invocation, member: LocalId): LogicalKey {
	return (segment(owner) + '/' + segment(member)) as LogicalKey;
}

export function parseLogicalKey(value: string): LogicalKey {
	const parts = value.split('/');
	if (parts.length !== 2) throw Error('Expected an invocation and member key');
	return logicalKey(invocation(parts[0]!), localId(parts[1]!));
}

// Scene variation depends only on the seed and the stable ASCII key. FNV-1a
// wraps at 32 bits identically in QuickJS and in the standalone author tests.
export function memberSeed(sceneSeed: number, key: LogicalKey): number {
	if (!Number.isInteger(sceneSeed) || sceneSeed < 0 || sceneSeed > 0xffffffff) {
		throw new Error('Expected an unsigned 32-bit scene seed');
	}
	let state = 0x811c9dc5 ^ sceneSeed;
	for (let i = 0; i < key.length; ++i) {
		state = Math.imul(state ^ key.charCodeAt(i), 0x01000193);
	}
	return state >>> 0;
}
