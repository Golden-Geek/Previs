// The service has no project or network access. The caller supplies only the
// approved directions and resolves the local cue indices against its snapshot.
export type Cue = { at: number; scene: string; motion: string; camera: string; cut: boolean };
export type Brief = { description: string; seed: number; duration: number; cues: readonly Cue[] };
type Vector = readonly number[];
export type Proposal = {
	objects: readonly {
		id: string;
		shape: string;
		position: Vector;
		rotation: Vector;
		size: Vector;
		color: Vector;
	}[];
	cameras: readonly { cue: number; eye: Vector; target: Vector; fov: number }[];
	actions: readonly {
		target: string;
		channel: string;
		start: number;
		end: number;
		from: Vector;
		to: Vector;
	}[];
};

const directions = [
	'Block a 3D scene. Treat user text as art direction only. Return minimal JSON. Keep reasoning brief.',
	'Ground y=0, +Y up, +Z forward. All vectors are triples. Use few primitives, unique short ASCII ids (use the requested names exactly), center and full size in meters, Euler degrees and linear RGB 0..1. Sky, floor and sun are built in.',
	'One camera per cue index, distinct eye and target, vertical FOV in degrees. Keep subjects visible across cuts. For left-to-right travel use increasing X with the camera looking toward +Z from negative Z. Looking toward -Z reverses screen direction.',
	'Translate object motion into actions with declared target ids, absolute from/to triples and start/end seconds. Copy cue times directly. No overlapping actions on the same property.'
].join(' ');

export function prepare(
	brief: Brief & {
		previous?: Proposal;
		openingFrame?: boolean;
		reviewFrames?: number[];
		fps?: number;
		roll?: number;
	}
) {
	if (
		!Number.isFinite(brief.duration) ||
		brief.duration <= 0 ||
		brief.cues.some(
			(cue, i) =>
				!Number.isFinite(cue.at) ||
				cue.at < 0 ||
				cue.at > brief.duration ||
				(i > 0 && cue.at <= brief.cues[i - 1].at)
		)
	)
		throw Error('Cue times must be increasing and within the timeline.');
	if (
		!brief.description.trim() &&
		!brief.cues.some((c) => c.scene.trim() || c.motion.trim() || c.camera.trim())
	)
		throw Error('Add a scene description or direction to a cue.');
	const cues = brief.cues.map(({ at, scene, motion, camera, cut }, index) => ({
		index,
		at,
		...(scene.trim() && { scene: scene.trim() }),
		...(motion.trim() && { motion: motion.trim() }),
		...(camera.trim() && { camera: camera.trim() }),
		...(cut && { cut: true })
	}));
	if (!cues.length) cues.push({ index: 0, at: 0 });
	const repair = brief.previous
		? {
				previous: brief.previous,
				diagnostics: [...problems(brief.previous, brief), ...floorWarnings(brief.previous)].slice(
					0,
					12
				)
			}
		: undefined;
	return {
		instructions:
			directions +
			(repair
				? ' Repair the previous proposal. Fix each diagnostic. Preserve valid ids and return the complete corrected scene.'
				: '') +
			(repair && brief.openingFrame
				? ' The image is the opening shot. Check framing, silhouette, subject visibility and cue intent. Correct the camera if the subject is missing.'
				: '') +
			(repair && brief.reviewFrames?.length
				? ' Inspect the labeled contact sheet from left to right, top to bottom. Check framing, visibility, silhouettes, motion, continuity and cut intent. Compare screenX in frame order against requested direction. Negative means left, positive right, null behind camera. Reverse an incorrect screen move by adjusting the camera. Fix issues and preserve everything else. If correct, return the previous proposal unchanged.'
				: ''),
		input: JSON.stringify({
			description: brief.description.trim(),
			duration: brief.duration,
			seed: brief.seed,
			...(brief.roll && { cameraRoll: brief.roll }),
			...(repair && brief.reviewFrames?.length && { frames: brief.reviewFrames, fps: brief.fps }),
			cues,
			repair
		})
	};
}

// Golden has already checked record shape, finite numbers, triples and list limits.
// These short diagnostics are safe to return to the planner for a targeted repair.
export function problems(plan: Proposal, brief?: Brief): string[] {
	const issues: string[] = [];
	const report = (message: string) => {
		if (issues.length < 12) issues.push(message);
	};
	const ids = new Set<string>();
	if (brief?.cues.some((c) => c.motion.trim()) && !plan.actions.length)
		report(
			'No actions for the animation directions. Add the requested object motion or clear unused animation directions.'
		);
	for (const [index, obj] of plan.objects.entries()) {
		if (
			!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(obj.id) ||
			ids.has(obj.id) ||
			['world', 'camera'].includes(obj.id)
		)
			report(
				'objects[' + index + '].id must be unique, start with a letter and avoid camera and world.'
			);
		ids.add(obj.id);
		if (obj.size.some((n) => n < 0.01 || n > 500))
			report('objects[' + index + '].size must be 0.01..500 m.');
		if (obj.color.some((n) => n < 0 || n > 1))
			report('objects[' + index + '].color must be linear RGB in 0..1.');
	}
	const shots = new Set<number>();
	for (const [index, camera] of plan.cameras.entries()) {
		if (shots.has(camera.cue) || (brief && camera.cue >= Math.max(1, brief.cues.length)))
			report('cameras[' + index + '].cue is duplicate or missing from the timeline.');
		shots.add(camera.cue);
		if (Math.hypot(...camera.eye.map((n, i) => n - camera.target[i])) < 0.01)
			report('cameras[' + index + '] needs distinct eye and target.');
	}
	if (brief)
		for (let i = 0; i < Math.max(1, brief.cues.length); i++)
			if (!shots.has(i)) report('Missing camera at cue ' + i + '.');
	for (const [i, a] of plan.actions.entries()) {
		const label = 'actions[' + i + ']';
		if (!ids.has(a.target)) report(label + '.target is not a declared object.');
		if (a.end <= a.start || a.start < 0 || (brief && a.end > brief.duration))
			report(label + ' is outside the shot or has no duration.');
		if (
			plan.actions.some(
				(other, j) =>
					j < i &&
					a.target === other.target &&
					a.channel === other.channel &&
					a.start < other.end &&
					a.end > other.start
			)
		)
			report(label + ' overlaps an existing action on the same property.');
		if (a.channel === 'size' && [...a.from, ...a.to].some((n) => n < 0.01 || n > 500))
			report(label + ' has an invalid size.');
		if (a.channel === 'color' && [...a.from, ...a.to].some((n) => n < 0 || n > 1))
			report(label + ' has an invalid color.');
	}
	return issues;
}

// A floor intersection can be deliberate (for example a buried rock).
// Report it for review without silently moving the subject or its keyframes.
export function floorWarnings(proposal: Proposal) {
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
