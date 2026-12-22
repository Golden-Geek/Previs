// Measure the user's wait from a dialog action to the next usable result.
// Include validation and rendering. Keep setup and manual inspection out.
import assert from 'node:assert/strict';
export function timer(proof) {
	const timings = (proof.timings = []);
	let begin;
	return {
		async click(button) {
			begin = performance.now();
			await button.click();
		},
		stop(stage, text) {
			const elapsedMs = Math.round(performance.now() - begin);
			const usage = /(\d+) input tokens\s*·\s*(\d+) output tokens/.exec(text);
			const prior = timings.at(-1);
			const cumulative = usage && [Number(usage[1]), Number(usage[2])];
			timings.push({
				stage,
				elapsedMs,
				...(usage && {
					cumulative,
					input: cumulative[0] - (prior?.cumulative?.[0] ?? 0),
					output: cumulative[1] - (prior?.cumulative?.[1] ?? 0)
				})
			});
		}
	};
}

// Count actual Golden controls, then edit and undo a generated motion curve.
// Store authored endpoints to compare the timed brief with the result.
export async function inspectMotion(
	{ child, children, items, node, set, refresh, undo, seq },
	ref
) {
	const layers = items(seq(ref), 'clips');
	const blocks = layers.flatMap((l) => items(l, 'clip'));
	const tracks = blocks.flatMap((c) =>
		children(child(child(c, 'extension_settings'), 'tracks')).map((t) => ({ t, c }))
	);
	const value = (n, key) => child(n, key).data.param.value;
	const report = {
		layers: layers.length,
		blocks: blocks.length,
		tracks: tracks.length,
		curveEdits: 0,
		paths: []
	};
	let position;
	for (const { t, c } of tracks) {
		const target = value(t, 'target').Str,
			property = value(t, 'property').Enum;
		if (!['Position', 'Passing', 'Eye', 'Target', 'Sun', 'Emission'].includes(property)) continue;
		if (property === 'Position' || property === 'Passing') position ??= t;
		const timing = child(c, 'timing');
		report.paths.push({
			target,
			property,
			startMs: value(timing, 'start_ms').Float,
			lengthMs: value(timing, 'length_ms').Float,
			from: value(t, 'from').Vec3,
			to: value(t, 'to').Vec3
		});
	}
	if (position) {
		const end = children(child(position, 'weight')).find(
			(k) => child(k, 'position')?.data.param.value.Float === 1
		);
		const original = value(end, 'value').Float;
		assert.equal(original, 1);
		await set(child(end, 'value'), { Float: 0.375 });
		await refresh();
		assert.equal(value(node(end.uuid), 'value').Float, 0.375);
		await undo();
		await refresh();
		assert.equal(value(node(end.uuid), 'value').Float, original);
		report.curveEdits = 1;
		report.editedTarget = value(position, 'target').Str;
	}
	return report;
}
