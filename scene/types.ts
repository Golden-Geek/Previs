import type {
	Handle,
	Invocation,
	LocalId,
	LogicalKey,
	NodeUuid,
	ResourceHandle,
	SubjectId
} from './identity.ts';

export type Vec3 = readonly [number, number, number];
export type Color = readonly [number, number, number, number];
export type Interval = { readonly startS: number; readonly endS: number };
export type Frame = { readonly position: Vec3; readonly rotation: Vec3 };
export type Bounds = { readonly center: Vec3; readonly size: Vec3 };
export type Source = 'user' | 'interpretation' | 'default';
export type Scope = 'create' | 'add' | 'edit' | 'revise-shot' | 'replace';
export type Quantity = {
	readonly value: number;
	readonly unit: 'm' | 'cm' | 'mm' | 'deg' | 's' | 'm/s';
};

// Free language and its interpretation end here. Subject IDs belong to the brief.
export type Constraint = { readonly source: Source } & (
	| {
			readonly kind: 'count';
			readonly subject: SubjectId;
			readonly of: 'subjects' | 'parts' | 'instances';
			readonly description: string;
			readonly count: number;
	  }
	| {
			readonly kind: 'measure';
			readonly subject: SubjectId;
			readonly property: string;
			readonly amount: Quantity;
	  }
	| {
			readonly kind: 'relation';
			readonly subject: SubjectId;
			readonly relation: string;
			readonly other: SubjectId;
	  }
	| {
			readonly kind: 'motion';
			readonly subject: SubjectId;
			readonly description: string;
			readonly interval: Interval;
	  }
	| {
			readonly kind: 'shot';
			readonly subjects: readonly SubjectId[];
			readonly goal: string;
			readonly interval: Interval;
	  }
	| { readonly kind: 'editable'; readonly subject: SubjectId; readonly property: string }
	| { readonly kind: 'exclude'; readonly description: string }
);

export interface Intent {
	readonly brief: string;
	readonly scope: Scope;
	readonly seed: number;
	readonly durationS: number;
	readonly subjects: readonly {
		readonly id: SubjectId;
		readonly name?: string;
		readonly description: string;
	}[];
	readonly selected: readonly Handle[];
	readonly constraints: readonly Constraint[];
}

export interface World {
	readonly ground: { readonly enabled: boolean; readonly height: number; readonly color: Color };
	readonly grid: { readonly enabled: boolean; readonly spacing: number };
	readonly background:
		| { readonly kind: 'clear' }
		| { readonly kind: 'gradient'; readonly top: Color; readonly bottom: Color }
		| { readonly kind: 'texture'; readonly resource: ResourceHandle };
	readonly fog: { readonly enabled: boolean; readonly density: number; readonly color: Color };
	readonly horizon: boolean;
	readonly shadows: boolean;
	readonly lighting: {
		readonly enabled: boolean;
		readonly ambient: Color;
		readonly intensity: number;
	};
	readonly gravityDirection: Vec3;
}

// Positions and dimensions use metres. Rotation is local XYZ in degrees.
// A transform has no implicit geometry. The parent is independent of folders.
export interface Entity<R> extends Frame {
	readonly kind: 'entity';
	readonly parent?: R;
	readonly pivot: Vec3;
	readonly scale: number;
}

export type Shape =
	| { readonly kind: 'box' | 'sphere' | 'cylinder' | 'cone' | 'capsule' | 'plane' }
	| { readonly kind: 'rounded'; readonly radius: number }
	| { readonly kind: 'ring'; readonly thickness: number }
	| { readonly kind: 'beam'; readonly start: Vec3; readonly end: Vec3 }
	| { readonly kind: 'resource'; readonly resource: ResourceHandle; readonly bytes: number };

export interface Geometry {
	readonly kind: 'geometry';
	readonly shape: Shape;
	readonly bounds: Bounds;
}

export interface Material {
	readonly kind: 'material';
	readonly color: Color;
	readonly roughness: number;
	readonly emission: number;
}

