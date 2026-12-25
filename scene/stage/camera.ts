import type { Change, Proposal } from '../changes.ts';
import { localId } from '../identity.ts';
import type { SceneCapture } from './capture.ts';
import { combineBounds, fixedCamera, focusCamera, FramingError } from './framing.ts';
import {
	bakeCamera,
	cameraMotionTools,
	cameraTrackInputs,
	nextCameraPlacement,
	shotKeys
} from './camera-motion.ts';
import { readScene } from './read-scene.ts';

const currentPose = { count: 1, spanSeconds: 0 };
export const cameraTools = [
	{
		id: 'focus-selection',
		label: 'Focus on selection',
		poseSamples: currentPose,
		trackInputs: cameraTrackInputs
	},
	{
		id: 'fixed-composition',
		label: 'Keep fixed composition',
		poseSamples: currentPose,
		trackInputs: cameraTrackInputs
	},
	...cameraMotionTools
] as const;

export default function render() {
	return 'Select an assembly and pause on the shot’s starting frame. Review a fit, fixed composition, follow, orbit or cut. Set Safe margin and Screen offset under Output camera.';
}

export function action({
	id,
	input
}: {
	readonly id: string;
	readonly input: SceneCapture;
}): Proposal {
	if (!cameraTools.some((tool) => tool.id === id)) throw Error('Unknown camera tool.');
	const { reader, occupied, invocations } = readScene(input);
	const settings = reader.settings;
	const selected = [...new Set(input.selected ?? [])];
	const frame = input.poseSamples?.[0];
	if (!input.extent || !frame?.camera)
		throw Error('The review output and sampled camera are unavailable.');
	const cameraClips = reader.roots.flatMap((clip) =>
		clip.root === 'clip' &&
		reader.isEnabled(clip.handle) &&
		reader
			.rows(clip.handle, 'tracks')
			.some((track) => reader.isEnabled(track) && reader.value(track, 'enum', 'role') === 'camera')
			? [clip]
			: []
	);
	const motion = cameraMotionTools.find((tool) => tool.id === id);
	const boundsAt = (sample: NonNullable<SceneCapture['poseSamples']>[number]) => {
		const boxes = sample.selection.flatMap(({ bounds }) => (bounds ? [bounds] : []));
		if (boxes.length !== selected.length || (id !== 'fixed-composition' && !boxes.length))
			throw new FramingError(
				'The selection has no usable visible bounds at one or more sampled frames.',
				'Select visible parts or an assembly with visible descendants throughout the shot.'
			);
		return combineBounds(boxes);
	};
	try {
		const limits = {
			aspect: input.extent.width / input.extent.height,
			margin: reader.value(settings, 'float', 'camera', 'safe_margin'),
			offset: reader.value(settings, 'vec2', 'camera', 'screen_offset'),
			metersPerUnit: reader.value(settings, 'float', 'world', 'meters_per_unit')
		};
		if (motion) {
			if (
				reader.reference(settings, 'camera', 'eye_parent') ||
				reader.reference(settings, 'camera', 'target_parent')
			)
				throw new FramingError(
					'The output camera is attached to a transform.',
					'Use Keep fixed composition to release its attachments before baking camera clips.'
				);
			const fps = input.timeline?.fps ?? 0;
			const durationNs = Number(input.timeline?.durationNs);
			if (!Number.isInteger(fps) || fps < 1 || !Number.isFinite(durationNs))
				throw new FramingError(
					'The shot needs a scene timeline.',
					'Pause on a frame in the scene sequence.'
				);
			const samples = (input.poseSamples ?? []).map((sample) => {
				const bounds = boundsAt(sample);
				if (sample.frame === null || !bounds)
					throw new FramingError(
						'The shot has no usable frame.',
						'Start on a frame with a visible selection.'
					);
				return { frame: sample.frame, bounds };
			});
			const lastFrame = Math.round((durationNs * fps) / 1e9);
			const keys = shotKeys(motion, frame.camera, limits, samples, fps, lastFrame);
			const start = Math.round((keys[0]!.frame * 1e9) / fps);
			const end = Math.round((keys[keys.length - 1]!.frame * 1e9) / fps);
			if (
				cameraClips.some((clip) => {
					const from = Number(clip.startNs);
					return from < end && from + Number(clip.lengthNs) > start;
				})
			)
				throw new FramingError(
					'An enabled camera clip overlaps this shot.',
					'Choose a free interval or trim the overlapping camera clip.'
				);
			return bakeCamera(motion, keys, fps, nextCameraPlacement(invocations), occupied);
		}
		if (cameraClips.length)
			throw new FramingError(
				'The output camera has authored motion.',
				'Disable the camera tracks before editing the base composition.'
			);
		const bounds = boundsAt(frame);
		const shot =
			id === 'focus-selection' && bounds
				? focusCamera(frame.camera, limits, bounds)
				: fixedCamera(frame.camera, limits, bounds);
		const at = (field: string) => ({ handle: settings, fields: ['camera', field].map(localId) });
		const changes: Change[] = [
			{ kind: 'set', at: at('eye'), value: { kind: 'vec3', value: shot.eye } },
			{ kind: 'set', at: at('target'), value: { kind: 'vec3', value: shot.target } },
			{ kind: 'set', at: at('focus_m'), value: { kind: 'float', value: shot.focus } }
		];
		for (const field of ['eye_parent', 'target_parent'])
			if (reader.reference(settings, 'camera', field))
				changes.push({ kind: 'reference', at: at(field) });
		if (reader.value(settings, 'bool', 'camera', 'target_bounds'))
			changes.push({ kind: 'set', at: at('target_bounds'), value: { kind: 'bool', value: false } });
		return { changes };
	} catch (error) {
		if (!(error instanceof FramingError)) throw error;
		return {
			changes: [],
			review: {
				diagnostics: [
					{
						code: localId('camera-framing'),
						severity: 'error',
						expected: 'A camera composition within the safe area and clipping range',
						actual: error.message,
						remedy: error.remedy,
						...(selected.length ? { subjects: selected.slice(0, 16) } : {})
					}
				]
			}
		};
	}
}
