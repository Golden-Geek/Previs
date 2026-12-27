import type { Address, Change, Literal, Proposal } from './changes.ts';
import { bytes, type Budget } from './cost.ts';
import { handle, localId, type Handle, type Invocation, type LogicalKey } from './identity.ts';
import type { Member } from './index.ts';
import type { PreparedOrigin } from './origins.ts';
import type {
	Color,
	Control,
	Frame,
	Input,
	Interval,
	Plan,
	Target,
	Track,
	Vec3,
	World
} from './types.ts';
import type { Capture } from './validate.ts';

type Emit = (change: Change) => void;
type Create<R> = (parent: Address, label: string) => Fields<R>;
type Resolve<R = LogicalKey> = (key: R) => Address;
type Assignment = Extract<Change, { kind: 'set' | 'reference' }>;

// Every declaration path is selected here by the package. User strings,
// override names and enum choices appear only as values.
class Fields<R = LogicalKey> {
	readonly root: Handle;
	private readonly emit: Emit;
	private readonly create: Create<R>;
	private readonly resolve: Resolve<R>;
	private readonly path: readonly string[];

	constructor(
		root: Handle,
		emit: Emit,
		create: Create<R>,
		resolve: Resolve<R>,
		path: readonly string[] = []
	) {
		this.root = root;
		this.emit = emit;
		this.create = create;
		this.resolve = resolve;
		this.path = path;
	}
	address(...fields: string[]): Address {
		return { handle: this.root, fields: [...this.path, ...fields].map(localId) };
	}
	folder(name: string) {
		return new Fields(this.root, this.emit, this.create, this.resolve, [...this.path, name]);
	}
	row(name: string, label: string) {
		return this.create(this.address(name), label);
	}
	set(name: string, value: Literal) {
		this.emit({ kind: 'set', at: this.address(name), value });
	}
	float(name: string, value: number) {
		this.set(name, { kind: 'float', value });
	}
	int(name: string, value: number) {
		this.set(name, { kind: 'int', value });
	}
	text(name: string, value: string) {
		this.set(name, { kind: 'str', value });
	}
	choice(name: string, value: string) {
		this.set(name, { kind: 'enum', value });
	}
	bool(name: string, value: boolean) {
		this.set(name, { kind: 'bool', value });
	}
	vec(name: string, value: Vec3) {
		this.set(name, { kind: 'vec3', value });
	}
	color(name: string, value: Color) {
		this.set(name, { kind: 'color', value });
	}
	link(name: string, key: R) {
		this.reference(name, this.resolve(key));
	}
	reference(name: string, target: Address) {
		this.emit({ kind: 'reference', at: this.address(name), target });
	}
	input(input: Input<R>) {
		this.emit(inputAssignment(this.address(valueFields[input.kind]), input, this.resolve));
	}
	frame(value: Frame) {
		this.vec('position', value.position);
		this.vec('rotation', value.rotation);
	}
	interval(value: Interval) {
		this.float('start_s', value.startS);
		this.float('end_s', value.endS);
	}
}

const valueFields = {
	number: 'number_value',
	integer: 'integer_value',
	bool: 'bool_value',
	enum: 'selected',
	color: 'color_value',
	vector: 'vector_value',
	reference: 'reference_value'
} as const;

function inputAssignment<R>(at: Address, input: Input<R>, resolve: Resolve<R>): Assignment {
	switch (input.kind) {
		case 'number':
			return { kind: 'set', at, value: { kind: 'float', value: input.value } };
		case 'integer':
			return { kind: 'set', at, value: { kind: 'int', value: input.value } };
		case 'bool':
			return { kind: 'set', at, value: { kind: 'bool', value: input.value } };
		case 'enum':
			return { kind: 'set', at, value: { kind: 'str', value: input.value } };
		case 'color':
			return { kind: 'set', at, value: { kind: 'color', value: input.value } };
		case 'vector':
			return { kind: 'set', at, value: { kind: 'vec3', value: input.value } };
		case 'reference':
			return { kind: 'reference', at, target: resolve(input.value) };
	}
}

function addressKey(at: Address) {
	return [at.handle, ...at.fields].join('/');
}

