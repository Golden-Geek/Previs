import type { Brief, Proposal } from './generation.ts';

type View = { eye: number[]; target: number[]; fov: number };
const degrees = 180 / Math.PI;
function heading({ eye, target }: View) {
	const dx = target[0] - eye[0],
		dz = target[2] - eye[2];
	return Math.hypot(dx, dz) < 1e-5 ? undefined : Math.atan2(dx, dz);
}

// Only infer an interval for explicit, non-negated camera instructions.
// An arrival cue describes the end of the preceding move.
export function turn(camera: string) {
	const text = camera
		.toLowerCase()
		.split(/[.!\n]/)
		.find(
			(s) =>
				/\b(turn|pan|rotate|yaw|rotates|pans|turns)\b/.test(s) &&
				!/\b(no|not|never|avoid|finish|end|complete|without|don't)\b/.test(s)
		);
	if (!text) return;
	const left = /\bleft\b/.test(text),
		right = /\bright\b/.test(text);
	if (left === right) return;
	const angle = Number(text.match(/(\d{1,3})\s*(?:°|deg(?:ree)?s?\b)/)?.[1]);
	if (angle >= 180) return;
	return { sign: right ? 1 : -1, angle };
}

export function cueFindings(
	brief: Brief,
	proposal: Proposal,
	fps: number,
	view: (frame: number) => View
) {
	const findings: {
		cue: number;
		rule: 'lens' | 'cut' | 'turn' | 'motion' | 'start';
		message: string;
	}[] = [];
	const last = Math.round(brief.duration * fps) - 1;
	const moves = proposal.actions.filter((a) => a.channel === 'position');
	const moving = new Set(moves.map((a) => a.target));
	for (const [i, cue] of brief.cues.entries()) {
		const report = (rule: (typeof findings)[number]['rule'], message: string) =>
			findings.push({ cue: i, rule, message });
		const next = brief.cues[i + 1];
		const start = Math.round(cue.at * fps);
		if (start > last) continue;
		const label = 'Cue ' + i + ' at ' + cue.at + 's';
		const fov = cue.camera.match(/\bfov\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)/i);
		if (fov && Math.abs(Number(fov[1]) - view(start).fov) > 1)
			report(
				'lens',
				label + ' needs FOV ' + fov[1] + ' degrees. Check the lens at frame ' + start + '.'
			);
		if (cue.cut && start > 0) {
			const a = view(start - 1),
				b = view(start);
			if (
				Math.abs(a.fov - b.fov) < 0.01 &&
				[...a.eye, ...a.target].every((v, k) => Math.abs(v - [...b.eye, ...b.target][k]) < 1e-4)
			)
				report(
					'cut',
					label + ' has a cut but the camera pose and FOV do not change. Check the incoming shot.'
				);
		}
		if (!next) continue;
		const end = Math.round(next.at * fps);
		const requested = turn(cue.camera);
		if (requested && end > start) {
			const a = heading(view(start)),
				b = heading(view(Math.min(last, end)));
			if (a !== undefined && b !== undefined) {
				const actual = degrees * Math.atan2(Math.sin(b - a), Math.cos(b - a));
				const { sign, angle } = requested;
				if (
					next.cut ||
					sign * actual < 1 ||
					(angle && Math.abs(actual - sign * angle) > Math.max(3, angle * 0.08))
				)
					report(
						'turn',
						label +
							' to ' +
							next.at +
							's needs a ' +
							(angle ? angle + ' degree ' : '') +
							(sign > 0 ? 'right' : 'left') +
							' turn. ' +
							(next.cut
								? 'The incoming cut holds the outgoing shot. Add a turn endpoint before the cut.'
								: 'Measured yaw ' +
									Math.round(actual) +
									' degrees (right positive). Adjust the target at cue ' +
									(i + 1) +
									'.')
					);
			}
		}

		// Avoid guessing deadlines or subjects in ambiguous choreography.
		if (
			!/\b(?:by|until|at)\s+(?:the\s+)?next cue\b/i.test(cue.motion) ||
			!/\b(?:walk|run|move|slide|travel|cross|reach|arrive)s?\b/i.test(cue.motion)
		)
			continue;
		const names = new Set(cue.motion.match(/[a-z][a-z0-9_-]*/gi)?.map((s) => s.toLowerCase()));
		const named = proposal.objects.filter((o) => names.has(o.id.toLowerCase()));
		const id =
			named.length === 1
				? named[0].id
				: named.length > 1
					? undefined
					: brief.follow?.trim() ||
						(moving.size === 1
							? [...moving][0]
							: proposal.objects.length === 1
								? proposal.objects[0].id
								: undefined);
		if (!id) continue;
		const segments = moves.filter(
			(m) => m.target === id && Math.round(m.start * fps) < end && Math.round(m.end * fps) > start
		);
		if (
			/\b(?:start|begin)s? (?:moving|walking|running|sliding|traveling|travelling)\b/i.test(
				cue.motion
			) &&
			!/\b(?:never|not|avoid|later|after|don't)\b/i.test(cue.motion) &&
			!segments.some(
				(m) =>
					Math.round(m.start * fps) === start && m.from.some((x, k) => Math.abs(x - m.to[k]) > 1e-4)
			)
		)
			report('start', label + ' asks ' + id + ' to start moving at frame ' + start + '.');
		const reaches = segments.some(
			(m) => Math.round(m.end * fps) <= end && m.from.some((x, k) => Math.abs(x - m.to[k]) > 1e-4)
		);
		if (!reaches || segments.some((m) => Math.round(m.end * fps) > end))
			report(
				'motion',
				label +
					' asks ' +
					id +
					' to move by ' +
					next.at +
					's. Give it a position change within frames ' +
					start +
					' to ' +
					end +
					' and finish by the next cue.'
			);
	}
	return findings;
}
