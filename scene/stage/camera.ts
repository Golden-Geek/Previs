import type { Change, Proposal } from '../changes.ts';
import { localId } from '../identity.ts';
import { CaptureReader, type SceneCapture } from './capture.ts';
import { combineBounds, fixedCamera, focusCamera, FramingError } from './framing.ts';

const currentPose = { count: 1, spanSeconds: 0 };
export const cameraTools = [
	{ id: 'focus-selection', label: 'Focus on selection', poseSamples: currentPose },
	{ id: 'fixed-composition', label: 'Keep fixed composition', poseSamples: currentPose }
] as const;

export default function render() {
	return 'Select an assembly in the 3D Editor. Use Focus on selection to fit it to the output, or Keep fixed composition to capture the current camera. Set Safe margin and Screen offset under Output camera.';
}

export function action({
	id,
	input
}: {
	readonly id: string;
	readonly input: SceneCapture;
}): Proposal {
	if (!cameraTools.some((tool) => tool.id === id)) throw Error('Unknown camera tool.');
	const reader = new CaptureReader(input);
	const settings = reader.settings;
	const selected = [...new Set(input.selected ?? [])];
	const frame = input.poseSamples?.[0];
	if (!input.extent || !frame?.camera)
		throw Error('The review output and sampled camera are unavailable.');
	const moving = reader.roots.some(
		(clip) =>
			clip.root === 'clip' &&
			clip.enabled &&
			reader
				.rows(clip.handle, 'tracks')
				.some(
					(track) => reader.item(track).enabled && reader.value(track, 'enum', 'role') === 'camera'
				)
	);
	try {
		if (moving)
			throw new FramingError(
				'The output camera has authored motion.',
				'Disable the camera tracks before editing the base composition.'
			);
		const boxes = frame.selection.flatMap(({ bounds }) => (bounds ? [bounds] : []));
		if (boxes.length !== selected.length || (id === 'focus-selection' && !boxes.length))
			throw new FramingError(
				'The selection has no usable visible bounds.',
				'Select visible parts or an assembly with visible descendants.'
			);
		const bounds = combineBounds(boxes);
		const limits = {
			aspect: input.extent.width / input.extent.height,
			margin: reader.value(settings, 'float', 'camera', 'safe_margin'),
			offset: reader.value(settings, 'vec2', 'camera', 'screen_offset'),
			metersPerUnit: reader.value(settings, 'float', 'world', 'meters_per_unit')
		};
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