function world(out: Fields, w: World) {
	const ground = out.folder('ground');
	ground.bool('enabled', w.ground.enabled);
	ground.float('height', w.ground.height);
	ground.color('color', w.ground.color);
	const grid = out.folder('grid');
	grid.bool('enabled', w.grid.enabled);
	grid.float('spacing', w.grid.spacing);
	const background = out.folder('background');
	background.bool('enabled', w.background.kind !== 'clear');
	background.choice('kind', w.background.kind);
	if (w.background.kind === 'gradient') {
		background.color('top', w.background.top);
		background.color('bottom', w.background.bottom);
	} else if (w.background.kind === 'texture') background.text('resource', w.background.resource);
	const fog = out.folder('fog');
	fog.bool('enabled', w.fog.enabled);
	fog.float('density', w.fog.density);
	fog.color('color', w.fog.color);
	const light = out.folder('lighting');
	light.bool('enabled', w.lighting.enabled);
	light.color('ambient', w.lighting.ambient);
	light.float('intensity', w.lighting.intensity);
	out.bool('shadows', w.shadows);
	out.bool('horizon', w.horizon);
	out.vec('gravity_direction', w.gravityDirection);
}

function inputValue(out: Fields, input: Input<LogicalKey>) {
	out.choice('type', input.kind);
	if ('unit' in input) out.choice('unit', input.unit);
	switch (input.kind) {
		case 'number':
			out.float('minimum', input.min);
			out.float('maximum', input.max);
			break;
		case 'integer':
			out.int('minimum_int', input.min);
			out.int('maximum_int', input.max);
			break;
		case 'enum':
			for (const option of input.choices) out.row('choices', option).text('key', option);
			break;
		case 'vector':
			out.vec('minimum_vector', input.min);
			out.vec('maximum_vector', input.max);
			break;
	}
	out.input(input);
}

function control(out: Fields, { input, binding }: Control<LogicalKey>) {
	inputValue(out, input);
	out.choice('mode', binding.mode);
	if (binding.mode === 'live') {
		out.link('target', binding.target);
		out.text('property', binding.property);
	} else out.text('argument', binding.argument);
}

type RenderTarget<R> = Target<R> | { readonly role: 'camera'; readonly camera?: never };

function segment<R>(
	out: Fields<R>,
	row: Track<R, RenderTarget<R>>,
	index: number,
	segmentIndex = index
) {
	const a = row.keys[index]!,
		b = row.keys[index + 1];
	out.int('segment', segmentIndex);
	out.interval({ startS: a.timeS, endS: b?.timeS ?? row.interval.endS });
	out.choice('role', row.target.role);
	if (row.target.role === 'row') out.link('target', row.target.entity);
	if (row.target.role === 'camera' && row.target.camera) out.link('camera', row.target.camera);
	if (row.cue) out.link('cue', row.cue);
	out.text('property', row.property);
	out.choice('channel', row.channel);
	out.choice('space', row.space);
	out.choice('unit', row.unit);
	out.choice('interpolation', row.interpolation);
	out.choice('blend', row.blend);
	out.bool('loop', row.loop);
	const end = b ?? a;
	if (typeof a.value === 'number' && typeof end.value === 'number') {
		out.float('from_number', a.value);
		out.float('to_number', end.value);
	} else if (typeof a.value !== 'number' && typeof end.value !== 'number') {
		out.vec('from_vector', a.value);
		out.vec('to_vector', end.value);
	}
}

export type MotionTrack = Track<Handle, RenderTarget<Handle>> & {
	readonly key: LogicalKey;
	readonly label: string;
	readonly segmentIndex?: number;
};

export interface MotionClip {
	readonly label: string;
	readonly startFrame: number;
	readonly endFrame: number;
	readonly tracks: readonly MotionTrack[];
}

export function appendMotionLayers(
	layers: readonly { readonly label: string; readonly clips: readonly MotionClip[] }[],
	occupied: readonly Handle[]
): Proposal {
	const changes: Change[] = [];
	const used = new Set(occupied);
	let next = 0;
	function allocate() {
		let id: Handle;
		do id = handle('motion' + next++);
		while (used.has(id));
		used.add(id);
		return id;
	}
	const emit = (change: Change) => changes.push(change);
	const resolve = (handle: Handle): Address => ({ handle, fields: [] });
	function create(parent: Address, label: string): Fields<Handle> {
		const id = allocate();
		emit({ kind: 'create', handle: id, parent, branch: 'row', label });
		return new Fields(id, emit, create, resolve);
	}
	const timelineAppend = layers.map(({ label, clips }) => ({
		handle: allocate(),
		label,
		clips: clips.map(({ tracks, ...timing }) => {
			const handle = allocate();
			const payload = new Fields(handle, emit, create, resolve);
			for (const track of tracks) {
				const row = payload.row('tracks', track.label);
				row.text('key', track.key);
				segment(row, track, 0, track.segmentIndex);
			}
			return { handle, ...timing };
		})
	}));
	return { timelineAppend, changes };
}

