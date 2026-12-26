import { appendMotionLayers, type MotionClip, type MotionTrack } from '../diff.ts';
import { invocation, localId, logicalKey, type Handle, type Invocation } from '../identity.ts';
import type { Vec3 } from '../types.ts';
import {
	fitCamera,
	fitConflict,
	focusCamera,
	FramingError,
	projectInside,
	type Bounds,
	type Fit,
	type FrameCamera,
	type FrameSettings
} from './framing.ts';
import { subtract } from './frames.ts';

const orbitSeconds = 2;
const radiansPerSecond = (2 * Math.PI) / orbitSeconds;
export const cameraTrackInputs = [['role'], ['key']] as const;
export const cameraMotionTools = [
	{
		id: 'camera-follow',
		label: 'Follow with camera',
		poseSamples: { count: 33, spanSeconds: 1 },
		trackInputs: cameraTrackInputs
	},
	{
		id: 'camera-orbit',
		label: 'Orbit camera',
		poseSamples: { count: 33, spanSeconds: orbitSeconds },
		trackInputs: cameraTrackInputs
	},
	{
		id: 'camera-cut',
		label: 'Cut to selection',
		poseSamples: { count: 1, spanSeconds: 0 },
		trackInputs: cameraTrackInputs
	}
] as const;
export type CameraMotionTool = (typeof cameraMotionTools)[number];
export type TimedBounds = { readonly frame: number; readonly bounds: Bounds };
export type CameraKey = Fit & { readonly frame: number; readonly fov: number };

const interpolate = (a: Vec3, b: Vec3, t: number): Vec3 => [
	a[0] + (b[0] - a[0]) * t,
	a[1] + (b[1] - a[1]) * t,
	a[2] + (b[2] - a[2]) * t
];

function views(camera: FrameCamera, frames: readonly TimedBounds[], fps: number, orbit: boolean) {
	const from = subtract(camera.eye, camera.target);
	if (orbit && Math.hypot(from[0], from[2]) < Math.hypot(...from) * 0.05)
		throw new FramingError(
			'The camera is too close to the orbit axis.',
			'Move Eye to the side of Aim before starting the orbit.'
		);
	return frames.map(({ frame }) => {
		if (!orbit) return camera;
		const angle = ((frame - frames[0]!.frame) * radiansPerSecond) / fps;
		const c = Math.cos(angle);
		const s = Math.sin(angle);
		return {
			...camera,
			eye: [c * from[0] + s * from[2], from[1], c * from[2] - s * from[0]] as Vec3,
			target: [0, 0, 0] as Vec3
		};
	});
}

function knots(samples: readonly TimedBounds[], fps: number, orbit: boolean) {
	const indices = [0];
	const last = samples.length - 1;
	for (let i = 0; i < last;) {
		let next = Math.min(i + 2, last);
		if (orbit && samples[next]!.frame - samples[i]!.frame > fps / 4) next = i + 1;
		if (orbit && samples[next]!.frame - samples[i]!.frame > fps / 4)
			throw new FramingError(
				'The orbit turns too far between output frames.',
				'Use a higher sequence frame rate.'
			);
		indices.push(next);
		i = next;
	}
	return indices;
}

function between(a: CameraKey, b: CameraKey, frame: number, roll: number): FrameCamera {
	const t = (frame - a.frame) / (b.frame - a.frame);
	return {
		eye: interpolate(a.eye, b.eye, t),
		target: interpolate(a.target, b.target, t),
		fov: a.fov,
		roll
	};
}

function checkedPath(
	cameras: readonly FrameCamera[],
	samples: readonly TimedBounds[],
	indices: readonly number[],
	settings: FrameSettings,
	fov: number
): CameraKey[] | undefined {
	let distance = 0;
	for (const [i, sample] of samples.entries()) {
		const fit = fitCamera({ ...cameras[i]!, fov }, settings, sample.bounds);
		if (!fit) return;
		distance = Math.max(distance, fit.focus / settings.metersPerUnit);
	}
	// Chords can pass closer to the subject than the solved orbital keys.
	// Allow extra room only when the interpolated positions need it.
	for (const factor of [1, 1.015, 1.04, 1.08]) {
		const keys: CameraKey[] = [];
		for (const index of indices) {
			const sample = samples[index]!;
			const fit = fitCamera(
				{ ...cameras[index]!, fov },
				settings,
				sample.bounds,
				distance * factor
			);
			if (!fit) break;
			keys.push({ ...fit, frame: sample.frame, fov });
		}
		if (keys.length !== indices.length) continue;
		const within = keys.slice(0, -1).every((a, leg) => {
			const b = keys[leg + 1]!;
			const roll = cameras[indices[leg]!]!.roll;
			for (let i = indices[leg]!; i < indices[leg + 1]!; i++) {
				const p = samples[i]!;
				const q = samples[i + 1]!;
				if (!projectInside(between(a, b, p.frame, roll), settings, p.bounds)) return false;
				const middle = {
					min: interpolate(p.bounds.min, q.bounds.min, 0.5),
					max: interpolate(p.bounds.max, q.bounds.max, 0.5)
				};
				if (!projectInside(between(a, b, (p.frame + q.frame) * 0.5, roll), settings, middle))
					return false;
			}
			return true;
		});
		if (within) return keys;
	}
	return undefined;
}