export interface Surface<R> {
	readonly kind: 'surface';
	readonly entity: R;
	readonly geometry: R;
	readonly dimensions: Vec3;
	readonly material: R;
	readonly visible: boolean;
	readonly castsShadow: boolean;
	readonly receivesShadow: boolean;
}

export interface Light<R> {
	readonly kind: 'light';
	readonly entity: R;
	readonly source: 'point' | 'directional' | 'spot';
	readonly color: Color;
	readonly intensity: number;
	readonly range: number;
	readonly visible: boolean;
	readonly castsShadow: boolean;
}

export interface Socket<R> extends Frame {
	readonly kind: 'socket';
	readonly owner: R;
}

export interface Joint<R> extends Frame {
	readonly kind: 'joint';
	readonly owner: R;
	readonly child?: R;
	readonly axis: Vec3;
	readonly minDeg: number;
	readonly maxDeg: number;
}

export interface InstanceGroup<R> {
	readonly kind: 'group';
	readonly prototype: R;
	readonly seed: number;
	readonly layout:
		| { readonly kind: 'spacing'; readonly step: Vec3 }
		| { readonly kind: 'path'; readonly points: readonly Vec3[] };
	readonly members: readonly {
		readonly key: LocalId;
		readonly entity: R;
		readonly overrides: readonly LocalId[];
	}[];
}

export type Target<R> =
	| { readonly role: 'row'; readonly entity: R }
	| { readonly role: 'camera'; readonly camera: R }
	| { readonly role: 'global' };

export type Keyframe<T> = { readonly timeS: number; readonly value: T };
export type Track<R, T = Target<R>> = {
	readonly kind: 'track';
	readonly target: T;
	readonly property: LocalId;
	readonly space: 'local' | 'world';
	readonly interval: Interval;
	readonly blend: 'override' | 'add';
	readonly loop: boolean;
	readonly cue?: R;
} & (
	| {
			readonly channel: 'rotation';
			readonly unit: 'deg';
			readonly interpolation: 'angular' | 'rotation' | 'step';
			readonly keys: readonly Keyframe<Vec3>[];
	  }
	| {
			readonly channel: 'vector';
			readonly unit: 'm' | 'direction';
			readonly interpolation: 'linear' | 'step';
			readonly keys: readonly Keyframe<Vec3>[];
	  }
	| {
			readonly channel: 'number';
			readonly unit: 'scalar' | 'deg' | 'm';
			readonly interpolation: 'linear' | 'step';
			readonly keys: readonly Keyframe<number>[];
	  }
);

export interface Cue {
	readonly kind: 'cue';
	readonly atS: number;
	readonly cut: boolean;
}

export interface Camera<R> {
	readonly kind: 'camera';
	readonly rig: R;
	readonly fovYDeg: number;
	readonly near: number;
	readonly far: number;
	readonly focus: number;
}

export interface Shot<R> {
	readonly kind: 'shot';
	readonly camera: R;
	readonly targets: readonly R[];
	readonly cue?: R;
	readonly interval: Interval;
	readonly framing: 'fixed' | 'focus' | 'follow' | 'orbit';
	readonly margin: number;
}

export type Input<R> =
	| {
			readonly kind: 'number' | 'integer';
			readonly unit: 'm' | 'deg' | 's' | 'scalar';
			readonly min: number;
			readonly max: number;
			readonly value: number;
	  }
	| { readonly kind: 'bool'; readonly value: boolean }
	| { readonly kind: 'enum'; readonly choices: readonly LocalId[]; readonly value: LocalId }
	| { readonly kind: 'color'; readonly value: Color }
	| {
			readonly kind: 'vector';
			readonly unit: 'm' | 'deg' | 'direction';
			readonly min: Vec3;
			readonly max: Vec3;
			readonly value: Vec3;
	  }
	| { readonly kind: 'reference'; readonly value: R };

export interface Control<R> {
	readonly kind: 'control';
	readonly input: Input<R>;
	readonly binding:
		| { readonly mode: 'live'; readonly target: R; readonly property: LocalId }
		| { readonly mode: 'rebuild'; readonly argument: LocalId };
}