function write(out: Fields, row: Member, index: number) {
	out.text('key', row.key);
	switch (row.kind) {
		case 'entity':
			out.frame(row);
			out.vec('pivot', row.pivot);
			out.float('scale', row.scale);
			break;
		case 'geometry': {
			out.vec('center', row.bounds.center);
			out.vec('size', row.bounds.size);
			const shape = row.shape;
			out.choice('shape', shape.kind);
			if (shape.kind === 'rounded') out.float('radius', shape.radius);
			if (shape.kind === 'ring') out.float('thickness', shape.thickness);
			if (shape.kind === 'beam') {
				out.vec('start', shape.start);
				out.vec('end', shape.end);
			}
			if (shape.kind === 'resource') {
				out.text('resource', shape.resource);
				out.float('bytes', shape.bytes);
			}
			break;
		}
		case 'material':
			out.color('color', row.color);
			out.float('roughness', row.roughness);
			out.float('emission', row.emission);
			break;
		case 'surface':
			out.link('entity', row.entity);
			out.link('geometry', row.geometry);
			out.link('material', row.material);
			out.vec('dimensions', row.dimensions);
			out.bool('visible', row.visible);
			out.bool('casts_shadow', row.castsShadow);
			out.bool('receives_shadow', row.receivesShadow);
			break;
		case 'light':
			out.link('entity', row.entity);
			out.choice('source', row.source);
			out.color('color', row.color);
			out.float('intensity', row.intensity);
			out.float('range', row.range);
			out.bool('visible', row.visible);
			out.bool('casts_shadow', row.castsShadow);
			break;
		case 'socket':
		case 'joint':
			out.link('owner', row.owner);
			out.frame(row);
			if (row.kind === 'joint') {
				if (row.child) out.link('child', row.child);
				out.vec('axis', row.axis);
				out.float('min_deg', row.minDeg);
				out.float('max_deg', row.maxDeg);
			}
			break;
		case 'group':
			out.link('prototype', row.prototype);
			// Golden integers are signed. Keep the 32 seed bits unchanged.
			out.int('seed', row.seed | 0);
			out.choice('layout', row.layout.kind);
			if (row.layout.kind === 'spacing') out.vec('step', row.layout.step);
			else for (const point of row.layout.points) out.row('points', 'Point').vec('position', point);
			for (const item of row.members) {
				const child = out.row('members', item.key);
				child.text('key', item.key);
				child.link('entity', item.entity);
				for (const override of [...item.overrides].sort())
					child.row('overrides', override).text('property', override);
			}
			break;
		case 'cue':
			out.text('title', row.label);
			out.float('at_s', row.atS);
			out.bool('cut', row.cut);
			break;
		case 'camera':
			out.link('rig', row.rig);
			out.float('fov_y_deg', row.fovYDeg);
			out.float('near', row.near);
			out.float('far', row.far);
			out.float('focus', row.focus);
			break;
		case 'shot':
			out.link('camera', row.camera);
			if (row.cue) out.link('cue', row.cue);
			for (const target of row.targets) out.row('targets', 'Target').link('entity', target);
			out.interval(row.interval);
			out.choice('framing', row.framing);
			out.float('margin', row.margin);
			break;
		case 'control':
			control(out, row);
			break;
		case 'track':
			segment(out, row, index);
			break;
		default:
			row satisfies never;
	}
}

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
	shot: 'shots'
} as const;

type ClipPlacement = NonNullable<Proposal['timelineAppend']>[number]['clips'][number];
type LayerPlacement = { handle: Handle; label: string; clips: ClipPlacement[] };

