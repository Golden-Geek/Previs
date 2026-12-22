import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const command = promisify(execFile);
const tool = async (name, args) =>
	(await command(name, args, { windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024 }))
		.stdout;
const ffmpeg = process.env.MAPGYVER_RECORDER_FFMPEG ?? 'ffmpeg';
const digest = (values) => createHash('sha256').update(values.join('\n')).digest('hex');

// Preserve the container time base. A decoder which synthesizes a frame rate
// would hide gaps or nonzero starts in the actual recorded timestamps.
export function checkTimes(stream, frames, count, { fps, extent }) {
	assert.equal(stream.codec_name, 'prores');
	assert.equal(stream.pix_fmt, 'yuv422p10le');
	assert.deepEqual([stream.width, stream.height], extent);
	const [num, den] = stream.time_base.split('/').map(Number);
	assert(Number.isSafeInteger(num) && num > 0 && Number.isSafeInteger(den) && den > 0);
	assert.equal(frames.length, count);
	for (const [i, { pts, duration }] of frames.entries()) {
		assert.equal(pts * num * fps, i * den, 'Incorrect presentation time at frame ' + i);
		assert.equal(duration * num * fps, den, 'Incorrect frame duration at frame ' + i);
	}
}
export function checkFrames(actual, reference, allowLoop) {
	assert(actual.length >= reference.length && reference.length > 1);
	const distinct = new Set(reference).size;
	assert.equal(distinct, reference.length, 'Reference contains indistinguishable frames');
	let checked = 0;
	for (const [index, hash] of actual.entries()) {
		if (!allowLoop && index >= reference.length) break;
		assert.equal(
			hash,
			reference[index % reference.length],
			'Recorded pixels disagree with independently evaluated frame ' + index
		);
		checked++;
	}
	return {
		checked,
		distinct,
		looped: checked - reference.length,
		decodedSha256: digest(actual.slice(0, reference.length)),
		referenceSha256: digest(reference)
	};
}

async function decode(file, frames, settings) {
	const data = JSON.parse(
		await tool('ffprobe', [
			'-v',
			'error',
			'-select_streams',
			'v:0',
			'-show_entries',
			'stream=codec_name,pix_fmt,width,height,time_base:frame=pts,duration',
			'-of',
			'json',
			file
		])
	);
	assert.equal(data.streams.length, 1);
	checkTimes(data.streams[0], data.frames, frames, settings);
	const output = await tool(ffmpeg, [
		'-v',
		'error',
		'-i',
		file,
		'-map',
		'0:v:0',
		'-an',
		'-fps_mode',
		'passthrough',
		'-pix_fmt',
		'yuv422p10le',
		'-f',
		'framehash',
		'-hash',
		'sha256',
		'-'
	]);
	const hashes = output
		.split(/\r?\n/)
		.filter((line) => line.startsWith('0,'))
		.map((row) => row.split(',').at(-1).trim());
	assert.equal(hashes.length, frames);
	assert(hashes.every((hash) => /^[a-f0-9]{64}$/.test(hash)));
	return hashes;
}

async function manifest({ folder, frames }, { fps, extent }, channels) {
	const data = JSON.parse(await readFile(path.join(folder, 'take.json'), 'utf8'));
	assert.equal(data.realtime, false);
	assert.equal(data.codec, 'ProRes');
	assert.equal(data.frameRate, fps);
	assert.equal(data.frameCount, frames);
	assert.equal(data.durationNs, Math.floor((frames * 1e9) / fps));
	assert.deepEqual(data.resolution, extent);
	assert.equal(data.repeatedVideoFrames, 0);
	assert.equal(data.discardedQueuedVideoFrames, 0);
	assert.equal(data.receivedVideoFrames, frames * channels.length);
	assert.deepEqual(
		data.tracks.map((t) => t.source),
		channels.map((reference) => ({ kind: 'Channel', reference }))
	);
	return data;
}

export async function verify({ name, channels, settings, paired, references }, root) {
	const take = await manifest(paired, settings, channels);
	const target = settings.fps * settings.seconds;
	assert(paired.frames >= target);
	assert.equal(references.length, channels.length);
	const summary = {
		name,
		...settings,
		frames: paired.frames,
		repeated: take.repeatedVideoFrames,
		discarded: take.discardedQueuedVideoFrames,
		recordMs: paired.elapsedMs,
		tracks: []
	};
	for (const [i, track] of take.tracks.entries()) {
		const ref = references[i];
		assert.equal(ref.frames, target);
		const compare = await manifest(ref, settings, [channels[i]]);
		const file = path.join(paired.folder, track.file);
		console.log('Checking decoded pixels and timestamps', track.label);
		const [actual, expected] = await Promise.all([
			decode(file, paired.frames, settings),
			decode(path.join(ref.folder, compare.tracks[0].file), ref.frames, settings)
		]);
		await writeFile(
			path.join(root, name + '-' + i + '-decoded.json'),
			JSON.stringify({ actual, expected })
		);
		const verified = checkFrames(actual, expected, settings.completeLoop);
		summary.tracks.push({
			label: track.label,
			source: track.source.reference,
			referenceMs: ref.elapsedMs,
			...verified
		});
		if (name === 'carriage') {
			for (const index of settings.completeLoop ? [180, 660, 900] : [0]) {
				await tool(ffmpeg, [
					'-v',
					'error',
					'-ss',
					String(index / settings.fps),
					'-i',
					file,
					'-frames:v',
					'1',
					'-vf',
					'scale=768:288:flags=area',
					'-q:v',
					'2',
					'-update',
					'1',
					'-y',
					path.join(root, track.label + '-' + index + '.jpg')
				]);
			}
		}
	}
	return summary;
}
