import type { FeatureContracts } from '@golden/sdk';
import { providerKeys } from './provider-limits.ts';

type Recipe = FeatureContracts[typeof providerKeys.recipe]['output'];
type WireTrack = Recipe['tracks'][number];
type WireRow = Recipe['rows'][number] | WireTrack;

export function providerScale(metresPerUnit = 1) {
	if (!(metresPerUnit > 0) || !Number.isFinite(metresPerUnit)) throw Error('Invalid scene scale');
	return metresPerUnit;
}

export function scaleTrack(row: WireTrack, factor: number): WireTrack {
	return row.channel === 'vector'
		? {
				...row,
				keys: row.keys.map((key) => ({ ...key, value: key.value.map((value) => value * factor) }))
			}
		: row;
}

export function scaleRecipeRow(row: WireRow, factor: number): WireRow {
	const vector = (value: readonly number[]) => value.map((lane) => lane * factor);
	switch (row.kind) {
		case 'entity':
			return { ...row, position: vector(row.position), pivot: vector(row.pivot) };
		case 'geometry': {
			const { shape } = row;
			return {
				...row,
				shape:
					shape.kind === 'rounded'
						? { ...shape, radius: shape.radius * factor }
						: shape.kind === 'ring'
							? { ...shape, thickness: shape.thickness * factor }
							: shape,
				bounds: { center: vector(row.bounds.center), size: vector(row.bounds.size) }
			};
		}
		case 'surface':
			return { ...row, dimensions: vector(row.dimensions) };
		case 'socket':
		case 'joint':
			return { ...row, position: vector(row.position) };
		case 'group':
			return {
				...row,
				layout:
					row.layout.kind === 'spacing'
						? { kind: 'spacing', step: vector(row.layout.step) }
						: { kind: 'path', points: row.layout.points.map(vector) }
			};
		case 'control': {
			const { input } = row;
			// Rebuild controls store the physical argument supplied to the provider.
			if (row.binding.mode === 'rebuild') return row;
			if (input.kind === 'vector' && input.unit === 'm')
				return {
					...row,
					input: {
						...input,
						value: vector(input.value),
						min: vector(input.min),
						max: vector(input.max)
					}
				};
			if (input.kind === 'number' && input.unit === 'm')
				return {
					...row,
					input: {
						...input,
						value: input.value * factor,
						min: input.min * factor,
						max: input.max * factor
					}
				};
			return row;
		}
		case 'track':
			return scaleTrack(row, factor);
		case 'material':
			return row;
	}
}