export type RecordData<R> =
	| Entity<R>
	| Geometry
	| Material
	| Surface<R>
	| Light<R>
	| Socket<R>
	| Joint<R>
	| InstanceGroup<R>
	| Track<R>
	| Cue
	| Camera<R>
	| Shot<R>
	| Control<R>;

export type LocalRow = RecordData<LocalId> & {
	readonly id: LocalId;
	readonly label: string;
	readonly enabled: boolean;
};

// Provider and manual fragments use exactly the same local-only vocabulary.
export interface Fragment {
	readonly kind: 'fragment';
	readonly rows: readonly LocalRow[];
}

export interface Placement {
	readonly invocation: Invocation;
	readonly fragment: Fragment;
}

export type Plan = {
	readonly seed: number;
	readonly durationS: number;
	readonly fps: number;
	readonly placements: readonly Placement[];
} & (
	| { readonly scope: 'create' | 'replace'; readonly world: World }
	| { readonly scope: 'edit' | 'add' | 'revise-shot'; readonly world?: Partial<World> }
);

export interface Provider {
	readonly implementation: string;
	readonly version: string;
	readonly contract: string;
	readonly minor: number;
	readonly revision: string;
}

// Flat records preserve nested provenance through an optional parent invocation.
// Provider identity is supplied by the approved route, never by its fragment.
export interface ChildBinding {
	readonly input: string;
	readonly choice: string;
}

export interface Origin<R> {
	readonly invocation: Invocation;
	readonly parent?: Invocation;
	readonly provider: Provider;
	readonly seed: number;
	readonly generatedFingerprint?: string;
	readonly children?: readonly ChildBinding[];
	readonly placement?: {
		readonly attachment: Frame;
		readonly detail: 'draft' | 'standard' | 'fine';
	};
	readonly arguments: readonly { readonly key: LocalId; readonly input: Input<R> }[];
	readonly outputs: readonly LogicalKey[];
	readonly buildRevision: number;
	readonly removed: readonly LogicalKey[];
}

// A publisher derives this from an approved invocation receipt and the call
// arguments. The compiler derives outputs from the admitted fragments.
export type ApprovedOrigin = Omit<Origin<LogicalKey>, 'outputs' | 'removed'>;

type Row<R> = RecordData<R> & {
	readonly key: LogicalKey;
	readonly label: string;
	readonly enabled: boolean;
	readonly origin?: Invocation;
	readonly overrides: readonly LocalId[];
};

// A typed view of Golden rows and timeline items. IDs and enabled state come
// from node metadata. Neither these views nor their lookup indices are saved.
export type AuthoredRow = Row<NodeUuid> & { readonly uuid: NodeUuid };
export type CapturedRow = Row<Handle> & { readonly handle: Handle };

interface Scene<R> {
	readonly world: World;
	readonly durationS: number;
	readonly fps: number;
	readonly seed: number;
	readonly origins: readonly Origin<R>[];
}

export interface AuthoredScene extends Scene<NodeUuid> {
	readonly rows: readonly AuthoredRow[];
}

export interface Snapshot extends Scene<Handle> {
	readonly rows: readonly CapturedRow[];
}

// Review needs existing identities, local entity poses and occupied track
// intervals. The remaining fields on the captured rows stay with the host.
export type CapturedMember = Pick<CapturedRow, 'key' | 'handle' | 'label' | 'enabled'> &
	(
		| Entity<Handle>
		| (Pick<Track<Handle>, 'kind' | 'property' | 'interval' | 'blend'> & {
				readonly target: Target<Handle> | { readonly role: 'camera'; readonly camera?: Handle };
		  })
		| (Frame & { readonly kind: 'socket' })
		| Omit<Joint<Handle>, 'owner'>
		| { readonly kind: Exclude<CapturedRow['kind'], 'entity' | 'track' | 'socket' | 'joint'> }
	);

export interface CompositionSnapshot extends Pick<Snapshot, 'seed' | 'durationS' | 'fps'> {
	readonly rows: readonly CapturedMember[];
	readonly origins: readonly Pick<Origin<Handle>, 'invocation'>[];
}
