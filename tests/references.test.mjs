import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	attachments,
	point,
	dimensions,
	picture
} from '../../../apps/mapgyver/ui/src/lib/media/references.ts';
import { prepareScript } from '../custom.ts';
import { focusPrompt } from '../focus.ts';
import { traveler, brief } from './traveler.mjs';

test('drawing coordinates follow the displayed canvas through scaling and out-of-bounds drags', () => {
	const rect = { left: 210, top: 34, width: 500, height: 300 };
	assert.deepEqual(point(460, 109, rect), [0.5, 0.25]);
	assert.deepEqual(point(25, 714, rect), [0, 1]);
	assert.deepEqual(dimensions(1920, 720), [1024, 384]);
	assert.deepEqual(dimensions(720, 1280), [576, 1024]);
	assert.throws(() => dimensions(0, 100));
});

test('attachment serialization carries only approved JPEGs, captions and optional times, in order', async () => {
	const entries = [
		{
			jpeg: 'data:image/jpeg;base64,abc',
			at: 0,
			caption: 'Start',
			file: 'private.png',
			marks: [{ label: 'unused' }]
		},
		{ jpeg: 'data:image/jpeg;base64,def', caption: 'Palette', marks: [] }
	];
	const { metadata, reviewImages } = attachments(entries);
	assert.deepEqual(metadata, { references: [{ caption: 'Start', at: 0 }, { caption: 'Palette' }] });
	assert.deepEqual(reviewImages, ['abc', 'def']);
	assert.deepEqual(attachments([]), { metadata: {}, reviewImages: [] });
	await assert.rejects(picture(new File(['<svg/>'], 'image.png', { type: 'image/png' })), /PNG/);
});

test('mark disclosure uses normalized coordinates, correct color channels and explicit opt-out', () => {
	const entry = {
		jpeg: 'data:image/jpeg;base64,a',
		caption: 'Direct',
		marks: [
			{
				kind: 'arrow',
				points: [
					[0, 0.123456],
					[0.75, 1]
				],
				color: '#ff8000',
				label: 'slide'
			}
		]
	};
	const caption = () => attachments([entry]).metadata.references[0].caption;
	assert.equal(
		caption(),
		'Direct\nMarks (0–1 from top left)\narrow "slide" sRGB [1,0.502,0] (0,0.1235) to (0.75,1)'
	);
	entry.includeMarks = false;
	assert.equal(caption(), 'Direct');
});
test('references accompany the initial request or a focused edit only and stay separate from frame consent', () => {
	const references = [{ caption: 'Layout' }, { caption: 'Cue', at: 2 }];
	for (const prompt of [
		prepareScript({ ...brief, references, visual_review: false }),
		focusPrompt({ prompt: 'Edit', rows: [], references })
	]) {
		assert.equal(prompt.imageCount, 2);
		assert.deepEqual(JSON.parse(prompt.input).references, references);
	}
	for (const visual_review of [false, true]) {
		const repair = prepareScript({
			...brief,
			previous: traveler,
			references,
			visual_review,
			reviewFrames: [0]
		});
		assert.equal(repair.imageCount, visual_review ? 1 : 0);
		assert(!('references' in JSON.parse(repair.input)));
	}
});
