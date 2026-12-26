import assert from 'node:assert/strict';
import test from 'node:test';
import {
	inspectScene,
	refineScene,
	resolveChecks,
	sampleInspection
} from '../scene/stage/scene-review.ts';

const row = (handle, collection) => ({
	handle,
	label: handle,
	enabled: true,
	branch: 'row',
	parent: { handle: 'settings', fields: [collection] }
});
const field = (handle, fields, value) => ({
	at: { handle, fields },
	label: fields.at(-1),
	value,
	readOnly: false
});
const reference = (handle) =>
	handle ? { kind: 'reference', target: { handle, fields: [] } } : { kind: 'reference' };
const scalar = (kind, value) => ({ kind, value });
const scene = {
	snapshot: {
		items: [
			{ handle: 'settings', label: 'Settings', enabled: true, branch: 'root', root: 'settings' },
			row('carrier', 'entities'),
			row('panel', 'entities'),
			row('skin', 'surfaces')
		],
		fields: [
			field('settings', ['seed'], scalar('int', 1)),
			field('settings', ['world', 'meters_per_unit'], scalar('float', 1)),
			field('carrier', ['parent'], reference()),
			field('panel', ['parent'], reference('carrier')),
			field('skin', ['entity'], reference('panel')),
			field('skin', ['visible'], scalar('bool', true))
		]
	},
	timeline: { fps: 24, durationNs: '1000000000', atNs: '0' },
	extent: { width: 600, height: 600 },
	reviewView: 'color'
};
const contextFor = (checks) => ({
	checks: resolveChecks(checks, (key) => (key === 'carrier' || key === 'panel' ? [key] : []), 1),
	counts: [
		{ of: 'subjects', count: 1 },
		{ of: 'parts', count: 1 }
	],
	subjectGroups: [['carrier']],
	instances: [],
	surfaces: ['skin'],
	limited: false
});
const box = (x) => ({ min: [x - 4.25, -0.5, -0.1], max: [x + 4.25, 0.5, 0.1] });
const pose = (time, x, angle = 0) => {
	const root = {
		handle: 'carrier',
		active: true,
		origin: [x, 0, 0],
		pin: [x, 0, 0],
		rotation: [0, 0, 0, 1],
		scale: 1,
		localAngles: [0, 0, 0],
		bounds: box(x)
	};
	return {
		atNs: String(time),
		camera: { eye: [0, 0, -10], target: [0, 0, 0], fov: 60, roll: 0 },
		selection: [root, { ...root, handle: 'panel', localAngles: [0, angle, 0] }]
	};
};

test('review samples interval boundaries, cues and motion candidates then refines a close framing margin', () => {
	const check = { kind: 'framing', subjects: ['carrier'], startS: 0, endS: 1, margin: 0.1 };
	const { limited, ...base } = contextFor([check]);
	const { sampling, context } = sampleInspection(base, [0.2], [0.7]);
	assert.deepEqual(sampling.timesNs, [
		'0',
		'200000000',
		'250000000',
		'500000000',
		'700000000',
		'750000000',
		'1000000000'
	]);
	assert.equal(context.limited, limited);
	const observations = { ...scene, poseSamples: sampling.timesNs.map((time) => pose(time, 0)) };
	assert.deepEqual(
		inspectScene({ context, observations }).diagnostics.map(({ code }) => code),
		['sampling-coverage']
	);
	const { timesNs } = refineScene({ context, observations });
	assert(timesNs.includes('100000000'));
	assert(timesNs.every((time) => !sampling.timesNs.includes(time)));
	observations.poseSamples.splice(1, 0, pose(100000000, 2));
	const blocked = inspectScene({ context, observations }).diagnostics[0];
	assert.equal(blocked.code, 'bounds-screen-clip');
	assert.equal(blocked.constraint, true);
	assert.equal(blocked.time.startNs, '100000000');
});

test('review uses the staged track, hierarchy and sampled pose for motion and editability requirements', () => {
	const interval = { startS: 0, endS: 1 };
	const checks = [
		{ kind: 'pin', subject: 'carrier', position: [0, 0, 0], toleranceMetres: 0, ...interval },
		{ kind: 'hold', subject: 'carrier', toleranceMetres: 0, toleranceDegrees: 0, ...interval },
		{
			kind: 'attachment',
			subject: 'panel',
			relativeTo: 'carrier',
			offset: [0, 1, 0],
			toleranceMetres: 0.01,
			...interval
		},
		{
			kind: 'movement',
			subject: 'carrier',
			space: 'world',
			direction: [1, 0, 0],
			minimum: 1,
			...interval
		},
		{ kind: 'hinge', subject: 'panel', axis: 'y', minDegrees: 0, maxDegrees: 45, ...interval },
		{ kind: 'timing', subject: 'panel', property: 'rotation', intervals: [interval] },
		{ kind: 'control', subject: 'panel', property: 'rotation', label: 'Panel rotation' }
	];
	const observations = { ...scene, poseSamples: [pose(0, 0), pose(1000000000, -1, 90)] };
	const { diagnostics } = inspectScene({ context: contextFor(checks), observations });
	assert.deepEqual(
		diagnostics.map(({ code }) => code),
		[
			'pinned-position',
			'pose-hold',
			'attachment-offset',
			'movement-direction',
			'hinge-limit',
			'motion-timing',
			'exposed-control',
			'sampling-coverage'
		]
	);
	assert(
		diagnostics.slice(0, -1).every(({ severity, constraint }) => severity === 'error' && constraint)
	);
});
