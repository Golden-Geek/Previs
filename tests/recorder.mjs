// From the repository root with MAPGYVER_TEST_BINARY, FFmpeg and ffprobe available.
// Exercise the same public commands as the Recorder outliner and Inspector.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
	openInitialScreenDesktop,
	openInitialScreenHeadless
} from '../../../apps/mapgyver/tests/headless/initial-screen-host.mjs';
import { verify } from './recorder-analysis.mjs';

const [output, ...options] = process.argv.slice(2);
assert(
	output &&
		options.every((option) => ['--smoke', '--headless'].includes(option)) &&
		new Set(options).size === options.length,
	'Pass a fresh folder and optionally --smoke or --headless'
);
const smoke = options.includes('--smoke');
const openHost = options.includes('--headless')
	? openInitialScreenHeadless
	: openInitialScreenDesktop;
const root = path.resolve(output);
await mkdir(root);
const { MAPGYVER_TEST_BINARY, MAPGYVER_TEST_PREVIS_ARCHIVE } = process.env;
assert(MAPGYVER_TEST_BINARY && MAPGYVER_TEST_PREVIS_ARCHIVE,
	'Set MAPGYVER_TEST_BINARY and MAPGYVER_TEST_PREVIS_ARCHIVE');
const binary = path.resolve(MAPGYVER_TEST_BINARY);
const archive = path.resolve(MAPGYVER_TEST_PREVIS_ARCHIVE);
const example = path.resolve(import.meta.dirname, '../examples/Hinged panel.mapgyver');
const digest = async (file) =>
	createHash('sha256')
		.update(await readFile(file))
		.digest('hex');
const fold = process.env.MAPGYVER_TEST_FOLD;
const progressTimeout = Number(process.env.MAPGYVER_TEST_RECORDER_PROGRESS_TIMEOUT_MS ?? 60000);
const watchdogMs = Number(process.env.MAPGYVER_TEST_RECORDER_WATCHDOG_MS ?? 1200000);
assert(Number.isFinite(progressTimeout) && progressTimeout > 0);
assert(Number.isFinite(watchdogMs) && watchdogMs > 0);
const seconds = smoke ? 1 : 18;
const fps = 60;
// A 1:1 copy lets us demand exact decoded pixels in every atlas slot.
const extent = [1920, 720];
const report = {
	archive: path.basename(archive),
	example: path.basename(example),
	archiveSha256: await digest(archive),
	exampleSha256: await digest(example),
	binarySha256: await digest(binary),
	seconds,
	fps,
	extent
};
const save = (name, object) =>
	writeFile(path.join(root, name + '.json'), JSON.stringify(object, null, 2) + '\n');
const host = await openHost(root, {
	executable: binary,
	watchdogMs,
	launchArgs: [
		'--install-extension',
		archive,
		...(fold ? ['--install-extension', path.resolve(fold)] : [])
	],
	environment: {
		LOCALAPPDATA: path.join(root, 'local'),
		MAPGYVER_WEB_PROFILE_ROOT: path.join(root, 'web-profiles'),
		MAPGYVER_AUTOMATION_DISABLE_DISPLAY_OUTPUTS: '1'
	}
});
let token;
async function post(route, payload) {
	const response = await fetch(host.base + '/api/ui/' + route, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(token && { Authorization: 'Bearer ' + token })
		},
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(15000)
	});
	if (!response.ok) assert.fail(route + ' ' + response.status + ' ' + (await response.text()));
	return response.json();
}
async function intent(value) {
	const ack = await post('intent', value);
	assert(ack.success, JSON.stringify(ack));
	return ack.result?.value;
}
const operation = (domain, operation, payload) =>
	intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.' + domain, operation, payload });
const inspect = () => operation('recorder', 'inspect', null);
let nodes, recorder;
const refresh = async () => {
	nodes = (await post('snapshot', { scope: 'wholeGraph' })).nodes;
};
const find = (uuid) => nodes.find((n) => n.uuid === uuid);
const children = (parent) => parent.children.map((id) => nodes.find((n) => n.node_id === id));
const child = (parent, key) => children(parent).find((n) => n.decl_id === key);
const set = (parent, key, value) =>
	intent({ kind: 'setParam', node: child(parent, key).node_id, value, behaviour: 'Append' });
