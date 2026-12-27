import type { Cost } from '../cost.ts';
import {
	invocation,
	localId,
	logicalKey,
	parseLogicalKey,
	type Handle,
	type LogicalKey
} from '../identity.ts';
import { sceneCapacity } from '../provider-limits.ts';
import { providerScale } from '../provider-units.ts';
import type { CapturedMember, CompositionSnapshot } from '../types.ts';
import type { Capture } from '../validate.ts';
import type { SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';

const nanos = 1e9;

export function captureForProviders(input: SceneCapture, capture = readScene(input)) {
	const { reader, records, occupied, invocations, basis } = capture;
	if (!input.timeline || !Number.isInteger(basis.fps) || basis.durationS <= 0)
		throw Error('Use a Previs Scene with a bound timeline.');
	let fallback = 'captured';
	while (invocations.has(fallback)) fallback += '-row';
	const owner = invocation(fallback);
	const keys = new Set<LogicalKey>();
	function identify(item: Handle) {
		const field = reader
			.fields(item)
			.find(({ at }) => at.fields.length === 1 && at.fields[0] === 'key');
		const value = field?.value.kind === 'str' ? field.value.value : '';
		let key = logicalKey(owner, localId(item));
		if (value) {
			try {
				const authored = parseLogicalKey(value);
				if (!keys.has(authored)) key = authored;
			} catch {
				// A manually added row can have an empty or legacy key.
			}
		}
		keys.add(key);
		return { key, handle: item, label: reader.item(item).label, enabled: reader.isEnabled(item) };
	}
	const link = (row: Handle, name: string) => {
		const field = reader
			.fields(row)
			.find(({ at }) => at.fields.length === 1 && at.fields[0] === name);
		return field?.value.kind === 'reference' &&
			!field.value.unavailable &&
			!field.value.target?.fields.length
			? field.value.target?.handle
			: undefined;
	};
	const rows: CapturedMember[] = [];
	for (const [kind, items] of records) {
		if (kind === 'origin' || kind === 'track') continue;
		for (const row of items) {
			const identity = identify(row);
			if (kind === 'entity') {
				const parent = reader.parentRow(row);
				rows.push({
					...identity,
					kind,
					...(parent ? { parent } : {}),
					position: reader.value(row, 'vec3', 'position'),
					rotation: reader.value(row, 'vec3', 'rotation'),
					pivot: reader.value(row, 'vec3', 'pivot'),
					scale: reader.value(row, 'float', 'scale')
				});
			} else if (kind === 'joint') {
				const child = link(row, 'child');
				rows.push({
					...identity,
					kind,
					...(child ? { child } : {}),
					position: reader.value(row, 'vec3', 'position'),
					rotation: reader.value(row, 'vec3', 'rotation'),
					axis: reader.value(row, 'vec3', 'axis'),
					minDeg: reader.value(row, 'float', 'min_deg'),
					maxDeg: reader.value(row, 'float', 'max_deg')
				});
			} else if (kind === 'socket') {
				rows.push({
					...identity,
					kind,
					position: reader.value(row, 'vec3', 'position'),
					rotation: reader.value(row, 'vec3', 'rotation')
				});
			} else rows.push({ ...identity, kind });
		}
	}
	for (const clip of reader.roots) {
		if (clip.root !== 'clip' || !reader.isEnabled(clip.handle)) continue;
		const startS = Number(clip.startNs) / nanos;
		const endS = startS + Number(clip.lengthNs) / nanos;
		for (const row of reader.rows(clip.handle, 'tracks')) {
			if (!reader.isEnabled(row)) continue;
			const role = reader.value(row, 'enum', 'role');
			const entity = link(row, 'target');
			const camera = link(row, 'camera');
			if (role === 'row' && !entity) continue;
			rows.push({
				...identify(row),
				kind: 'track',
				target:
					role === 'row'
						? { role, entity: entity! }
						: role === 'camera'
							? { role, ...(camera ? { camera } : {}) }
							: { role: 'global' },
				property: localId(reader.value(row, 'str', 'property')),
				interval: { startS, endS },
				blend: reader.value(row, 'enum', 'blend') === 'add' ? 'add' : 'override'
			});
		}
	}
	const origins = (records.get('origin') ?? []).map((row, i) => {
		const key = reader.value(row, 'str', 'key');
		return { invocation: invocation(key || `${owner}-origin-${i}`) };
	});
	return {
		...basis,
		atS: Math.max(0, Math.min(basis.durationS, Number(input.timeline.atNs ?? '0') / nanos)),
		metresPerUnit: providerScale(
			reader.value(reader.settings, 'float', 'world', 'meters_per_unit')
		),
		rows,
		origins,
		occupied,
		settings: reader.settings,
		selected: [...(input.selected ?? [])].slice(0, 64)
	};
}

export function compositionCapture(
	data: CompositionSnapshot & { settings: Handle; occupied: readonly Handle[] }
): Capture {
	return {
		settings: data.settings,
		occupied: data.occupied,
		snapshot: data,
		cues: new Map(),
		clips: new Map(),
		appendTimeline: true
	};
}

export function compositionLimits(data: CompositionSnapshot, sampling: boolean): Cost {
	const remaining = (kind: CapturedMember['kind'], limit: number) =>
		Math.max(0, limit - data.rows.filter((row) => row.kind === kind).length);
	return {
		inputBytes: 240 * 1024,
		outputBytes: 240 * 1024,
		nodes: 3072,
		links: 4096,
		changes: 4096,
		transforms: Math.min(sampling ? 64 : sceneCapacity, remaining('entity', sceneCapacity)),
		drawables: remaining('surface', remaining('light', sceneCapacity)),
		components: 384,
		depth: 64,
		instances: sceneCapacity,
		geometryBytes: 0,
		lights: 0,
		tracks: 128,
		keys: 512,
		samples: 256
	};
}
