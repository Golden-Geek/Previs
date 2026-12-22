import type { Brief, Proposal } from './generation.ts';
import { shapes } from './library.ts';

type Request = Brief & { fps?: number; roll?: number };
function directions(request: Brief) {
	return [request.description, ...request.cues.flatMap((c) => [c.scene, c.motion, c.camera])].join(
		'. '
	);
}
export function screenDirection(request: Brief) {
	const words = [request.description, ...request.cues.map((c) => c.motion)].join(' ');
	const right = /\bleft[\s-]+to[\s-]+right\b/i.test(words);
	const left = /\bright[\s-]+to[\s-]+left\b/i.test(words);
	if (right === left || /\b(?:never|avoid|not|don't)\b[^.!?]*\b(?:left|right)\b/i.test(words))
		return 0;
	return right ? 1 : -1;
}

// The base pose holds until the first block on a property. A later clip
// cannot establish the opening pose, even when it appears first in JSON.
export function openingJumps(request: Request, proposal: Proposal) {
	const fps = request.fps ?? 60;
	const jumps: { id: string; message: string }[] = [];
	const first = new Map<string, Proposal['actions'][number]>();
	for (const action of proposal.actions) {
		const prior = first.get(action.target);
		if (action.channel === 'position' && (!prior || action.start < prior.start))
			first.set(action.target, action);
	}
	for (const obj of proposal.objects) {
		const move = first.get(obj.id);
		if (!move || !move.from.some((v, i) => Math.abs(v - obj.position[i]) > 1e-4)) continue;
		const frame = Math.round(move.start * fps);
		if (!frame) continue;
		const cue = request.cues.find((c) => Math.round(c.at * fps) === frame);
		if (
			cue?.cut ||
			/\b(?:teleport\w*|snap\w*|instantly|instantaneous|discontinuous|jump cut)\b/i.test(
				[request.description, cue?.motion, cue?.scene].join(' ')
			)
		)
			continue;
		jumps.push({
			id: obj.id,
			message:
				obj.id +
				' jumps between frames ' +
				(frame - 1) +
				' and ' +
				frame +
				'. Match its opening position to the first position action from value.'
		});
	}
	return jumps;
}

// A count applies to position tracks, not to unrelated color or light actions.
export function positionCountWarning(request: Brief, proposal: Proposal) {
	const count = proposal.actions.filter((a) => a.channel === 'position').length;
	if (count === 1) return;
	const explicit = [request.description, ...request.cues.map((c) => c.motion)]
		.flatMap((text) => text.split(/[.!?\n]/))
		.some(
			(text) =>
				/\b(?:exactly|only) (?:one|1) position (?:action|block|move)\b/i.test(text) &&
				!/\b(?:not|never|avoid|without|don't|per|each|unless|except)\b/i.test(text)
		);
	if (explicit)
		return (
			'Expected exactly one position action. Found ' +
			count +
			'. Keep the requested endpoints in one block.'
		);
}

// Repair only a uniquely specified crossing. A projected direction alone
// cannot identify a subject, decide the interval or override fixed staging.
export function crossing(request: Request, proposal: Proposal) {
	const direction = screenDirection(request);
	const [first, last] = request.cues;
	if (
		!direction ||
		request.cues.length !== 2 ||
		first.cut ||
		!last.cut ||
		request.currentScene ||
		request.follow?.trim() ||
		request.roll ||
		proposal.objects.length !== 1 ||
		!shapes.includes(proposal.objects[0].shape) ||
		!/^(?:wide(?: shot)?\.?)?$/i.test(first.camera.trim()) ||
		!/^(?:close[ -]?up|close(?:r)? shot|near shot)\.?$/i.test(last.camera.trim()) ||
		!/\b(?:move|slide|travel|cross|walk|run)s?\b/i.test(first.motion) ||
		!/\b(?:by|at|until) (?:the )?next cue\b/i.test(first.motion) ||
		!/^(?:stop(?:s| moving)?|hold|still)?\.?$/i.test(last.motion.trim()) ||
		/\d|\b(?:camera|eye|target|pan|track|orbit|dolly|overhead|angle|locked|fixed|fov|teleport\w*|snap\w*|turn|spin|bounce|jump|avoid|never|not|don't|stationary)\b/i.test(
			directions(request)
		)
	)
		return;
	const side = (text: string) =>
		text
			.match(/\b(left|right)\b/gi)
			?.map((s) => s.toLowerCase())
			.join(' ');
	const end = direction === 1 ? 'right' : 'left';
	if (
		side(first.scene) !== (direction === 1 ? 'left' : 'right') ||
		side(first.motion) !== end ||
		side(last.scene) !== end
	)
		return;
	return { start: first.at, end: last.at, direction };
}

// Preserve the generated subject and each viewing angle. The destination
// lies along camera right (or left). Fit the wide view to both endpoints
// and center the closer shot on the destination at the cut.
export function fillMove<P extends Proposal>(request: Request, proposal: P) {
	const path = crossing(request, proposal);
	if (!path || proposal.actions.length) return;
	const obj = proposal.objects[0];
	const opening = proposal.cameras.find((c) => c.cue === 0);
	if (!opening) return;
	const dx = opening.target[0] - opening.eye[0],
		dz = opening.target[2] - opening.eye[2];
	const length = Math.hypot(dx, dz);
	if (length < 0.01) return;
	const radius = Math.hypot(...obj.size) / 2;
	const from = obj.position;
	const shift = (6 * radius * path.direction) / length;
	const to = [from[0] + dz * shift, from[1], from[2] - dx * shift];
	const aspect = request.frameSize ? request.frameSize.width / request.frameSize.height : 16 / 9;
	const cameras = proposal.cameras.map((shot) => {
		const target = shot.cue === 0 ? from.map((n, k) => (n + to[k]) / 2) : to;
		const offset = shot.eye.map((v, k) => v - shot.target[k]);
		const distance = Math.hypot(...offset);
		const halfHeight =
			radius * (shot.cue === 0 ? Math.max(3, 4.6 / aspect) : 1.6 / Math.min(1, aspect));
		const scale = (radius + halfHeight / Math.tan((shot.fov * Math.PI) / 360)) / distance;
		const eye = target.map((n, k) => n + offset[k] * scale);
		return { ...shot, target, eye };
	});
	if (
		[...to, ...cameras.flatMap((c) => c.eye)].some((n) => !Number.isFinite(n) || Math.abs(n) > 1000)
	)
		return;
	return {
		...proposal,
		cameras,
		actions: [{ target: obj.id, channel: 'position', start: path.start, end: path.end, from, to }]
	};
}

// A provider can confuse cue times with indices. Only accept an exact
// one-to-one mapping. Redundant start/end holds must match the adjacent shot.
export function camerasByTime(request: Brief, proposal: Proposal) {
	const { cues } = request;
	if (!cues.length || proposal.cameras.length < cues.length) return;
	const byTime = new Map(proposal.cameras.map((c) => [c.cue, c]));
	if (byTime.size !== proposal.cameras.length) return;
	const shots = [];
	for (const [cue, { at }] of cues.entries()) {
		const shot = byTime.get(at);
		if (!shot) return;
		shots.push({ ...shot, cue });
		byTime.delete(at);
	}
	for (const [at, extra] of byTime) {
		const neighbor =
			at === 0 ? shots[0] : at === request.duration ? shots[shots.length - 1] : undefined;
		if (
			!neighbor ||
			extra.fov !== neighbor.fov ||
			extra.eye.some((v, i) => v !== neighbor.eye[i]) ||
			extra.target.some((v, i) => v !== neighbor.target[i])
		)
			return;
	}
	return shots;
}
