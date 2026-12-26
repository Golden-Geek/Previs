import type { Handle } from '../identity.ts';
import type { PlanningIntent } from '../planning.ts';
import type { RevisionReference, TrackFormat } from '../revision.ts';
import type { CapturedMember, Vec3 } from '../types.ts';
import type { CaptureReader, CaptureValue, SceneCapture } from './capture.ts';
import { readScene } from './read-scene.ts';
import type { captureForProviders } from './reviewed-capture.ts';

type Scene = ReturnType<typeof captureForProviders>;
type Refs = readonly { alias: string; row: CapturedMember }[];

const recordKinds = new Set([
	'entity',
	'geometry',
	'material',
	'surface',
	'light',
	'socket',
	'joint',
	'group',
	'control',
	'camera',
	'shot',
	'track'
]);

const tokens = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export function briefNames(brief: string) {
	const words = ' ' + tokens(brief).join(' ') + ' ';
	return (label: string) => {
		const name = tokens(label).join(' ');
		return !!name && words.includes(' ' + name + ' ');
	};
}

export function revisionReferences(
	scene: Scene,
	intent: PlanningIntent,
	base: Refs
): RevisionReference[] {
	if (intent.scope !== 'edit' && intent.scope !== 'revise-shot') return [];
	const names = briefNames(intent.brief);
	const selected = new Set(scene.selected);
	const byHandle = new Map(scene.rows.map((row) => [row.handle, row]));
	const named = (row: CapturedMember) => names(row.label);
	const admitted = (row: CapturedMember) =>
		intent.scope === 'revise-shot'
			? row.kind === 'camera' || row.kind === 'shot'
			: recordKinds.has(row.kind);
	const relatedTrack = (row: CapturedMember) => {
		if (row.kind !== 'track' || row.target.role !== 'row') return false;
		const target = byHandle.get(row.target.entity);
		return selected.has(row.target.entity) || (!selected.size && !!target && named(target));
	};
	const candidates = scene.rows.filter(admitted);
	const editable = candidates.filter(
		(row) => selected.has(row.handle) || relatedTrack(row) || (!selected.size && named(row))
	);
	const mutable = new Set(editable.map(({ handle }) => handle));
	const parents = new Set(
		editable.flatMap((row) => (row.kind === 'entity' && row.parent ? [row.parent] : []))
	);
	const anchors = candidates.filter(
		(row) =>
			row.kind === 'entity' && !mutable.has(row.handle) && (named(row) || parents.has(row.handle))
	);
	const aliases = new Map(base.map(({ row, alias }) => [row.handle, alias]));
	let next = 1;
	return [...editable, ...anchors].slice(0, 32).map((row) => ({
		alias: aliases.get(row.handle) ?? 'r' + next++,
		row,
		editable: mutable.has(row.handle)
	}));
}

function field(reader: CaptureReader, row: Handle, name: string) {
	return reader.fields(row).find(({ at }) => at.fields.length === 1 && at.fields[0] === name)
		?.value;
}

function link(reader: CaptureReader, row: Handle, name: string) {
	const value = field(reader, row, name);
	return value?.kind === 'reference' && !value.unavailable && !value.target?.fields.length
		? value.target?.handle
		: undefined;
}

const scaled = (value: Vec3, unit: number) => value.map((lane) => lane * unit);

function endpoint(value: CaptureValue | undefined, unit: number) {
	if (value?.kind === 'float') return value.value * unit;
	if (value?.kind === 'vec3') return scaled(value.value, unit);
	return undefined;
}

export function describeRevision(
	snapshot: SceneCapture,
	refs: readonly RevisionReference[],
	unit: number,
	label: (value: string) => string
) {
	const { reader, records } = readScene(snapshot);
	const trackFormats: (TrackFormat & { alias: string })[] = [];
	const aliases = new Map(refs.map(({ alias, row }) => [row.handle, alias]));
	const geometry = new Set(records.get('geometry'));
	const surfaces = new Map<Handle, Handle[]>();
	for (const item of records.get('surface') ?? []) {
		if (!reader.isEnabled(item)) continue;
		const owner = link(reader, item, 'entity');
		if (!owner || !aliases.has(owner)) continue;
		const list = surfaces.get(owner) ?? [];
		list.push(item);
		surfaces.set(owner, list);
	}
	const describeGeometry = (item: Handle) => {
		const shape = field(reader, item, 'shape');
		const size = field(reader, item, 'size');
		return {
			...(shape?.kind === 'enum' && { shape: shape.value }),
			...(size?.kind === 'vec3' && { size: scaled(size.value, unit) })
		};
	};
	const targets = refs.map(({ alias, row, editable }) => {
		const base = { alias, type: row.kind, label: label(row.label), editable, enabled: row.enabled };
		if (row.kind === 'entity') {
			return {
				...base,
				parent: row.parent && aliases.get(row.parent),
				position: scaled(row.position, unit),
				rotation: row.rotation,
				pivot: scaled(row.pivot, unit),
				scale: row.scale,
				geometry: (surfaces.get(row.handle) ?? []).slice(0, 4).map((surface) => {
					const item = link(reader, surface, 'geometry');
					const dimensions = field(reader, surface, 'dimensions');
					return {
						...(item && geometry.has(item) && describeGeometry(item)),
						...(dimensions?.kind === 'vec3' && { dimensions: scaled(dimensions.value, unit) })
					};
				})
			};
		}
		if (row.kind === 'geometry') return { ...base, ...describeGeometry(row.handle) };
		if (row.kind === 'track') {
			const channel = field(reader, row.handle, 'channel');
			const units = field(reader, row.handle, 'unit');
			if (
				channel?.kind !== 'enum' ||
				units?.kind !== 'enum' ||
				(channel.value !== 'number' && channel.value !== 'vector' && channel.value !== 'rotation')
			)
				return base;
			trackFormats.push({ alias, channel: channel.value, unit: units.value });
			const scalar = channel.value === 'number';
			const scale = units.value === 'm' ? unit : 1;
			return {
				...base,
				...(row.target.role === 'row' && { target: aliases.get(row.target.entity) }),
				property: label(row.property),
				channel: channel.value,
				unit: label(units.value),
				interval: row.interval,
				blend: row.blend,
				from: endpoint(field(reader, row.handle, scalar ? 'from_number' : 'from_vector'), scale),
				to: endpoint(field(reader, row.handle, scalar ? 'to_number' : 'to_vector'), scale)
			};
		}
		return base;
	});
	return { targets, trackFormats };
}
