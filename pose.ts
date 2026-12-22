import { type Distribution, shapeNames, lamps } from './library.ts';
import type { Brief, Proposal } from './generation.ts';
import { problems, floorWarnings } from './generation.ts';

// Build the editable base pose only. Cue indices belong to this particular brief.
// The host still needs to resolve stable node identities before applying any edits.
export function initialPose(proposal: Proposal, brief: Brief, instances: Distribution = []) {
	const issues = problems(proposal, brief, instances);
	if (issues.length) throw Error(issues.join('\n'));
	const first = proposal.cameras.find((shot) => shot.cue === 0);
	if (!first) throw Error('Missing opening camera.');
	return {
		warnings: floorWarnings(proposal),
		camera: {
			eye: { Vec3: [...first.eye] },
			target: { Vec3: [...first.target] },
			fov: { Float: first.fov }
		},
		objects: proposal.objects.flatMap((obj, i) =>
			instances[i].map((instance) => {
				const shape = shapeNames.indexOf(instance.shape);
				const lamp = lamps.includes(instance.shape);
				const initial = (channel: 'power' | 'reach' | 'cone' | 'softness', fallback: number) => ({
					Float:
						obj[channel] ??
						proposal.actions
							.filter((a) => a.target === obj.id && a.channel === channel)
							.sort((a, b) => a.start - b.start)[0]?.from[0] ??
						fallback
				});
				if (shape < 0) throw Error('Unsupported primitive.');
				return {
					key: { Str: instance.id },
					...(instance.group && { group: { Str: instance.group } }),
					...(lamp && {
						group: { Str: 'lights' },
						power: initial('power', instance.shape === 'directional' ? 1 : 18)
					}),
					...(lamp && instance.shape !== 'directional' && { reach: initial('reach', 12) }),
					...(instance.shape === 'spot' && {
						cone: initial('cone', 55),
						softness: initial('softness', 0.28)
					}),
					...(!lamp && shape >= 5 && { variant: { Int: instance.variant } }),
					...(instance.phase && { cycle: { Float: instance.phase } }),
					...(proposal.actions.some((a) => a.target === obj.id && a.channel === 'passing') && {
						passing: { Vec3: [0, 0, 0] }
					}),
					shape: { Int: shape },
					position: { Vec3: instance.position },
					rotation: { Vec3: [...obj.rotation] },
					size: { Vec3: instance.size },
					color: { Color: [...obj.color, 1] }
				};
			})
		)
	};
}