export function shotKeys(
	tool: CameraMotionTool,
	camera: FrameCamera,
	settings: FrameSettings,
	samples: readonly TimedBounds[],
	fps: number,
	lastFrame: number
): CameraKey[] {
	const first = samples[0];
	if (!first || first.frame >= lastFrame || (tool.id !== 'camera-cut' && samples.length < 2))
		throw new FramingError(
			'The shot has no available frames.',
			'Move the playhead before the end of the sequence.'
		);
	const fov = camera.fov;
	if (fov == null)
		throw new FramingError(
			'The output camera has no field of view.',
			'Set Vertical field of view on the output camera.'
		);
	if (tool.id === 'camera-cut') {
		const fit = { ...focusCamera(camera, settings, first.bounds), fov };
		return [
			{ ...fit, frame: first.frame },
			{ ...fit, frame: first.frame + 1 }
		];
	}
	const orbit = tool.id === 'camera-orbit';
	const directions = views(camera, samples, fps, orbit);
	const indices = knots(samples, fps, orbit);
	const fit = checkedPath(directions, samples, indices, settings, fov);
	if (fit) return fit;
	const wider = [60, 75, 90, 110, 135, 160, 175].find(
		(angle) => angle > fov && checkedPath(directions, samples, indices, settings, angle)
	);
	const scale = Math.max(0.001, settings.metersPerUnit / 100);
	const smallerFits =
		scale < settings.metersPerUnit &&
		checkedPath(directions, samples, indices, { ...settings, metersPerUnit: scale }, fov);
	let conflict: string | undefined;
	for (const [index, sample] of samples.entries()) {
		const reason = fitConflict(directions[index]!, settings, sample.bounds);
		if (!reason) continue;
		conflict = `Frame ${sample.frame}. ${reason}`;
		break;
	}
	throw new FramingError(
		conflict ?? 'The sampled move cannot fit inside the safe area and camera clipping range.',
		wider
			? `Set Vertical field of view to ${wider}° for this move.`
			: smallerFits
				? `Set Metres per scene unit to ${scale} for this move.`
				: 'Frame a smaller selection or change the initial viewing direction.',
		'infeasible-camera-fit'
	);
}

export function bakeCamera(
	tool: CameraMotionTool,
	keys: readonly CameraKey[],
	fps: number,
	placement: Invocation,
	occupied: readonly Handle[]
) {
	const clips = keys.slice(0, -1).map((from, segmentIndex): MotionClip => {
		const to = keys[segmentIndex + 1]!;
		const interval = { startS: from.frame / fps, endS: to.frame / fps };
		const lane = (property: string, label: string) =>
			({
				kind: 'track',
				key: logicalKey(placement, localId(property)),
				label,
				target: { role: 'camera' },
				property: localId(property),
				interval,
				segmentIndex,
				space: 'world',
				interpolation: tool.id === 'camera-cut' ? 'step' : 'linear',
				blend: 'override',
				loop: false
			}) as const;
		const points = <T>(a: T, b: T) => [
			{ timeS: interval.startS, value: a },
			{ timeS: interval.endS, value: b }
		];
		const tracks: MotionTrack[] = [
			{ ...lane('eye', 'Eye'), channel: 'vector', unit: 'm', keys: points(from.eye, to.eye) },
			{
				...lane('target', 'Aim'),
				channel: 'vector',
				unit: 'm',
				keys: points(from.target, to.target)
			},
			{
				...lane('fov_y_deg', 'Vertical field of view'),
				channel: 'number',
				unit: 'deg',
				keys: points(from.fov, to.fov)
			},
			{
				...lane('focus', 'Focus distance'),
				channel: 'number',
				unit: 'm',
				keys: points(from.focus, to.focus)
			}
		];
		return {
			label: tool.id === 'camera-cut' ? tool.label : tool.label + ' ' + (segmentIndex + 1),
			startFrame: from.frame,
			endFrame: to.frame,
			tracks
		};
	});
	return appendMotionLayers([{ label: tool.label, clips }], occupied);
}

export function nextCameraPlacement(used: ReadonlySet<string>) {
	let next = 1;
	while (used.has('camera-shot-' + next)) next++;
	return invocation('camera-shot-' + next);
}
