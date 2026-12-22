// Use the same input slots and camera perturbation as stage.wgsl.
// The host already sampled the animation clock, cuts and manual keys.
type V = number[];
const xyz = (v: V) => v.slice(0, 3);
function unit(v: V, fallback: V) {
	const n = Math.hypot(...v);
	return n > 1e-5 ? v.map((c) => c / n) : fallback;
}
export function frameGuides({ uniforms: u, rows }: { uniforms: V[]; rows: V[][] }) {
	const eye = xyz(u[0]);
	let forward = unit(
		eye.map((v, i) => u[1][i] - v),
		[0, 0, 1]
	);
	let roll = u[3][0];
	if (u[18][0] > 0) {
		const [x, start, duration] = u[20];
		const progress = 0.5 - Math.sin(Math.asin(Math.max(-1, Math.min(1, 1 - 2 * x))) / 3);
		const t = (start + progress * duration) * u[19][0] * 2 * Math.PI;
		const [a, b, c] = forward;
		const side = unit([c, 0, -a], [1, 0, 0]);
		const up = [b * side[2], c * side[0] - a * side[2], -b * side[0]];
		const yaw = 0.22 * Math.sin(0.73 * t) + 0.08 * Math.sin(2.07 * t);
		const pitch = 0.38 * Math.sin(t) + 0.12 * Math.sin(2.53 * t);
		forward = unit(
			forward.map((v, i) => v + ((u[18][0] * Math.PI) / 180) * (side[i] * yaw + up[i] * pitch)),
			forward
		);
		roll += u[18][0] * (0.66 * Math.sin(0.53 * t) + 0.14 * Math.sin(1.79 * t));
	}
	return {
		eye,
		target: eye.map((v, i) => v + forward[i]),
		roll,
		fov: u[2][0],
		items: rows.map((row) => {
			const shape = row[0][0];
			// Periodic scenery wraps in the shader. Directional lights have no
			// visible origin. Neither can be moved by an unambiguous screen drag.
			const form: 'anchor' | 'skip' | 'box' | 'sphere' =
				Math.abs(row[25][2]) >= 0.01 || shape === 14
					? 'skip'
					: shape === 0
						? 'box'
						: shape === 1
							? 'sphere'
							: 'anchor';
			return { form, center: xyz(row[1]), rotation: xyz(row[2]), size: xyz(row[3]) };
		})
	};
}
