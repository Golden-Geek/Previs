import assert from 'node:assert/strict';
import {
	distribution,
	tokenKey
} from '../../../apps/mapgyver/tests/browser/extension-media-sustained-analysis.mjs';

// Walk the *expected* clock slots. A stall may leave no schedule event at all.
export function analyzePreview(
	{ window: { firstSlot, slots }, extent },
	{
		frames,
		schedule,
		frequency,
		events,
		snapshots,
		peakOwnedTexels,
		peakPrivateBytes,
		minLocalBudget
	}
) {
	const revisions = new Set(),
		seen = new Set(),
		pending = {},
		cpuMs = [],
		gpuMs = [],
		intervalMs = [],
		sourceMs = [];
	const counts = {
		submitted: 0,
		accepted: 0,
		late: 0,
		completePassQueries: 0,
		fullSizeDraws: 0,
		drawnAndPresented: 0
	};
	let consecutive = 0,
		maxConsecutiveMisses = 0,
		previousEnd,
		lastRevision,
		run = 0,
		longestRun = 0;
	const misses = [];
	for (let index = 0; index < slots; index++) {
		const slot = firstSlot + index;
		const entry = schedule.get(slot);
		let miss;
		if (entry?.disposition !== 'Submitted') {
			miss = entry?.disposition ?? 'Skipped';
			pending[miss] = (pending[miss] ?? 0) + 1;
		} else {
			const key = tokenKey(entry.token);
			assert(!seen.has(key), 'each slot requires a distinct renderer submission');
			seen.add(key);
			counts.submitted++;
			const { FrameCpu: cpu, Gpu: gpu, GpuPass: passes, Output: outputs } = frames.get(key);
			if (cpu.wall) cpuMs.push(((cpu.wall.end - cpu.wall.begin) * 1000) / frequency);
			let drawn = false;
			if (gpu?.status === 'Valid') {
				const ms = (span) => (Number(BigInt(span.end) - BigInt(span.begin)) * 1000) / gpu.frequency;
				gpuMs.push(ms(gpu));
				if (
					gpu.passes?.status === 'Valid' &&
					gpu.passes.requested === gpu.passes.recorded &&
					passes.length === gpu.passes.recorded &&
					passes.every((p, i) => p.ordinal === i)
				) {
					counts.completePassQueries++;
					const source = passes.filter((p) => {
						const render = p.work.Render;
						return (
							render?.stage?.Raster === 'Geometry' &&
							render.width === extent.width &&
							render.height === extent.height
						);
					});
					drawn = source.length > 0;
					if (drawn) {
						counts.fullSizeDraws++;
						sourceMs.push(source.reduce((total, p) => total + ms(p), 0));
					}
				}
			}
			const preview = outputs.find(
				(o) => o.output === 1 && o.window_present && o.outcome === 'Accepted'
			);
			if (preview) {
				counts.accepted++;
				// For this fixture the CPU bakes animation into the plan's geometry data.
				// Re-presenting the same plan revision cannot advance that motion.
				const revision = JSON.stringify(cpu.generation.identity);
				revisions.add(revision);
				run = revision === lastRevision ? run + 1 : 1;
				lastRevision = revision;
				longestRun = Math.max(longestRun, run);
				if (drawn) counts.drawnAndPresented++;
				const end = preview.consumer_api.end;
				if (previousEnd !== undefined) intervalMs.push(((end - previousEnd) * 1000) / frequency);
				previousEnd = end;
				if (end >= entry.clock.Qpc.slot_end_qpc) {
					miss = 'Late';
					counts.late++;
				}
			} else miss = 'NoPresent';
		}
		if (miss) {
			misses.push({ index, reason: miss });
			maxConsecutiveMisses = Math.max(maxConsecutiveMisses, ++consecutive);
		} else consecutive = 0;
	}
	const timings = {
		cpuWallMs: distribution(cpuMs),
		gpuMs: distribution(gpuMs),
		sourceMs: distribution(sourceMs),
		intervalMs: distribution(intervalMs)
	};
	const failures = [];
	if (revisions.size / slots < 0.999)
		failures.push('Below 99.9% distinct plan revisions for CPU-sampled motion');
	if (misses.length / slots > 0.001)
		failures.push('Over 0.1% of preview slots missed the presentation deadline');
	if (counts.completePassQueries !== counts.submitted || cpuMs.length !== counts.submitted)
		failures.push('Incomplete renderer timings');
	if (counts.drawnAndPresented / slots < 0.999)
		failures.push('Below 99.9% full-size draw and preview coverage');
	if (!timings.gpuMs || timings.gpuMs.p95 > 12 || timings.gpuMs.p99 > 16.667)
		failures.push('GPU timing budget exceeded');
	if (!timings.cpuWallMs || timings.cpuWallMs.p95 > 4 || timings.cpuWallMs.p99 > 8)
		failures.push('CPU submission budget exceeded');
	return {
		events,
		snapshots,
		peakOwnedTexels,
		peakPrivateBytes,
		minLocalBudget,
		...counts,
		distinctPresentedRevisions: revisions.size,
		longestRepeatedPlanSlots: longestRun,
		pending,
		missed: misses.length,
		maxConsecutiveMisses,
		firstMisses: misses.slice(0, 20),
		timings,
		failures
	};
}
