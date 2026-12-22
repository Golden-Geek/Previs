import { type Distribution, shapes } from './library.ts';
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
				const shape = instance.shape === 'mesh' ? 11 : shapes.indexOf(instance.shape);
				if (shape < 0) throw Error('Unsupported primitive.');
				return {
					key: { Str: instance.id },
					...(instance.group && { group: { Str: instance.group } }),
					...(shape >= 5 && { variant: { Int: instance.variant } }),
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
