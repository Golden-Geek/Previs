import test from 'node:test';
import assert from 'node:assert/strict';
import { frameGuides } from '../guides.ts';
import { outgoingCaption } from '../../../apps/mapgyver/ui/src/lib/media/references.ts';

const lanes = (n) => Array.from({ length: n }, () => [0, 0, 0, 0]);
function input() {
	const uniforms = lanes(22),
		rows = [lanes(30)];
	uniforms[0] = [0, 1, -4, 0];
	uniforms[1] = [0, 1, 1, 0];
	uniforms[2][0] = 50;
	uniforms[3][0] = 15;
	rows[0][1] = [3, 1, 4, 0];
	rows[0][3] = [1, 2, 3, 0];
	return { uniforms, rows };
}
test('guides use sampled camera roll, forward, clock and oscillation', () => {
	const scene = input(),
		u = scene.uniforms;
	const still = frameGuides(scene);
	assert.deepEqual(still.target, [0, 1, -3]);
	assert.equal(still.roll, 15);
	u[18][0] = 1;
	u[19][0] = 0.5;
	u[20] = [0.5, 0, 1, 0];
	const moving = frameGuides(scene);
	assert.ok(
		Math.abs(
			moving.roll -
				(15 + 0.66 * Math.sin((0.53 * Math.PI) / 2) + 0.14 * Math.sin((1.79 * Math.PI) / 2))
		) < 1e-8
	);
	assert(moving.target[1] > 1);
	assert(moving.target[0] > 0);
});
test('guides skip wrapping motion and directional lights and limit resizing to primitives', () => {
	const scene = input(),
		r = scene.rows[0];
	for (const [kind, form] of [
		[0, 'box'],
		[1, 'sphere'],
		[2, 'anchor'],
		[11, 'anchor'],
		[13, 'anchor'],
		[14, 'skip']
	]) {
		r[0][0] = kind;
		const guide = frameGuides(scene).items[0];
		assert.equal(guide.form, form);
		assert.deepEqual(guide.center, [3, 1, 4]);
	}
	r[0][0] = 0;
	r[25][2] = -20;
	assert.equal(frameGuides(scene).items[0].form, 'skip');
	scene.rows = [];
	assert.deepEqual(frameGuides(scene).items, []);
});
test('camera and explicit target are disclosed without private handles and can be omitted', () => {
	const entry = {
		frame: { guides: frameGuides(input()), targets: [{ name: 'ball', id: 'PRIVATE' }] },
		caption: 'Direction',
		marks: [
			{
				kind: 'arrow',
				slot: 0,
				depth: 3.5,
				points: [
					[0.2, 0.3],
					[0.6, 0.7]
				],
				color: '#ff0000'
			}
		]
	};
	const text = outgoingCaption(entry);
	assert.match(text, /Camera eye/);
	assert.match(text, /move @ball to camera depth 3.5/);
	assert(!text.includes('PRIVATE'));
	assert.equal(outgoingCaption({ ...entry, includeMarks: false }), 'Direction');
});
