// Run from the repository root with MAPGYVER_TEST_BINARY pointing at the Windows release build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInitialScreenDesktop } from '../../../apps/mapgyver/tests/headless/initial-screen-host.mjs';
import { windowCaptureSource } from '../../../apps/mapgyver/tests/browser/native-latency.mjs';
import {
	latestNativeAdapter,
	latestSubmittedSchedule
} from '../../../apps/mapgyver/tests/browser/particle-trace-stream.mjs';
import { analyzePreview } from './cadence-analysis.mjs';
import { loadTrace } from '../../../apps/mapgyver/tests/browser/extension-media-sustained-analysis.mjs';

const [output, mode, ...extra] = process.argv.slice(2);
assert(
	output && (!mode || mode === '--smoke') && !extra.length,
	'Pass a fresh output directory and optionally --smoke'
);
const directory = path.resolve(output);
const trace = path.join(directory, 'traces');
await mkdir(directory);
await mkdir(trace);
const archive = path.resolve(
	process.env.MAPGYVER_TEST_PREVIS_ARCHIVE ??
		'extensions/previs/dist/Previs-0.28.0.golden-extension'
);
const example = path.resolve(
	process.env.MAPGYVER_TEST_PREVIS_EXAMPLE ?? 'extensions/previs/examples/Carriage-100kmh.mapgyver'
);
const project = await readFile(example);
const fixture = JSON.parse(project).root.children.find((n) => n.type === 'mapgyver.media.manager')
	.children[0];
const media = fixture.uuid;
const extent = { width: 1920, height: 1080 };
const digest = (data) => createHash('sha256').update(data).digest('hex');
const receipt = {
	mode: mode ? 'smoke' : 'qualification',
	archive: path.basename(archive),
	archiveSha256: digest(await readFile(archive)),
	example: path.basename(example),
	projectSha256: digest(project),
	binarySha256: digest(await readFile(process.env.MAPGYVER_TEST_BINARY)),
	extent,
	warmupSeconds: mode ? 2 : 30,
	seconds: mode ? 5 : 60
};
const write = (name, object) =>
	writeFile(path.join(directory, name + '.json'), JSON.stringify(object, null, 2) + '\n');
const fold = process.env.MAPGYVER_TEST_FOLD;
const native = await openInitialScreenDesktop(directory, {
	launchArgs: [
		'--install-extension',
		archive,
		...(fold ? ['--install-extension', path.resolve(fold)] : [])
	],
	watchdogMs: 240000,
	environment: {
		MAPGYVER_NATIVE_DIAGNOSTICS: trace,
		MAPGYVER_NATIVE_DIAGNOSTICS_SUSTAINED: '1',
		MAPGYVER_GPU_PASSES: '1',
		MAPGYVER_WEB_PROFILE_ROOT: path.join(directory, 'web-profiles'),
		LOCALAPPDATA: path.join(directory, 'local'),
		MAPGYVER_AUTOMATION_DISABLE_DISPLAY_OUTPUTS: '1'
	}
});
const { app, base } = native;
receipt.pid = app.pid;
const command = (program, args) =>
	execFileSync(program, args, { encoding: 'utf8', windowsHide: true, timeout: 50000 });
const controls = (names, ...flags) =>
	command('powershell', [
		'-NoProfile',
		'-File',
		'apps/mapgyver/tests/native/workbench-controls.ps1',
		'-ProcessId',
		String(app.pid),
		'-Controls',
		names,
		...flags
	]);
