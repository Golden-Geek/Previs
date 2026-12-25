import type { Vec3 } from '../types.ts';
import { subtract } from './frames.ts';

export const trajectoryTools = [
	{ id: 'follow-path', label: 'Follow path', trajectory: 'path', orient: false },
	{ id: 'follow-and-face-path', label: 'Follow and face path', trajectory: 'path', orient: true },
	{ id: 'orbit-x', label: 'Orbit X', trajectory: 'orbit', axis: 0 },
	{ id: 'orbit-y', label: 'Orbit Y', trajectory: 'orbit', axis: 1 },
	{ id: 'orbit-z', label: 'Orbit Z', trajectory: 'orbit', axis: 2 }
] as const;

export type TrajectoryTool = (typeof trajectoryTools)[number];
export const orbitSpans = 16;
const coincidence = 1e-6;

export function pathPoints(start: Vec3, guides: readonly Vec3[]): readonly Vec3[] {
	// A waypoint at the mover's starting pivot marks the start explicitly.
	const first = guides[0];
	const skip = first && Math.hypot(...subtract(first, start)) <= coincidence ? 1 : 0;
	return [start, ...guides.slice(skip)];
}

// With 16 chords the deviation from a circle is at most
// 1 - cos(pi / 16), below 2% of its radius. Keep the start and end identical.
export function orbitPoints(start: Vec3, center: Vec3, axis: 0 | 1 | 2): readonly Vec3[] {
	const offset = subtract(start, center);
	const u = ((axis + 1) % 3) as 0 | 1 | 2;
	const v = ((axis + 2) % 3) as 0 | 1 | 2;
	if (Math.hypot(offset[u], offset[v]) <= coincidence)
		throw Error('Move the orbiting transform away from the selected axis.');
	const points = [start];
	for (let i = 1; i < orbitSpans; i++) {
		const angle = (i * 2 * Math.PI) / orbitSpans;
		const c = Math.cos(angle);
		const s = Math.sin(angle);
		const point: [number, number, number] = [...start];
		point[u] = center[u] + c * offset[u] - s * offset[v];
		point[v] = center[v] + s * offset[u] + c * offset[v];
		points.push(point);
	}
	points.push(start);
	return points;
}

export function timeSpans(points: readonly Vec3[], first: number, last: number) {
	const count = points.length - 1;
	const length = last - first;
	if (count < 1 || length < count)
		throw Error('Leave at least one frame for each segment of the motion.');
	const distances = points.slice(1).map((point, index) => {
		const distance = Math.hypot(...subtract(point, points[index]!));
		if (!Number.isFinite(distance) || distance <= 0)
			throw Error('Consecutive motion pivots must be distinct.');
		return distance;
	});
	const total = distances.reduce((sum, distance) => sum + distance, 0);
	if (!Number.isFinite(total)) throw Error('The path length is out of range.');
	let walked = 0;
	let head = first;
	return distances.map((distance, index) => {
		walked += distance;
		const ideal = index === count - 1 ? last : first + Math.round((walked / total) * length);
		const startFrame = head;
		const endFrame = Math.max(startFrame + 1, Math.min(ideal, last - (count - index - 1)));
		head = endFrame;
		return { startFrame, endFrame, from: points[index]!, to: points[index + 1]! };
	});
}
