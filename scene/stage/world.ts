import type { Change, Literal, Proposal } from '../changes.ts';
import { localId } from '../identity.ts';
import { CaptureReader, type SceneCapture } from './capture.ts';

export const worldTools = [
	{ id: 'clear-environment', label: 'Clear environment' },
	{ id: 'studio-environment', label: 'Studio environment' },
	{ id: 'exterior-environment', label: 'Exterior environment' }
] as const;

export default function render() {
	return 'Choose an environment or edit Media Parameters → World. Set Metres per scene unit to calibrate Depth and fog. For a textured background, set Background type to Texture and choose a Background image.';
}

export function action({
	id,
	input
}: {
	readonly id: string;
	readonly input: SceneCapture;
}): Proposal {
	if (!worldTools.some((tool) => tool.id === id)) throw Error('Unknown environment.');
	const { settings } = new CaptureReader(input);
	const enabled = id !== 'clear-environment';
	const exterior = id === 'exterior-environment';
	const changes: Change[] = [];
	const write = (value: Literal, ...fields: string[]) =>
		changes.push({
			kind: 'set',
			at: { handle: settings, fields: ['world', ...fields].map(localId) },
			value
		});
	const flag = (value: boolean, ...fields: string[]) => write({ kind: 'bool', value }, ...fields);
	flag(enabled, 'background', 'enabled');
	write({ kind: 'enum', value: enabled ? 'gradient' : 'clear' }, 'background', 'kind');
	flag(enabled, 'ground', 'enabled');
	flag(false, 'grid', 'enabled');
	flag(exterior, 'horizon');
	flag(exterior, 'fog', 'enabled');
	flag(enabled, 'shadows');
	if (enabled) {
		write(
			{ kind: 'color', value: exterior ? [0.2, 0.39, 0.67, 1] : [0.13, 0.15, 0.19, 1] },
			'background',
			'top'
		);
		write(
			{ kind: 'color', value: exterior ? [0.65, 0.74, 0.85, 1] : [0.05, 0.06, 0.08, 1] },
			'background',
			'bottom'
		);
		write(
			{ kind: 'color', value: exterior ? [0.21, 0.24, 0.16, 1] : [0.18, 0.19, 0.21, 1] },
			'ground',
			'color'
		);
	}
	if (exterior) {
		write({ kind: 'float', value: 0.025 }, 'fog', 'density');
		write({ kind: 'color', value: [0.65, 0.74, 0.85, 1] }, 'fog', 'color');
	}
	return { changes };
}