function timelinePlacement(
	layers: LayerPlacement[],
	allocate: () => Handle,
	row: Extract<Member, { kind: 'track' }>,
	index: number,
	plan: Plan
) {
	const startFrame = Math.round(row.keys[index]!.timeS * plan.fps);
	const endFrame = Math.round((row.keys[index + 1]?.timeS ?? row.interval.endS) * plan.fps);
	if (
		!Number.isSafeInteger(startFrame) ||
		!Number.isSafeInteger(endFrame) ||
		startFrame < 0 ||
		startFrame >= endFrame ||
		endFrame > Math.round(plan.durationS * plan.fps)
	)
		throw Error('Motion clip must span at least one frame in the sequence');
	for (const layer of layers) {
		const same = layer.clips.find(
			(clip) => clip.startFrame === startFrame && clip.endFrame === endFrame
		);
		if (same) return same;
	}
	// Clips in one lane must not crossfade distinct properties or additive
	// tracks just because their authored intervals overlap.
	let layer = layers.find(({ clips }) =>
		clips.every((clip) => clip.endFrame <= startFrame || clip.startFrame >= endFrame)
	);
	if (!layer) {
		if (layers.length >= 16) throw Error('Too many simultaneous motion lanes for one review');
		layer = { handle: allocate(), label: row.label, clips: [] };
		layers.push(layer);
	}
	if (layers.reduce((count, item) => count + item.clips.length, 0) >= 192)
		throw Error('Too many motion clips for one review');
	const clip = { handle: allocate(), label: row.label, startFrame, endFrame };
	layer.clips.push(clip);
	return clip;
}

