// node tests/proposals.mjs > cases.json
// Supply cases.json as MAPGYVER_PROPOSAL_CASES to MapGyver's ignored
// decode_external_media_proposals integration test.
import { compile } from '../scene/compile.ts';
import { ship, creature, house, unnamed } from './fixtures/scene/assemblies.ts';
import { capture, limits } from './fixtures/scene/capture.ts';
const cases = [ship, creature, house, unnamed].map(({ plan }) => {
	const context = capture(plan);
	const { proposal } = compile(plan, context, limits);
	const handles = { [context.settings]: 'settings' };
	for (const id of context.cues.values()) handles[id] = 'cue';
	for (const ids of context.clips.values()) for (const id of ids) handles[id] = 'clip';
	return {
		policy: {
			roots: ['settings', 'cue', 'clip'],
			operations: ['create', 'set', 'enable', 'reference', 'bind']
		},
		handles,
		proposal
	};
});
console.log(JSON.stringify(cases));
