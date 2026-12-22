import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzePreview } from './cadence-analysis.mjs';

const extent = { width: 1920, height: 1080 };
function fixture(slots = 3) {
	const receipt = {
		motionProbe: { changesPerSecond: 60 },
		scene: { objects: 64, duration: 18, fps: 60 },
		extent,
		window: { firstSlot: 10, slots }
	};
	const frames = new Map(),
		schedule = new Map();
	for (let i = 0; i < slots; i++) {
		const token = { device: { runtime: 1, generation: 1 }, serial: i };
		const end = 16 * i + 10;
		schedule.set(10 + i, {
			token,
			disposition: 'Submitted',
			clock: { Qpc: { slot_end_qpc: end + 1 } }
		});
		frames.set('1/1/' + i, {
			SourceUse: [
				{ descriptor: { format: 'Rgba32Float', extent: { height: 64 } }, sequence: i + 1 }
			],
			FrameCpu: { generation: { identity: { revision: i } }, wall: { begin: 1, end: 3 } },
			Gpu: {
				status: 'Valid',
				begin: '9007199254740992',
				end: '9007199254740995',
				frequency: 1000,
				passes: { status: 'Valid', requested: 1, recorded: 1 }
			},
			GpuPass: [
				{
					ordinal: 0,
					begin: 0,
					end: 1,
					work: { Render: { ...extent, stage: { Raster: 'Geometry' } } }
				}
			],
			Output: [{ output: 1, window_present: true, outcome: 'Accepted', consumer_api: { end } }]
		});
	}
	return {
		receipt,
		frames,
		schedule,
		run: () => analyzePreview(receipt, { frames, schedule, frequency: 1000 })
	};
}
test('count exact GPU ticks, source dimensions and accepted preview intervals separately', () => {
	const { run } = fixture();
	const proof = run();
	assert.deepEqual(proof.failures, []);
	assert.equal(proof.timings.intervalMs.count, 2);
	assert.equal(proof.timings.intervalMs.p95, 16);
	assert.equal(proof.timings.gpuMs.p99, 3);
	assert.equal(proof.timings.sourceMs.p95, 1);
});
test('include skipped, busy, late and rejected preview slots in the original window', () => {
	const { run, schedule, frames } = fixture(6);
	schedule.delete(10);
	schedule.get(11).disposition = 'Busy';
	frames.get('1/1/2').Output[0].consumer_api.end++;
	frames.get('1/1/4').Output[0].outcome = 'Rejected';
	const proof = run();
	assert.equal(proof.missed, 4);
	assert.equal(proof.maxConsecutiveMisses, 3);
	assert.equal(proof.accepted, 3);
	assert.equal(proof.late, 1);
	assert.equal(proof.drawnAndPresented, 3);
	assert(proof.failures.length);
});
test('repeating a rendered pose still fails when every submission is on time', () => {
	const { run, frames } = fixture();
	for (const { FrameCpu, SourceUse } of frames.values()) {
		FrameCpu.generation.identity.revision = 42;
		SourceUse[0].sequence = 1;
	}
	const proof = run();
	assert.equal(proof.missed, 0);
	assert.equal(proof.drawnAndPresented, 3);
	assert.equal(proof.distinctPresentedRevisions, 1);
	assert.equal(proof.longestRepeatedPlanSlots, 3);
	assert.match(proof.failures[0], /Timeline source frames/);
	assert.equal(proof.motion.longestHold, 3);
});

test('one installed plan can advance through loop boundaries and skipped poses are detected', () => {
	const { run, frames } = fixture();
	for (const [i, { FrameCpu, SourceUse }] of [...frames.values()].entries()) {
		FrameCpu.generation.identity.revision = 7;
		SourceUse[0].sequence = [1080, 1, 2][i];
	}
	assert.deepEqual(run().failures, []);
	frames.get('1/1/1').SourceUse[0].sequence = 8;
	assert.equal(run().motion.misses, 2);
});
test('advancing frame identifiers do not mask a frozen preview', () => {
	const { receipt, run } = fixture();
	receipt.motionProbe.changesPerSecond = 0;
	assert.match(run().failures[0], /pixel changes/);
});
test('small draws, missing queries and cached presentations cannot prove 1080p rendering', () => {
	const { run, frames } = fixture();
	frames.get('1/1/0').GpuPass[0].work.Render.width = 640;
	frames.get('1/1/1').GpuPass = [];
	frames.get('1/1/2').GpuPass[0].work = { Deliver: [1, 7] };
	const proof = run();
	assert.equal(proof.accepted, 3);
	assert.equal(proof.completePassQueries, 2);
	assert.equal(proof.fullSizeDraws, 0);
	assert(proof.failures.length);
});
