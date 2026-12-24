import { defineExtension } from '@golden/sdk';

export default defineExtension({
	id: 'lab.sections',
	name: 'Slim Panel Sections',
	version: '1.0.0',
	dependencies: [{ id: 'lab.mechanisms', range: '^1.0.0' }],
	requires: [{ owner: 'lab.mechanisms', id: 'lab.mechanisms.profile', major: 1, minMinor: 0 }],
	contributes: [{
		id: 'slim', contract: 'lab.mechanisms.profile', major: 1, kind: 'provide', handler: 'slim'
	}],
	activate(ctx) {
		ctx.features.bind('slim', ({ widthM }) => ({ heightM: 1.5 * widthM, thicknessM: widthM / 50 }));
	}
});
