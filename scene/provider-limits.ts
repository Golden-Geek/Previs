import { originLimits } from './origins.ts';

export const providerOwner = 'studio.previs';
export const sceneCapacity = 128;
export const entityParentDepth = 32;
export const providerKeys = {
	recipe: 'studio.previs.recipe@1',
	motion: 'studio.previs.motion@1',
	check: 'studio.previs.check@1'
} as const;

// Every call also has a byte budget. The expansion allowance in a request is
// intersected with these wire limits and the current scene's remaining space.
export const providerLimits = {
	rows: originLimits.outputs,
	tracks: 48,
	keys: 32,
	arguments: originLimits.arguments,
	choices: originLimits.choices,
	targets: 32,
	sockets: 32,
	samples: 48,
	checks: 16,
	diagnostics: 32,
	durationS: 3600,
	inputBytes: 64 * 1024,
	outputBytes: 128 * 1024,
	timeoutMs: 1000
} as const;
