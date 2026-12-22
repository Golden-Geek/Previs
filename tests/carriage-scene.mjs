// The same direction and timeline are used for the live run and the hand-authored comparison.
export const description =
	'Inside an empty old-fashioned train carriage. Panoramic 8:3. Wood paneling, burgundy seats, luggage on the high rack above real open windows. Hills and trees race by outside. Nobody on board. +X is the front. Camera fixed at [0,1.58,-0.2]. Side walls at Z +/-1.8, end door at X=4.5. Use short JS loops for repeated boxes. Make window openings between a low sill, thin posts and a header. Keep aisle clear. No solid wall across windows. Limit to 64 objects after expansion.';
export const cues = [
	{
		at: 0,
		scene: 'Inside facing the window wall. Show seats and suitcases on the rack.',
		motion:
			'Outside only, landscape passes fast right to left along -X for all 18s. Disable floor grid.',
		camera: 'Hold side view targeting [0,1.58,3.8], FOV 73.'
	},
	{
		at: 10,
		scene: 'Still inside the same empty carriage.',
		motion: 'Landscape continues.',
		camera: 'Same side view. Start a smooth 90 degree turn right over two seconds. No cut.'
	},
	{
		at: 12,
		scene: 'End door ahead. A few seats and side windows in perspective.',
		motion: 'Landscape continues.',
		camera: 'Finish right turn. Hold facing front targeting [4,1.58,-0.2], FOV 41.'
	}
];

