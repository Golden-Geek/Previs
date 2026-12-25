import { defineExtension, type FeatureContracts } from '@golden/sdk';

type Check = FeatureContracts['studio.previs.check@1'];
type Vec = readonly number[];
type Camera = Check['input']['samples'][number]['camera'];
type Bounds = Check['input']['samples'][number]['targets'][number]['bounds'];
const subtract = (a: Vec, b: Vec) => a.map((n, i) => n - b[i]!);
const dot = (a: Vec, b: Vec) => a.reduce((sum, n, i) => sum + n * b[i]!, 0);
const cross = (a: Vec, b: Vec) => [
	a[1]! * b[2]! - a[2]! * b[1]!,
	a[2]! * b[0]! - a[0]! * b[2]!,
	a[0]! * b[1]! - a[1]! * b[0]!
];
const unit = (v: Vec) => {
	const length = Math.hypot(...v);
	return length > 0 ? v.map((n) => n / length) : undefined;
};

function overflow(camera: Camera, bounds: Bounds, margin: number) {
	const forward = unit(subtract(camera.aim, camera.eye));
	if (!forward) return undefined;
	const right = unit(cross(Math.abs(forward[1]!) > 0.999 ? [0, 0, 1] : [0, 1, 0], forward))!;
	const up = cross(forward, right);
	const slope = Math.tan((camera.fovYDeg * Math.PI) / 360);
	let outside = 0;
	for (const x of [-1, 1])
		for (const y of [-1, 1])
			for (const z of [-1, 1]) {
				const corner = [x, y, z].map((sign, i) => bounds.center[i]! + (sign * bounds.size[i]!) / 2);
				const direction = subtract(corner, camera.eye);
				const halfHeight = dot(direction, forward) * slope;
				if (halfHeight <= 0) return undefined;
				const projected =
					Math.max(Math.abs(dot(direction, right)) / camera.aspect, Math.abs(dot(direction, up))) /
					halfHeight;
				outside = Math.max(outside, projected - (1 - 2 * margin));
			}
	return outside;
}

export default defineExtension({
	id: 'lab.previs-margin',
	name: 'Frame margin example',
	version: '1.0.0',
	dependencies: [{ id: 'studio.previs', range: '^0.30.0-alpha.19' }],
	requires: [{ owner: 'studio.previs', id: 'studio.previs.check', major: 1 }],
	contributes: [
		{
			id: 'margin',
			contract: 'studio.previs.check',
			major: 1,
			kind: 'provide',
			handler: 'margin',
			data: {
				label: 'Frame margin',
				summary: 'Check the projected corners of sampled assembly bounds.',
				capabilities: ['screen-margin'],
				search: ['bounds', 'framing'],
				inputs: [],
				outputs: ['diagnostic'],
				attachments: [],
				requires: ['sampled-bounds'],
				estimate: { transforms: 0, drawables: 0, components: 0, tracks: 0, keys: 0 }
			}
		}
	],
	activate(ctx) {
		ctx.features.bind('margin', (request): Check['output'] => {
			const targets = new Set(request.targets.map(({ handle }) => handle));
			const reports = new Map<string, { value: number; atS: number }>();
			for (const goal of request.goals) {
				if (goal.key !== 'screen-margin') continue;
				const selected = new Set(goal.targets);
				for (const sample of request.samples) {
					if (sample.atS < request.interval.startS || sample.atS > request.interval.endS) continue;
					for (const { handle, bounds } of sample.targets) {
						if (!targets.has(handle) || !selected.has(handle)) continue;
						const value = overflow(sample.camera, bounds, goal.margin ?? 0.1);
						if (value !== undefined && value > (reports.get(handle)?.value ?? 0))
							reports.set(handle, { value, atS: sample.atS });
					}
				}
			}
			return {
				diagnostics: [...reports].map(([handle, { value, atS }]) => ({
					code: 'screen-margin',
					severity: 'warning',
					message: 'Sampled bounds cross the screen margin.',
					targets: [handle],
					interval: { startS: atS, endS: atS },
					metrics: [
						{
							key: 'normalized-overflow',
							value: Math.round(Math.min(value, 1e6) * 1e4) / 1e4,
							unit: 'scalar'
						}
					],
					suggestion: 'Widen the frame or reposition the output camera.'
				}))
			};
		});
	}
});
