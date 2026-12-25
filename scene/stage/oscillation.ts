interface Sample {
	readonly frame: number;
	readonly value: number;
}

// Bake one shared periodic shape for every lane. Include the phased starts and
// ends so the native easing matches between lanes even at a partial cycle.
export function oscillations(
	period: number,
	frameCount: number,
	phases: readonly number[]
): readonly (readonly Sample[])[] {
	const quarters = [
		{ frame: 0, value: 0 },
		{ frame: Math.round(period / 4), value: 1 },
		{ frame: Math.round(period / 2), value: 0 },
		{ frame: Math.round((3 * period) / 4), value: -1 },
		{ frame: period, value: 0 }
	];
	const knots = [
		...new Set([
			...quarters.slice(0, -1).map(({ frame }) => frame),
			...phases,
			...phases.map((phase) => (frameCount + phase) % period)
		])
	];
	function value(position: number) {
		const next = quarters.findIndex((knot) => knot.frame > position);
		const a = quarters[next - 1]!;
		const b = quarters[next]!;
		const t = (position - a.frame) / (b.frame - a.frame);
		const eased = t * t * (3 - 2 * t);
		return a.value + eased * (b.value - a.value);
	}
	return phases.map((phase) => {
		const frames = [0, frameCount];
		for (let cycle = 0; cycle <= Math.ceil((frameCount + phase) / period); cycle++) {
			for (const knot of knots) {
				const frame = cycle * period + knot - phase;
				if (frame > 0 && frame < frameCount) frames.push(frame);
			}
		}
		return frames
			.sort((a, b) => a - b)
			.map((frame) => ({
				frame,
				value: value((frame + phase) % period)
			}));
	});
}
