import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFrames, checkTimes } from './recorder-analysis.mjs';

test('Recorded pixels must match the independent export even with a clean manifest', () => {
	const ref = ['a', 'b', 'c'];
	assert.throws(() => checkFrames(['a', 'a', 'a'], ref, false), /frame 1/);
	assert.throws(() => checkFrames(['b', 'c', 'a'], ref, false), /frame 0/);
	assert.throws(() => checkFrames(['a', 'b', 'c'], ['a', 'b', 'b'], false), /indistinguishable/);
	assert.throws(() => checkFrames(['a', 'b'], ref, false));
	const proof = checkFrames([...ref, 'd'], ref, false);
	assert.equal(proof.checked, 3);
	assert.equal(proof.decodedSha256, proof.referenceSha256);
});

test('A complete loop must wrap on exactly the first reference frame', () => {
	const ref = ['a', 'b', 'c'];
	assert.throws(() => checkFrames([...ref, 'c'], ref, true), /frame 3/);
	const proof = checkFrames([...ref, 'a', 'b'], ref, true);
	assert.equal(proof.checked, 5);
	assert.equal(proof.looped, 2);
	assert.equal(proof.decodedSha256, proof.referenceSha256);
});

test('Check each original presentation timestamp and duration against the requested frame rate', () => {
	const stream = {
		codec_name: 'prores',
		pix_fmt: 'yuv422p10le',
		time_base: '1/15360',
		width: 1920,
		height: 720
	};
	const settings = { fps: 60, extent: [1920, 720] };
	const verify = (frames) => checkTimes(stream, frames, 3, settings);
	const frames = [0, 256, 512].map((pts) => ({ pts, duration: 256 }));
	verify(frames);
	assert.throws(() => verify(frames.slice(1)));
	assert.throws(() => verify(frames.map((f) => ({ ...f, pts: f.pts + 1 }))), /time at frame 0/);
	assert.throws(() => verify([frames[0], frames[0], frames[2]]), /time at frame 1/);
	assert.throws(
		() => verify([...frames.slice(0, 2), { pts: 512, duration: 0 }]),
		/duration at frame 2/
	);
});
