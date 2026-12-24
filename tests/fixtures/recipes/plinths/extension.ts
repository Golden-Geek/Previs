import { defineExtension } from '@golden/sdk';

export default defineExtension({
	id: 'lab.plinths',
	name: 'Stage Plinths',
	version: '1.0.0',
	dependencies: [{ id: 'studio.previs', range: '^1.0.0' }],
	requires: [{ owner: 'studio.previs', id: 'studio.previs.recipe', major: 1, minMinor: 0 }],
	contributes: [{
		id: 'square', contract: 'studio.previs.recipe', major: 1, kind: 'provide', handler: 'square'
	}],
	activate(ctx) {
		ctx.features.bind('square', (request) => {
			if (request.op === 'describe') {
				return { kind: 'description', label: 'Square plinth', entityCount: 1, trackCount: 0 };
			}
			return {
				kind: 'fragment',
				root: 'base',
				entities: [{ id: 'base', t: [0, 0.1, 0], pivot: [0, 0, 0] }],
				surfaces: [{ entity: 'base', geometry: 'box', dimensions: [request.widthM, 0.2, request.widthM] }],
				sockets: [{ id: 'top', entity: 'base', at: [0, 0.1, 0] }],
				hinges: [],
				tracks: []
			};
		});
	}
});
