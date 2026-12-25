import assert from 'node:assert/strict';
import test from 'node:test';
import { combineBounds, fixedCamera, focusCamera, FramingError } from '../scene/stage/framing.ts';

const camera = { eye: [0, 0, -12], target: [0, 0, 0], fov: 60, roll: 0 };
const settings = { aspect: 1, margin: 0.1, metersPerUnit: 1, offset: [0, 0] };
const bounds = { min: [-4, -0.5, -0.5], max: [4, 0.5, 0.5] };
const slope = Math.tan(Math.PI / 6);
const project = ([x, y, z], { eye }, aspect) => {
	const height = (z - eye[2]) * slope;
	return [(x - eye[0]) / (height * aspect), (y - eye[1]) / height];
};

test('focus fits both frustum axes and preserves screen placement across aspect ratios', () => {
	const offset = [0.25, -0.2];
	const fit = (aspect) => focusCamera(camera, { ...settings, aspect, offset }, bounds);
	const portrait = fit(0.5);
	const landscape = fit(2);
	assert(portrait.focus > landscape.focus * 3);
	for (const [shot, aspect] of [
		[portrait, 0.5],
		[landscape, 2]
	]) {
		assert(
			project([0, 0, 0], shot, aspect).every((v, index) => Math.abs(v - offset[index]) < 0.00001)
		);
		for (const x of [-4, 4])
			for (const y of [-0.5, 0.5])
				for (const z of [-0.5, 0.5])
					assert(project([x, y, z], shot, aspect).every((v) => Math.abs(v) <= 0.8));
	}
});

test('focus uses both the near face and the highest face in a tall assembly', () => {
	const tall = combineBounds([bounds, { min: [-1, 0, 0], max: [1, 12, 4] }]);
	assert.deepEqual(tall, { min: [-4, -0.5, -0.5], max: [4, 12, 4] });
	const shot = focusCamera(camera, { ...settings, aspect: 3 }, tall);
	assert(project([0, 12, -0.5], shot, 3)[1] > 0.79);
	assert(project([0, 12, -0.5], shot, 3)[1] < 0.8);
});

test('fixed composition preserves the view and validates its physical focal plane', () => {
	const fixed = fixedCamera(camera, { ...settings, metersPerUnit: 2 }, bounds);
	assert.deepEqual(fixed, { eye: camera.eye, target: camera.target, focus: 24 });
	assert.throws(
		() => fixedCamera(camera, { ...settings, metersPerUnit: 100 }, bounds),
		(error) => error instanceof FramingError && /Focus on selection/.test(error.remedy)
	);
});

test('an impossible fit offers a usable wider lens without changing the lens or poses', () => {
	const wide = { min: [-30, -0.5, -0.5], max: [30, 0.5, 0.5] };
	const narrow = { ...camera, fov: 20 };
	const large = { ...settings, metersPerUnit: 20 };
	assert.throws(
		() => focusCamera(narrow, large, wide),
		(error) => error instanceof FramingError && /75°/.test(error.remedy)
	);
	assert.equal(narrow.fov, 20);
	assert(focusCamera({ ...narrow, fov: 75 }, large, wide).focus < 1000);
	assert.throws(
		() => focusCamera(camera, { ...settings, offset: [0.5, 0], margin: 0.3 }, bounds),
		(error) => error instanceof FramingError && /outside the safe area/.test(error.message)
	);
});