let token;
async function post(route, payload) {
	const response = await fetch(base + '/api/ui/' + route, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(token && { Authorization: 'Bearer ' + token })
		},
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(10000)
	});
	if (!response.ok) assert.fail(route + ' ' + response.status + ' ' + (await response.text()));
	return response.json();
}
async function intent(value) {
	const ack = await post('intent', value);
	assert(ack.success, JSON.stringify(ack));
	return ack.result?.value;
}
const operation = (operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
const set = (node, value) =>
	intent({ kind: 'setParam', node: node.node_id, value, behaviour: 'Append' });
function workbench() {
	const windows = JSON.parse(
		command('python', [
			'-B',
			'apps/mapgyver/tests/native_output/window_state.py',
			String(app.pid),
			'--main'
		])
	);
	assert.equal(windows.length, 1);
	const [window] = windows;
	assert(window.visible && !window.minimized);
	return window;
}
function preview() {
	const region = JSON.parse(controls('Channel preview', '-PreviewBounds'));
	const window = workbench();
	const width = Math.min(region.width, (region.height * extent.width) / extent.height);
	const height = (width * extent.height) / extent.width;
	return {
		hwnd: window.hwnd,
		viewport: window.bounds.extent,
		dpr: 1,
		left: Math.round(region.left - window.bounds.left + (region.width - width) / 2),
		top: Math.round(region.top - window.bounds.top + (region.height - height) / 2),
		width: Math.round(width),
		height: Math.round(height)
	};
}
// Use only the owned workbench window. GPU readback and JPEG encoding run outside the timed interval.
async function motionProbe(source, name = 'motion') {
	const file = path.join(directory, name + '.sha256');
	command(process.env.MAPGYVER_RECORDER_FFMPEG ?? 'ffmpeg', [
		'-hide_banner',
		'-v',
		'error',
		'-filter_complex',
		windowCaptureSource(source) + ',hwdownload,format=bgra,scale=160:90,format=gray',
		'-fps_mode',
		'passthrough',
		'-t',
		'5',
		'-threads:v',
		'1',
		'-f',
		'framehash',
		file
	]);
	const lines = (await readFile(file, 'utf8')).split(/\r?\n/);
	const [num, den] = lines
		.find((line) => line.startsWith('#tb 0:'))
		.split(':')[1]
		.split('/')
		.map(Number);
	const frames = lines
		.filter((line) => line.startsWith('0,'))
		.map((row) => row.split(',').map((col) => col.trim()));
	const seconds = ((Number(frames.at(-1)[2]) - Number(frames[0][2])) * num) / den;
	assert(seconds >= 4.8 && seconds <= 5.1);
	const hashes = frames.map((row) => row[5]);
	assert(hashes.every((hash) => /^[a-f0-9]{64}$/.test(hash)));
	const changed = hashes.filter((hash, i) => i && hash !== hashes[i - 1]).length;
	return {
		seconds,
		samples: frames.length,
		unique: new Set(hashes).size,
		changed,
		changesPerSecond: changed / seconds
	};
}
async function capture(name) {
	const file = path.join(directory, name + '.jpg');
	const source = windowCaptureSource(preview());
	try {
		command(process.env.MAPGYVER_RECORDER_FFMPEG ?? 'ffmpeg', [
			'-hide_banner',
			'-v',
			'error',
			'-filter_complex',
			source + ',hwdownload,format=bgra,format=yuvj444p',
			'-frames:v',
			'1',
			'-threads:v',
			'1',
			'-q:v',
			'2',
			'-update',
			'1',
			file
		]);
	} catch (error) {
		// Some FFmpeg versions fault after completing the image during graphics capture teardown.
		if (!(await readFile(file).catch(() => null))) throw error;
	}
	const bytes = await readFile(file);
	assert(
		bytes.length > 2000 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9,
		'complete preview JPEG'
	);
	return digest(bytes);
}
// Independent triangle package with no object texture. Its compute shader
// reads the animated tint from a uniform and passes it through the storage pool.
async function checkFold() {
	const { reference } = await operation('edit', {
		kind: 'CreateMediaByType',
		media_type: 'blueprint::extensions::studio.fold:source',
		label: 'Fold witness'
	});
	const { media } = reference;
	await operation('edit', {
		kind: 'ConfigureMediaResolution',
		media,
		size: { kind: 'Fixed', extent }
	});
	const { guard } = await operation('extensionInputs', {
		media,
		settings: [['paper', 'ink']],
		cueFields: [['instruction']]
	});
	await operation('applyExtensionPatch', {
		media,
		guard,
		settings: {},
		layers: [
			{
				label: 'Tint',
				fields: {},
				clips: [
					{
						label: 'Wash',
						startFrame: 0,
						endFrame: 480,
						fields: {
							creases: {
								collection: [
									{
										initial: { parameter: { Vec3: [0, 1, 0] } },
										final: { parameter: { Vec3: [1, 0, 0] } }
									}
								]
							}
						}
					}
				]
			}
		]
	});
	const { nodes } = await post('snapshot', { scope: 'wholeGraph' });
	const children = (parent) => parent.children.map((id) => nodes.find((n) => n.node_id === id));
	const seq = children(nodes.find((n) => n.uuid === media)).find(
		(n) => n.node_type === 'golden.timeline.sequence'
	);
	const control = (name, value) =>
		set(
			children(seq).find((n) => n.decl_id === name),
			value
		);
	controls('Fold witness', '-Button');
	await delay(500);
	const start = await capture('green');
	const source = preview();
	await control('play', { Trigger: [] });
	const motion = await motionProbe(source, 'fold');
	await control('pause', { Trigger: [] });
	await delay(400);
	const paused = await capture('mixed');
	assert.notEqual(start, paused);
	await control('position_ms', { Float: 0 });
	await delay(400);
	assert.equal(await capture('rewound'), start, 'A manual seek restores the original tint');
	assert(motion.changed > 80, 'A playing uniform should change the displayed tint');
	return { archiveSha256: digest(await readFile(fold)), start, paused, motion, rewound: true };
}

try {
	token = (await post('session', {})).token;
	await post('project-load', { path: example });
	await operation('edit', {
		kind: 'ConfigureMediaResolution',
		media,
		size: { kind: 'Fixed', extent }
	});
	const { input, focusRows } = await operation('mediaGenerationInputs', { media, focus: true });
	assert.deepEqual(input.frameSize, extent);
	assert.equal(input.fps, 60);
	assert.equal(input.duration, 18);
	assert.equal(input.background_speed, 100);
	receipt.scene = {
		fps: input.fps,
		duration: input.duration,
		speedKmh: input.background_speed,
		cues: input.cues.map((c) => c.at),
		objects: focusRows.filter((n) => !n.clip && n.enabled !== false).length
	};
	assert.deepEqual(receipt.scene.cues, [0, 10, 12]);
	assert.equal(receipt.scene.objects, 64);
	console.log(receipt.scene);
	const { nodes } = await post('snapshot', { scope: 'wholeGraph' });
	const owner = nodes.find((n) => n.uuid === media);
	const children = (parent) => parent.children.map((id) => nodes.find((n) => n.node_id === id));
	const seq = children(owner).find((n) => n.node_type === 'golden.timeline.sequence');
	const control = (name, value) =>
		set(
			children(seq).find((n) => n.decl_id === name),
			value
		);
	const seek = (seconds) => control('position_ms', { Float: seconds * 1000 });
	const observe = async () => {
		const { motion } = await operation('spatialScene', { media: owner.node_id });
		assert.equal(motion.playing, true);
		assert.equal(motion.fps, 60);
		return { atNs: motion.at, poseSha256: digest(JSON.stringify(motion.pose)) };
	};
	await control('looping', { Bool: true });
	await seek(0);
	await delay(2000);
	controls('Medias');
	controls(owner.meta.label, '-Button');
	controls('Media Preview');
	const { width, height } = preview();
	receipt.panel = { width, height };
	console.log('Playing', receipt.panel);
	await control('play', { Trigger: [] });
	const source = preview();
	receipt.motionProbe = await motionProbe(source);
	console.log('Motion observed outside measured interval', receipt.motionProbe);
	await delay(receipt.warmupSeconds * 1000);
	receipt.adapter = await latestNativeAdapter(trace);
	assert(receipt.adapter);
	receipt.before = await observe();
	const first = await latestSubmittedSchedule(trace);
	assert(first);
	receipt.window = {
		cadence: first.cadence,
		device: first.device,
		firstSlot: first.frame_index + 1,
		slots: receipt.seconds * 60
	};
	console.log('Measuring', receipt.window);
	await write('running', receipt);
	await delay(receipt.seconds * 1000 + 500);
	const last = await latestSubmittedSchedule(trace);
	assert.equal(last.cadence, first.cadence);
	assert(last.frame_index >= receipt.window.firstSlot + receipt.window.slots);
	receipt.after = await observe();
	assert.notEqual(receipt.before.poseSha256, receipt.after.poseSha256);
	await control('pause', { Trigger: [] });
	console.log('Inspecting camera views');
	await write('measured', receipt);
	for (const [name, time] of [
		['wall', 3],
		['door', 15]
	]) {
		await seek(time);
		await delay(500);
		receipt[name] = await capture(name);
	}
	assert.notEqual(receipt.wall, receipt.door);
	if (fold) receipt.fold = await checkFold();
} finally {
	try {
		await native.close();
	} finally {
		await writeFile(path.join(directory, 'app.log'), native.log());
	}
}
assert.equal(digest(await readFile(example)), receipt.projectSha256);
await write('receipt', receipt);
const result = analyzePreview(receipt, await loadTrace(trace, receipt));
await write('proof', { ...receipt, ...result });
console.log(result);
assert.deepEqual(result.failures, [], 'Preview qualification incomplete. See proof.json');
