// A compact model response, shared by package and installed desktop tests.
const object = (id, shape, position, size, color, rotation = [0, 0, 0]) => ({
	id,
	shape,
	position,
	size,
	color,
	rotation
});
const move = (target, channel, from, to, start = 0, end = 12) => ({
	target,
	channel,
	from,
	to,
	start,
	end
});
export const traveler = {
	script: '',
	objects: [
		object('walker', 'traveler', [-4, 0.9, 0], [1.35, 1.8, 0.6], [1, 0.065, 0.016]),
		object('swifts', 'flock', [5, 3.8, 5], [0.55, 0.47, 1.15], [0.035, 0.059, 0.095]),
		object('pass', 'ridge', [0, 2.1, 25], [18, 4.2, 12], [0.095, 0.2, 0.32]),
		object('trees', 'grove', [-9, 2, 8], [1.8, 4, 1.7], [0.056, 0.21, 0.17]),
		object('fir', 'pine', [6, 2.6, 6], [2.25, 5.2, 2.3], [0.045, 0.16, 0.13]),
		object('boulder', 'rock', [4, 0.4, 2], [2, 1.3, 1.7], [0.22, 0.24, 0.31]),
		object('stone', 'rock', [-2, 0.15, -1.7], [0.62, 0.45, 0.6], [0.26, 0.19, 0.15]),
		object('clouds', 'cloudbank', [1, 6.8, 21], [7, 1.8, 3], [0.6, 0.69, 0.79]),
		object('gate', 'ring', [4.5, 1.53, 1.2], [3.1, 0.42, 3.1], [0.93, 0.44, 0.12], [90, 0, 0])
	],
	cameras: [
		{ cue: 0, eye: [-2.7, 1.55, -6.8], target: [-2.2, 1.8, 1], fov: 43 },
		{ cue: 1, eye: [-0.9, 1.35, -5.7], target: [-1, 1.6, 1.2], fov: 43 },
		{ cue: 2, eye: [5.5, 1.22, -4], target: [2.25, 1.45, 0.55], fov: 41 }
	],
	actions: [
		move('walker', 'position', [-4, 0.9, 0], [1, 0.9, 0.4], 0, 8),
		move('walker', 'position', [1, 0.9, 0.4], [3.3, 0.9, 0.4], 8, 12),
		move('swifts', 'position', [5, 3.8, 5], [-5, 3.3, 4]),
		move('clouds', 'position', [1, 6.8, 21], [5, 6.8, 21]),
		move('gate', 'emission', [0, 0, 0], [1.6, 0, 0], 8, 12),
		move('gate', 'roughness', [0.8, 0, 0], [0.12, 0, 0]),
		move('world', 'sky', [0.03, 0.055, 0.18], [0.07, 0.32, 0.6]),
		move('world', 'horizon', [0.64, 0.21, 0.12], [0.98, 0.66, 0.33]),
		move('world', 'sun', [0.19, 0.035, 1], [0.22, 0.49, 1]),
		move('world', 'tint', [1, 0.42, 0.18], [1, 0.91, 0.72]),
		move('world', 'intensity', [0.52, 0, 0], [1.65, 0, 0]),
		move('world', 'floor', [0.24, 0.15, 0.13], [0.41, 0.33, 0.2]),
		move('world', 'grid', [0, 0, 0], [0, 0, 0])
	]
};
export const brief = {
	description:
		'Red-jacketed traveler hiking at dawn through a high mountain pass to a luminous ring.',
	duration: 12,
	fps: 60,
	seed: 42,
	cues: [
		{
			at: 0,
			scene: 'Grove of pines, rocks and low clouds.',
			motion: 'Walk right. A flock flies left.',
			camera: 'Wide tracking shot',
			cut: false
		},
		{ at: 4, scene: 'Sunrise', motion: 'Birds cross overhead', camera: 'Hold', cut: false },
		{
			at: 8,
			scene: 'The gate lights up',
			motion: 'Walk toward it',
			camera: 'Closer three-quarter view',
			cut: true
		}
	]
};
