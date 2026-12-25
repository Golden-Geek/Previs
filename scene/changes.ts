import type { Handle, LocalId } from './identity.ts';
import type { Color, Vec3 } from './types.ts';

// Structural proposal data for mapgyver.media.source@2. Only fixed field
// declarations follow a handle. References are never ordinary literals.
export interface Address {
	readonly handle: Handle;
	readonly fields: readonly LocalId[];
}

export type Literal =
	| { readonly kind: 'int' | 'float'; readonly value: number }
	| { readonly kind: 'str' | 'enum'; readonly value: string }
	| { readonly kind: 'bool'; readonly value: boolean }
	| { readonly kind: 'vec2'; readonly value: readonly [number, number] }
	| { readonly kind: 'vec3'; readonly value: Vec3 }
	| { readonly kind: 'color'; readonly value: Color };

export type Change =
	| {
			readonly kind: 'create';
			readonly handle: Handle;
			readonly parent: Address;
			readonly branch: 'row' | 'folder';
			readonly label: string;
	  }
	| { readonly kind: 'set'; readonly at: Address; readonly value: Literal }
	| { readonly kind: 'reference'; readonly at: Address; readonly target?: Address }
	| { readonly kind: 'bind'; readonly anchor: Address; readonly member: Address }
	| {
			readonly kind: 'move';
			readonly handle: Handle;
			readonly parent: Address;
			readonly after?: Handle;
	  }
	| { readonly kind: 'enable'; readonly at: Address; readonly enabled: boolean }
	| { readonly kind: 'rename'; readonly handle: Handle; readonly label: string }
	| { readonly kind: 'delete'; readonly handle: Handle };

export interface Proposal {
	readonly changes: readonly Change[];
	readonly review?: {
		readonly diagnostics?: readonly {
			readonly code: LocalId;
			readonly severity: 'info' | 'warning' | 'error';
			readonly expected: string;
			readonly actual: string;
			readonly remedy?: string;
			readonly subjects?: readonly Handle[];
		}[];
		readonly overrides?: readonly {
			readonly at: Address;
			readonly decision: 'keep-local' | 'accept-generated' | 'detach';
		}[];
	};
	readonly timelineAppend?: readonly {
		readonly handle: Handle;
		readonly label: string;
		readonly clips: readonly {
			readonly handle: Handle;
			readonly label: string;
			readonly startFrame: number;
			readonly endFrame: number;
		}[];
	}[];
}
