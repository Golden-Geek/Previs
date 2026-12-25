import { localId, type LocalId } from '../identity.ts';
import type { Color, Entity, LocalRow, Shape, Surface, Vec3 } from '../types.ts';

export const zero: Vec3 = [0, 0, 0];

export function transform(
	id: string,
	label: string,
	frame: Partial<Omit<Entity<LocalId>, 'kind'>> = {},
	enabled = true
): LocalRow {
	return {
		id: localId(id),
		kind: 'entity',
		label,
		enabled,
		position: zero,
		rotation: zero,
		pivot: zero,
		scale: 1,
		...frame
	};
}

export function geometry(
	id: string,
	label: string,
	shape: Shape,
	size: Vec3,
	center = zero
): LocalRow {
	return {
		id: localId(id),
		kind: 'geometry',
		label,
		enabled: true,
		shape,
		bounds: { center, size }
	};
}

export function material(
	id: string,
	label: string,
	color: Color = [0.75, 0.53, 0.27, 1]
): LocalRow {
	return {
		id: localId(id),
		kind: 'material',
		label,
		enabled: true,
		color,
		roughness: 0.5,
		emission: 0
	};
}

export function surface(
	id: string,
	label: string,
	links: Pick<Surface<LocalId>, 'entity' | 'geometry' | 'material' | 'dimensions'>,
	flags: Partial<Pick<Surface<LocalId>, 'visible' | 'castsShadow' | 'receivesShadow'>> = {},
	enabled = true
): LocalRow {
	return {
		id: localId(id),
		kind: 'surface',
		label,
		enabled,
		visible: true,
		castsShadow: true,
		receivesShadow: true,
		...links,
		...flags
	};
}