export function* diff(
	plan: Plan,
	graph: ReadonlyMap<LogicalKey, Member>,
	capture: Capture,
	budget: Budget,
	origins: readonly PreparedOrigin[]
): Generator<void, Proposal> {
	const changes: Change[] = [];
	let batchStart = 0;
	const batchSize = 192;
	const initial = new Map<string, Assignment>();
	const emit: Emit = (change) => {
		let edit = change;
		if (change.kind === 'set' || change.kind === 'reference') {
			const key = addressKey(change.at);
			edit = initial.get(key) ?? change;
			initial.delete(key);
		}
		budget.edit(edit);
		changes.push(edit);
	};
	const occupied = new Set<Handle>();
	const reserve = (id: Handle) => {
		if (occupied.has(handle(id))) throw new Error('Duplicate captured handle ' + id);
		occupied.add(id);
	};
	reserve(capture.settings);
	for (const row of capture.snapshot?.rows ?? []) reserve(row.handle);
	for (const id of capture.cues.values()) reserve(id);
	for (const ids of capture.clips.values()) for (const id of ids) reserve(id);
	for (const id of capture.occupied ?? []) occupied.add(handle(id));
	const outputs = new Map<LogicalKey, Fields[]>();
	const captured = new Map(capture.snapshot?.rows.map((row) => [row.key, row.handle]));
	function resolve(key: LogicalKey): Address {
		const output = outputs.get(key);
		const existing = captured.get(key) ?? capture.staticInsertion?.links?.get(key)?.handle;
		if (!output && existing) return { handle: existing, fields: [] };
		if (!output || output.length !== 1) throw new Error('Ambiguous reference to ' + key);
		return output[0]!.address();
	}
	let next = 0;
	function allocate() {
		let id: Handle;
		do {
			id = handle('new' + next++);
		} while (occupied.has(id));
		return id;
	}
	function create(parent: Address, label: string): Fields {
		const id = allocate();
		emit({ kind: 'create', handle: id, parent, branch: 'row', label });
		return new Fields(id, emit, create, resolve);
	}
	const timelineAppend: LayerPlacement[] = [];
	const allocateTimeline = () => {
		budget.charge('nodes');
		return allocate();
	};
	const fields = (id: Handle) => new Fields(id, emit, create, resolve);
	const settings = fields(capture.settings);
	if (plan.scope === 'create') {
		settings.int('seed', plan.seed | 0);
		settings.float('duration_s', plan.durationS);
		settings.float('fps', plan.fps);
		world(settings.folder('world'), plan.world);
	}
	const originRows = new Map<Invocation, Fields>();
	for (const origin of origins)
		originRows.set(origin.invocation, settings.row('origins', origin.invocation));
	function createEntity(row: Extract<Member, { kind: 'entity' }>) {
		if (outputs.has(row.key)) return;
		const parent = row.parent && graph.get(row.parent);
		if (parent?.kind === 'entity') createEntity(parent);
		const container = row.parent ? resolve(row.parent) : settings.address('entities');
		outputs.set(row.key, [create(container, row.label)]);
	}
	// Assign handles in canonical key order with each entity's parent created first.
	// All forward references are resolved before emitting assignments.
	for (const key of [...graph.keys()].sort()) {
		const row = graph.get(key)!;
		if (row.kind === 'cue') {
			const cue = capture.cues.get(key);
			if (!cue) throw new Error('Missing cue slot ' + key);
			outputs.set(key, [fields(cue)]);
		} else if (row.kind === 'track') {
			const count = Math.max(1, row.keys.length - 1);
			const clips = capture.appendTimeline
				? Array.from(
						{ length: count },
						(_, index) =>
							timelinePlacement(timelineAppend, allocateTimeline, row, index, plan).handle
					)
				: capture.clips.get(key);
			if (!clips || clips.length !== count) throw new Error('Missing clip slots ' + key);
			outputs.set(
				key,
				clips.map((clip) => fields(clip).row('tracks', row.label))
			);
		} else if (row.kind === 'entity') createEntity(row);
		else outputs.set(key, [settings.row(collections[row.kind], row.label)]);
	}
	const bindings: Change[] = [];
	for (const [key, items] of outputs) {
		const row = graph.get(key)!;
		if (row.kind !== 'control' || row.binding.mode !== 'live' || !row.enabled) continue;
		// The validator admits only fixed property paths. Initialize the
		// target from the exposed value and keep the binding on the control.
		const anchor = { ...resolve(row.binding.target), fields: [row.binding.property] };
		const member = items[0]!.address(valueFields[row.input.kind]);
		initial.set(addressKey(anchor), inputAssignment(anchor, row.input, resolve));
		bindings.push({ kind: 'bind', anchor, member });
	}
	for (const [key, items] of outputs) {
		const row = graph.get(key)!;
		for (const [i, out] of items.entries()) {
			if (!row.enabled || row.kind === 'cue')
				emit({ kind: 'enable', at: out.address(), enabled: row.enabled });
			write(out, row, i);
			const origin = originRows.get(row.invocation);
			if (origin && row.kind === 'entity') out.reference('origin', origin.address());
			if (changes.length - batchStart >= batchSize) {
				batchStart = changes.length;
				yield;
			}
		}
	}
	for (const origin of origins) {
		const out = originRows.get(origin.invocation)!;
		out.text('key', origin.invocation);
		if (origin.parent) out.reference('parent', originRows.get(origin.parent)!.address());
		out.text('implementation', origin.provider.implementation);
		out.text('version', origin.provider.version);
		out.text('contract', origin.provider.contract);
		out.int('minor', origin.provider.minor);
		out.text('revision', origin.provider.revision);
		out.int('seed', origin.seed | 0);
		out.int('build_revision', origin.buildRevision);
		if (origin.generatedFingerprint) out.text('generated_fingerprint', origin.generatedFingerprint);
		if (origin.placement) {
			out.bool('has_placement', true);
			out.vec('attachment_position', origin.placement.attachment.position);
			out.vec('attachment_rotation', origin.placement.attachment.rotation);
			out.choice('detail', origin.placement.detail);
		}
		for (const argument of origin.arguments) {
			const item = out.row('arguments', argument.key);
			item.text('key', argument.key);
			inputValue(item, argument.input);
		}
		for (const { input, choice } of origin.children ?? []) {
			const item = out.row('arguments', input);
			item.text('key', 'child:' + input);
			item.text('child_input', input);
			item.text('child_choice', choice);
		}
		for (const { key } of origin.outputs) {
			for (const member of outputs.get(key)!) {
				const item = out.row('outputs', key);
				item.text('key', key);
				item.reference('member', member.address());
				if (changes.length - batchStart >= batchSize) {
					batchStart = changes.length;
					yield;
				}
			}
		}
	}
	if (initial.size) throw Error('A live control targets an unwritten property');
	for (const binding of bindings) emit(binding);
	if (!timelineAppend.length) return { changes };
	for (const layer of timelineAppend) layer.clips.sort((a, b) => a.startFrame - b.startFrame);
	budget.charge('outputBytes', bytes(',"timelineAppend":' + JSON.stringify(timelineAppend)));
	return { changes, timelineAppend };
}
