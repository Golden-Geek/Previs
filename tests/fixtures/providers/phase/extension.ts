import { defineExtension, type FeatureContracts } from '@golden/sdk';
import { resolveArguments } from './arguments.ts';

const inputs = [
	{
		kind: 'number',
		key: 'angle',
		label: 'Swing',
		required: false,
		unit: 'deg',
		min: 0,
		max: 90,
		default: 30
	}
] as const;
type Motion = FeatureContracts['studio.previs.motion@1']['output'];

export default defineExtension({
	id: 'lab.previs-phase',
	name: 'Phase motion example',
	version: '1.0.0',
	dependencies: [{ id: 'studio.previs', range: '^0.30.0-alpha.19' }],
	requires: [{ owner: 'studio.previs', id: 'studio.previs.motion', major: 1 }],
	contributes: [
		{
			id: 'swing',
			contract: 'studio.previs.motion',
			major: 1,
			kind: 'provide',
			handler: 'swing',
			data: {
				label: 'Phase swing',
				summary: 'An additive local Y swing at the requested phase.',
				capabilities: ['oscillate'],
				search: ['phase', 'swing'],
				inputs,
				outputs: ['rotation'],
				attachments: [],
				requires: ['rotation'],
				estimate: { transforms: 0, drawables: 0, components: 1, tracks: 2, keys: 3 }
			}
		}
	],
	activate(ctx) {
		ctx.features.bind('swing', (request): Motion => {
			const angle = resolveArguments(inputs, request.args).get('angle');
			if (angle?.kind !== 'number') throw Error('Expected angle');
			const { startS, endS } = request.interval;
			const middle = Math.round(((startS + endS) * request.fps) / 2) / request.fps;
			const approved = request.targets.filter(({ properties }) => properties.includes('rotation'));
			if (middle <= startS || middle >= endS) return { tracks: [] };
			if (
				approved.length > request.remaining.components ||
				approved.length * 2 > request.remaining.tracks ||
				approved.length * 3 > request.remaining.keys
			)
				throw Error('Insufficient swing allowance');
			return {
				tracks: approved.map((target, i) => ({
					kind: 'track',
					id: 'swing-' + i,
					label: 'Phase swing',
					enabled: true,
					target: { role: 'row', entity: target.handle },
					property: 'rotation',
					space: 'local',
					interval: { startS, endS },
					blend: 'add',
					loop: false,
					channel: 'rotation',
					unit: 'deg',
					interpolation: 'angular',
					keys: [startS, middle, endS].map((timeS) => {
						const phase = (timeS - startS) / (endS - startS) + request.phase + i / approved.length;
						const degrees = Math.round(Math.sin(2 * Math.PI * phase) * angle.value * 1e6) / 1e6;
						return { timeS, value: [0, degrees === 0 ? 0 : degrees, 0] };
					})
				}))
			};
		});
	}
});
