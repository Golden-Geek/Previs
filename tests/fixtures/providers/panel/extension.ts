import { defineExtension, type FeatureContracts } from '@golden/sdk';
import { resolveArguments } from './arguments.ts';

const inputs = [
	{ kind: 'number', key: 'width', label: 'Width', required: true, unit: 'm', min: 0.25, max: 5 },
	{
		kind: 'number',
		key: 'height',
		label: 'Height',
		required: true,
		unit: 'm',
		min: 0.25,
		max: 8,
		default: 2
	},
	{ kind: 'bool', key: 'brace', label: 'Include brace', required: false, default: false }
] as const;
type Fragment = FeatureContracts['studio.previs.recipe@1']['output'];

export default defineExtension({
	id: 'lab.previs-panel',
	name: 'Hinged panel example',
	version: '1.0.0',
	dependencies: [{ id: 'studio.previs', range: '^0.30.0-alpha.19' }],
	requires: [{ owner: 'studio.previs', id: 'studio.previs.recipe', major: 1 }],
	contributes: [
		{
			id: 'panel',
			contract: 'studio.previs.recipe',
			major: 1,
			kind: 'provide',
			handler: 'panel',
			data: {
				label: 'Hinged panel',
				summary: 'A pinned rectangular panel with a tip socket.',
				capabilities: ['hinge', 'panel'],
				search: ['panel', 'pivot'],
				inputs,
				outputs: ['entity', 'surface', 'socket', 'joint', 'control'],
				attachments: [{ key: 'tip', label: 'Panel tip' }],
				requires: [],
				estimate: { transforms: 2, drawables: 1, components: 6, tracks: 0, keys: 0 }
			}
		}
	],
	activate(ctx) {
		ctx.features.bind('panel', (request): Fragment => {
			const args = resolveArguments(inputs, request.args, request.references);
			const width = args.get('width');
			const height = args.get('height');
			const brace = args.get('brace');
			const includeBrace = brace?.kind === 'bool' && brace.value;
			if (width?.kind !== 'number' || height?.kind !== 'number')
				throw Error('Expected panel dimensions');
			const { remaining } = request;
			if (
				remaining.transforms < (includeBrace ? 3 : 2) ||
				remaining.drawables < 1 ||
				remaining.components < 6 ||
				remaining.depth < 2
			)
				throw Error('Insufficient allowance for the hinged panel');
			const half = width.value / 2;
			const dimensions = [width.value, height.value, 0.06];
			return {
				kind: 'fragment',
				root: 'pin',
				tracks: [],
				rows: [
					{
						kind: 'entity',
						id: 'pin',
						label: 'Pin',
						enabled: true,
						position: [...request.attachment.position],
						rotation: [...request.attachment.rotation],
						pivot: [0, 0, 0],
						scale: 1
					},
					{
						kind: 'entity',
						id: 'panel',
						label: 'Panel',
						enabled: true,
						parent: 'pin',
						position: [half, 0, 0],
						rotation: [0, 0, 0],
						pivot: [0, 0, 0],
						scale: 1
					},
					...(includeBrace
						? [
								{
									kind: 'entity' as const,
									id: 'brace',
									label: 'Brace',
									enabled: true,
									parent: 'panel',
									position: [0, height.value / 2, 0],
									rotation: [0, 0, 0],
									pivot: [0, 0, 0],
									scale: 1
								}
							]
						: []),
					{
						kind: 'geometry',
						id: 'section',
						label: 'Panel section',
						enabled: true,
						shape: { kind: 'box' },
						bounds: { center: [0, 0, 0], size: dimensions }
					},
					{
						kind: 'material',
						id: 'paint',
						label: 'Panel paint',
						enabled: true,
						color: [0.2, 0.35, 0.7, 1],
						roughness: 0.6,
						emission: 0
					},
					{
						kind: 'surface',
						id: 'face',
						label: 'Panel face',
						enabled: true,
						entity: 'panel',
						geometry: 'section',
						material: 'paint',
						dimensions,
						visible: true,
						castsShadow: true,
						receivesShadow: true
					},
					{
						kind: 'socket',
						id: 'tip',
						label: 'Panel tip',
						enabled: true,
						owner: 'panel',
						position: [half, 0, 0],
						rotation: [0, 0, 0]
					},
					{
						kind: 'joint',
						id: 'hinge',
						label: 'Hinge',
						enabled: true,
						owner: 'pin',
						child: 'panel',
						position: [0, 0, 0],
						rotation: [0, 0, 0],
						axis: [0, 1, 0],
						minDeg: -90,
						maxDeg: 90
					},
					{
						kind: 'control',
						id: 'width',
						label: 'Width',
						enabled: true,
						input: { kind: 'number', unit: 'm', min: 0.25, max: 5, value: width.value },
						binding: { mode: 'rebuild', argument: 'width' }
					}
				]
			};
		});
	}
});
