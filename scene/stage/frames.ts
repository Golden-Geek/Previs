import type { Handle } from '../identity.ts';
import type { Vec3 } from '../types.ts';
import type { CaptureReader } from './capture.ts';

const degrees = 180 / Math.PI;

export function forwardAngles([x, y, z]: Vec3): Vec3 {
	return [-Math.atan2(y, Math.hypot(x, z)) * degrees, Math.atan2(x, z) * degrees, 0];
}

export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function frame(reader: CaptureReader, handle: Handle) {
	const origin = reader.value(handle, 'vec3', 'position');
	const pivot = reader.value(handle, 'vec3', 'pivot');
	const scale = reader.value(handle, 'float', 'scale');
	if (scale <= 0 || !Number.isFinite(scale)) throw Error('Attachment scales must be positive.');
	const angles = reader.value(handle, 'vec3', 'rotation');
	return frameTransform(origin, pivot, angles, scale);
}

export function frameTransform(origin: Vec3, pivot: Vec3, angles: Vec3, scale: number) {
	const [x, y, z] = angles.map((angle) => angle / degrees) as [number, number, number];
	const sx = Math.sin(x),
		cx = Math.cos(x);
	const sy = Math.sin(y),
		cy = Math.cos(y);
	const sz = Math.sin(z),
		cz = Math.cos(z);
	// Match the scene's XYZ rotation applied as Rz Ry Rx.
	const axes = [
		[cz * cy, sz * cy, -sy],
		[cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx],
		[cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx]
	] as const;
	return {
		toParent(point: Vec3): Vec3 {
			const [u, v, w] = subtract(point, pivot);
			const [a, b, c] = axes;
			return [
				origin[0] + scale * (a[0] * u + b[0] * v + c[0] * w),
				origin[1] + scale * (a[1] * u + b[1] * v + c[1] * w),
				origin[2] + scale * (a[2] * u + b[2] * v + c[2] * w)
			];
		},
		fromParent(point: Vec3): Vec3 {
			const [u, v, w] = subtract(point, origin);
			const dot = ([x, y, z]: Vec3) => (x * u + y * v + z * w) / scale;
			return [pivot[0] + dot(axes[0]), pivot[1] + dot(axes[1]), pivot[2] + dot(axes[2])];
		}
	};
}

function ancestry(reader: CaptureReader, row: Handle) {
	const seen = new Set([row]);
	const parents: Handle[] = [];
	for (
		let parent = reader.reference(row, 'parent');
		parent;
		parent = reader.reference(parent, 'parent')
	) {
		if (seen.has(parent)) throw Error('The attachment chain has a cycle.');
		seen.add(parent);
		parents.push(parent);
	}
	return parents;
}

// Use the nearest shared attachment frame so its live motion cancels from the
// authored conversion. The resulting tracks stay in the mover's parent frame.
export function waypoints(reader: CaptureReader, mover: Handle, guides: readonly Handle[]): Vec3[] {
	const moverParents = ancestry(reader, mover);
	const frames = new Map<Handle, ReturnType<typeof frame>>();
	const read = (handle: Handle) => {
		let value = frames.get(handle);
		if (!value) {
			value = frame(reader, handle);
			frames.set(handle, value);
		}
		return value;
	};
	return guides.map((guide) => {
		const parents = ancestry(reader, guide);
		if (parents.includes(mover)) throw Error('Use guides outside the moving subtree.');
		let guideDepth = parents.length;
		let moverDepth = moverParents.length;
		while (
			guideDepth > 0 &&
			moverDepth > 0 &&
			parents[guideDepth - 1] === moverParents[moverDepth - 1]
		) {
			guideDepth--;
			moverDepth--;
		}
		let point = reader.value(guide, 'vec3', 'position');
		for (let i = 0; i < guideDepth; i++) point = read(parents[i]!).toParent(point);
		for (let i = moverDepth - 1; i >= 0; i--) point = read(moverParents[i]!).fromParent(point);
		if (!point.every(Number.isFinite)) throw Error('The guide position is out of range.');
		return point;
	});
}