// A reproducible reference scene for assessing prompt fidelity and providing a
// usable shot even if a particular local model cannot complete the brief.
export function carriage() {
	const objects = [],
		actions = [];
	const oak = [0.43, 0.15, 0.043],
		dark = [0.093, 0.025, 0.014],
		brass = [0.91, 0.54, 0.14],
		wine = [0.45, 0.025, 0.044],
		teal = [0.025, 0.155, 0.14],
		ivory = [0.9, 0.66, 0.35];
	const add = (id, position, size, color, shape = 'box') => {
		objects.push({ id, position, size, color, shape, rotation: [0, 0, 0] });
	};
	const move = (target, channel, from, to = from) =>
		actions.push({ target, channel, from, to, start: 0, end: 18 });
	const box = (id, x, y, z, w, h, d, c) => add(id, [x, y, z], [w, h, d], c);
	box('parquet', 0, 0.055, 0, 9, 0.11, 3.75, oak);
	box('runner', 0, 0.117, 0, 9, 0.012, 1.25, teal);
	box('ceiling', 0, 2.85, 0, 9, 0.12, 3.85, ivory);
	box('chair_rail', 4.465, 1.08, 0, 0.065, 0.09, 3.8, brass);
	box('end', 4.55, 1.425, 0, 0.14, 2.85, 3.8, oak);
	box('architrave', 4.465, 1.25, 0, 0.06, 2.32, 1.19, brass);
	box('door', 4.42, 1.22, 0, 0.065, 2.23, 1.06, dark);
	box('glass', 4.38, 1.67, 0, 0.03, 0.87, 0.79, [0.2, 0.44, 0.47]);
	box('lower_panel', 4.38, 0.67, 0, 0.03, 0.75, 0.79, oak);
	add('handle', [4.32, 1.1, 0.4], [0.12, 0.12, 0.12], brass, 'sphere');
	for (const [i, x] of [3.5].entries()) {
		add('lamp' + i, [x, 2.72, 0], [0.5, 0.23, 0.5], ivory, 'sphere');
		move('lamp' + i, 'emission', [1.65, 0, 0]);
	}
	for (const side of [1, -1]) {
		const id = side === 1 ? 'left' : 'right';
		box(id + '_oak', 0, 0.54, side * 1.82, 9, 1.08, 0.12, oak);
		box(id + '_header', 0, 2.53, side * 1.82, 9, 0.64, 0.12, oak);
		box(id + '_sill', 0, 1.07, side * 1.77, 9, 0.09, 0.24, brass);
		box(id + '_rack', 0, 2.19, side * 1.58, 9, 0.09, 0.51, dark);
		box(id + '_rail', 0, 2.17, side * 1.325, 9, 0.035, 0.045, brass);
		for (const [i, x] of (side === 1 ? [-2.7, -0.9, 0.9, 2.7] : [0.9, 2.7]).entries()) {
			box(id + '_post' + i, x, 1.63, side * 1.82, 0.145, 1.16, 0.13, oak);
			box(id + '_back' + i, x, 0.81, side * 1.2, 0.19, 1.31, 1.03, wine);
			if (side === 1 && Math.abs(x) < 2)
				box(id + '_trim' + i, x, 1.46, side * 1.2, 0.205, 0.055, 1.04, brass);
		}
		for (const [i, x] of (side === 1 ? [-1.8, 0, 1.8, 3.6] : [1.8, 3.6]).entries()) {
			if (x === 0 || x === 1.8)
				box(id + '_cushion' + i, x, 0.47, side * 1.2, 1.64, 0.34, 1.02, wine);
		}
	}
	for (const [i, x] of [-1.32, -0.38, 1.56].entries()) {
		const h = [0.28, 0.22, 0.33][i];
		box('case' + i, x, 2.235 + h / 2, 1.57, 0.79, h, 0.39, [teal, dark, wine][i]);
		for (const [k, dx] of [-0.235, 0.235].entries())
			box('strap' + i + '_' + k, x + dx, 2.235 + h / 2, 1.57, 0.046, h + 0.012, 0.4, brass);
		box('grip' + i, x, 2.265 + h, 1.406, 0.21, 0.067, 0.065, i === 1 ? brass : dark);
	}
	// Each row wraps beyond the sightlines of both window walls. Stagger
	// the repeats so poles, trees and ridges do not recur in lockstep.
	function passing(id, x, y, z, size, color, shape, period) {
		add(id, [x, y, z], size, color, shape);
		move(id, 'passing', [0, 0, 0], [-period, 0, 0]);
	}
	for (const [i, x] of [-144, 9, 153, -78, 123].entries()) {
		const height = [10, 14, 8, 12, 9][i];
		passing(
			'hill' + i,
			x,
			height / 2,
			[38, 42, 34, -35, -31][i],
			[i < 3 ? 171 : 218, height, 12],
			[0.085, 0.24, 0.39],
			'terrain',
			i < 3 ? 438 : 480
		);
	}
	for (const [i, x] of [-20, 1, 23, 34, -21, 12].entries()) {
		const height = 4 + (i % 3) * 0.65;
		passing(
			'pine' + i,
			x,
			height / 2,
			[8, 11, 9, 7, -9, -6][i],
			[2.45, height, 2.4],
			teal,
			'pine',
			i < 4 ? 82 : 72
		);
	}
	for (const [i, x] of [5, -12, 9].entries())
		passing('pole' + i, x, 2.5, i < 2 ? 4.4 : -4.4, [0.16, 5, 0.16], dark, 'box', i < 2 ? 34 : 36);
	move('world', 'grid', [0, 0, 0]);
	move('world', 'sun', [-0.53, 0.87, -0.37]);
	move('world', 'floor', [0.31, 0.43, 0.2]);
	move('world', 'sky', [0.11, 0.4, 0.73]);
	move('world', 'horizon', [0.97, 0.78, 0.47]);
	move('world', 'tint', [1, 0.86, 0.63]);
	move('world', 'intensity', [1.14, 0, 0]);
	return {
		script: '',
		objects,
		actions,
		cameras: cues.map(({ at }, cue) => ({
			cue,
			eye: [0, 1.58, -0.2],
			target: at === 12 ? [4, 1.58, -0.2] : [0, 1.58, 3.8],
			fov: at === 12 ? 41 : 73
		}))
	};
}