const take = (kind, extra) => operation('recorder', 'edit', { recorder, kind, ...extra });
async function waitFor(test, previous) {
	let last = -1,
		deadline = performance.now() + progressTimeout;
	for (;;) {
		const { status } = await inspect();
		assert.notEqual(status.phase, 'failed', JSON.stringify(status));
		assert(performance.now() < deadline, JSON.stringify(status));
		if (test(status) && (!previous || status.folder !== previous)) return status;
		if (status.frames !== last) {
			if (status.frames === 0 || Math.floor(last / 120) !== Math.floor(status.frames / 120))
				console.log(status.phase, status.frames);
			last = status.frames;
			deadline = performance.now() + progressTimeout;
		}
		await delay(25);
	}
}
async function manual(name, channels, settings, count) {
	assert.equal((await inspect()).tracks.length, 0);
	for (const { channel } of channels) await take('addTrack', { source: channel });
	await refresh();
	const node = find(recorder);
	for (const [key, value] of Object.entries({
		directory: { Str: path.join(root, name) },
		codec: { Enum: 'ProRes' },
		extent: { Vec2: settings.extent },
		fps: { Int: settings.fps },
		realtime: { Bool: false }
	}))
		await set(node, key, value);
	assert.equal((await inspect()).tracks.length, channels.length);
	assert((await post('project-save', { path: path.join(root, name + '.mapgyver') })).ok);
	console.log('Recording', name);
	const started = performance.now();
	await take('start');
	await waitFor((status) => status.phase === 'recording' && status.frames >= count);
	await take('stop');
	const result = await waitFor((status) => status.phase === 'saved');
	console.log('Saved', name, result.frames);
	return {
		folder: result.folder,
		frames: result.frames,
		elapsedMs: Math.round(performance.now() - started)
	};
}
async function reference(name, source, settings, previous) {
	console.log('Exporting', name);
	const started = performance.now();
	await take('export', {
		request: {
			source,
			range: { mode: 'manual', seconds: settings.seconds },
			fps: settings.fps,
			extent: settings.extent,
			directory: path.join(root, name),
			codec: 'ProRes'
		}
	});
	const result = await waitFor((status) => status.phase === 'saved', previous);
	assert.equal(result.frames, settings.seconds * settings.fps);
	return {
		folder: result.folder,
		frames: result.frames,
		elapsedMs: Math.round(performance.now() - started)
	};
}
const runs = [];
async function run(name, channels, settings) {
	const count = settings.seconds * settings.fps;
	const paired = await manual(name, channels, settings, count);
	const run = { name, channels, settings, paired, references: [] };
	runs.push(run);
	await save('runs', runs);
	for (const [i, { channel }] of channels.entries()) {
		run.references.push(
			await reference(
				name + '-reference-' + i,
				channel,
				settings,
				run.references.at(-1)?.folder ?? paired.folder
			)
		);
		await save('runs', runs);
	}
}
try {
	token = (await post('session', {})).token;
	await post('project-load', { path: example });
	await refresh();
	({ recorder } = await inspect());
	const media = JSON.parse(await readFile(example)).root.children.find(
		(n) => n.type === 'mapgyver.media.manager'
	).children[0].uuid;
	const channels = child(find(media), 'channels');
	const color = child(channels, 'view/color'),
		depth = child(channels, 'view/depth');
	assert(color.meta.enabled && depth.meta.enabled);
	// Give Depth visible tonal variation even after conversion to the recording format.
	const settings = child(child(find(media), 'parameters'), 'extension_settings');
	await set(child(settings, 'world'), 'meters_per_unit', { Float: 0.01 });
	const timeline = () =>
		children(find(media)).find((n) => n.node_type === 'golden.timeline.sequence');
	await set(timeline(), 'looping', { Bool: true });
	await set(timeline(), 'position_ms', { Float: 15000 });
	const state = async () => {
		await refresh();
		assert(find(depth.uuid).meta.enabled);
		assert.equal(child(timeline(), 'playing').data.param.value.Bool, false);
		return child(timeline(), 'position_ms').data.param.value.Float;
	};
	report.pausedMs = await state();
	assert.equal(report.pausedMs, 15000);
	await run(
		'hinged-panel',
		[color, depth].map((n) => ({ media, channel: n.uuid })),
		{ seconds, fps, extent, completeLoop: !smoke }
	);
	assert.equal(await state(), report.pausedMs);
	report.playheadUnchanged = true;
	assert.equal(await digest(example), report.exampleSha256);
	if (fold) {
		await post('project-new', {});
		({ recorder } = await inspect());
		const {
			reference: { media: sheet }
		} = await operation('media', 'edit', {
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.fold:source',
			label: 'Fold witness'
		});
		await operation('media', 'edit', {
			kind: 'ConfigureMediaResolution',
			media: sheet,
			size: { kind: 'Fixed', extent: [640, 360] }
		});
		const { guard } = await operation('media', 'extensionInputs', {
			media: sheet,
			settings: [['paper', 'ink']],
			cueFields: [['instruction']]
		});
		await operation('media', 'applyExtensionPatch', {
			media: sheet,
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
							endFrame: 240,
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
		await refresh();
		const views = child(find(sheet), 'channels');
		await run(
			'fold',
			['view/front', 'view/reverse'].map((key) => ({
				media: sheet,
				channel: child(views, key).uuid
			})),
			{ seconds: 2, fps: 50, extent: [640, 360] }
		);
		report.foldSha256 = await digest(fold);
	}
} finally {
	try {
		await host.close();
	} finally {
		await writeFile(path.join(root, 'app.log'), host.log());
	}
}
report.results = [];
for (const run of runs) report.results.push(await verify(run, root));
await save('proof', report);
console.log(
	'Verified',
	report.results.map((result) => result.frames)
);
