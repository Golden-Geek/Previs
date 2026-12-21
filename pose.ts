import type { Brief, Proposal } from './generation.ts';
import { problems } from './generation.ts';

// A floor intersection can be deliberate (for example a buried rock).
// Report it for review without silently moving the subject or its keyframes.
function floorWarnings(proposal: Proposal) {
	const warnings: string[] = [];
	for (const [index, obj] of proposal.objects.entries()) {
		// Match the Y row of stage.wgsl's Euler rotation. Project each
		// primitive's local half extents onto world Y.
		const [x, y, z] = obj.rotation.map(
			(degrees, i) => ((degrees * Math.PI) / 180) * (i === 2 ? 1 : -1)
		);
		const [width, height, depth] = obj.size;
		const dx = width * 0.5 * Math.cos(y) * Math.sin(z);
		const dy = height * 0.5 * (Math.sin(x) * Math.sin(y) * Math.sin(z) + Math.cos(x) * Math.cos(z));
		const dz = depth * 0.5 * (Math.cos(x) * Math.sin(y) * Math.sin(z) - Math.sin(x) * Math.cos(z));
		const radius = Math.hypot(dx, dz);
		const bottom =
			obj.position[1] +
			({
				box: -Math.abs(dx) - Math.abs(dy) - Math.abs(dz),
				sphere: -Math.hypot(radius, dy),
				cylinder: -radius - Math.abs(dy),
				cone: Math.min(dy, -dy - radius)
			}[obj.shape] ?? 0);
		if (bottom < -0.001)
			warnings.push(
				'objects[' +
					index +
					'] extends ' +
					(-bottom).toFixed(3) +
					' m below the ground in the opening pose.'
			);
	}
	return warnings;
}

// Build the editable base pose only. Cue indices belong to this particular brief.
// The host still needs to resolve stable node identities before applying any edits.
export function initialPose(proposal: Proposal, brief: Brief) {
	const issues = problems(proposal, brief);
	if (issues.length) throw Error(issues.join('\n'));
	const first = proposal.cameras.find((shot) => shot.cue === 0);
	if (!first) throw Error('Missing opening camera.');
	return {
		warnings: floorWarnings(proposal),
		camera: { eye: { Vec3: first.eye }, target: { Vec3: first.target }, fov: { Float: first.fov } },
		objects: proposal.objects.map((obj) => {
			const shape = ['box', 'sphere', 'cylinder', 'cone'].indexOf(obj.shape);
			if (shape < 0) throw Error('Unsupported primitive.');
			return {
				key: { Str: obj.id },
				shape: { Int: shape },
				position: { Vec3: obj.position },
				rotation: { Vec3: obj.rotation },
				size: { Vec3: obj.size },
				color: { Color: [...obj.color, 1] }
			};
		})
	};
}
