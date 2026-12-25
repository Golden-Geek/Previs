import type { Vec3 } from '../types.ts';
import { subtract } from './frames.ts';

export const clipMeters = { near: 0.01, far: 1000 } as const;
export const framingDefaults = { margin: 0.1, focus: 5, offset: [0, 0] } as const;

export interface Bounds {
	readonly min: Vec3;
	readonly max: Vec3;
}

export interface FrameCamera {
	readonly eye: Vec3;
	readonly target: Vec3;
	readonly fov: number | null;
	readonly roll: number;
	readonly focus?: number;
}

export interface FrameSettings {
	readonly aspect: number;
	readonly margin: number;
	readonly metersPerUnit: number;
	readonly offset: readonly [number, number];
}

export class FramingError extends Error {
	readonly remedy: string;

	constructor(message: string, remedy: string) {
		super(message);
		this.remedy = remedy;
	}
}

const dot = ([x, y, z]: Vec3, [u, v, w]: Vec3) => x * u + y * v + z * w;
const scaled = ([x, y, z]: Vec3, k: number): Vec3 => [x * k, y * k, z * k];
const plus = ([x, y, z]: Vec3, [u, v, w]: Vec3): Vec3 => [x + u, y + v, z + w];
const cross = ([x, y, z]: Vec3, [u, v, w]: Vec3): Vec3 => [
	y * w - z * v,
	z * u - x * w,
	x * v - y * u
];
const center = ({ min, max }: Bounds): Vec3 => plus(scaled(min, 0.5), scaled(max, 0.5));

export function combineBounds(boxes: readonly Bounds[]): Bounds | undefined {
	if (!boxes.length) return;
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	for (const box of boxes) {
		for (const axis of [0, 1, 2] as const) {
			const low = box.min[axis];
			const high = box.max[axis];
			if (!Number.isFinite(low) || !Number.isFinite(high) || low > high)
				throw new FramingError('The selected bounds are invalid.', 'Choose a visible assembly.');
			min[axis] = Math.min(min[axis], low);
			max[axis] = Math.max(max[axis], high);
		}
	}
	return { min, max };
}

function corners({ min, max }: Bounds): Vec3[] {
	return [min[0], max[0]].flatMap((x) =>
		[min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z): Vec3 => [x, y, z]))
	);
}

function lens(camera: FrameCamera, settings: FrameSettings) {
	const { fov } = camera;
	if (fov == null || !Number.isFinite(fov) || fov < 1 || fov > 175)
		throw new FramingError(
			'The vertical field of view is outside the framing range.',
			'Set a vertical field of view from 1° to 175°.'
		);
	if (
		!(Number.isFinite(settings.aspect) && settings.aspect > 0) ||
		!(settings.metersPerUnit >= 0.001 && settings.metersPerUnit <= 1000) ||
		!(settings.margin >= 0 && settings.margin <= 0.45)
	)
		throw new FramingError(
			'The output size or world scale is invalid.',
			'Set a valid output resolution and scene scale.'
		);
	const direction = subtract(camera.target, camera.eye);
	const distance = Math.hypot(...direction);
	if (!Number.isFinite(distance) || distance <= 0.00001)
		throw new FramingError(
			'Eye and Aim do not define a viewing direction.',
			'Move Eye and Aim apart.'
		);
	const forward = scaled(direction, 1 / distance);
	// Match the triangle camera's stable up axis near the poles.
	const horizontal = cross(Math.abs(forward[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0], forward);
	const right = scaled(horizontal, 1 / Math.hypot(...horizontal));
	const up = cross(forward, right);
	const vertical = Math.tan((fov * Math.PI) / 360);
	return {
		right,
		up,
		forward,
		vertical,
		horizontal: vertical * settings.aspect,
		safe: 1 - 2 * settings.margin,
		near: clipMeters.near / settings.metersPerUnit,
		far: clipMeters.far / settings.metersPerUnit
	};
}

export type Fit = { readonly eye: Vec3; readonly target: Vec3; readonly focus: number };

export function projectInside(
	camera: FrameCamera,
	settings: FrameSettings,
	bounds?: Bounds
): Fit | undefined {
	const projection = lens(camera, settings);
	const focusPoint = bounds ? center(bounds) : camera.target;
	const focus = dot(subtract(focusPoint, camera.eye), projection.forward) * settings.metersPerUnit;
	if (!(focus >= clipMeters.near && focus <= clipMeters.far)) return;
	for (const corner of bounds ? corners(bounds) : []) {
		const delta = subtract(corner, camera.eye);
		const depth = dot(delta, projection.forward);
		if (
			depth <= projection.near ||
			depth >= projection.far ||
			Math.abs(dot(delta, projection.right)) > depth * projection.horizontal * projection.safe ||
			Math.abs(dot(delta, projection.up)) > depth * projection.vertical * projection.safe
		)
			return;
	}
	return { eye: camera.eye, target: camera.target, focus };
}

export function fitCamera(
	camera: FrameCamera,
	settings: FrameSettings,
	bounds: Bounds,
	minimumDistance = 0
): Fit | undefined {
	const safe = 1 - 2 * settings.margin;
	if (
		!settings.offset.every((component) => Number.isFinite(component) && Math.abs(component) < safe)
	)
		throw new FramingError(
			'Screen offset places the centre outside the safe area.',
			'Move Screen offset toward zero or reduce Safe margin.'
		);
	const projection = lens(camera, settings);
	const subject = center(bounds);
	const [x, y] = settings.offset;
	let distance = Math.max(projection.near, minimumDistance);
	let farthest = -Infinity;
	for (const point of corners(bounds)) {
		const delta = subtract(point, subject);
		const z = dot(delta, projection.forward);
		const u = dot(delta, projection.right) / projection.horizontal;
		const v = dot(delta, projection.up) / projection.vertical;
		const safe = projection.safe;
		distance = Math.max(
			distance,
			projection.near - z,
			(u - safe * z) / (safe - x),
			(-u - safe * z) / (safe + x),
			(v - safe * z) / (safe - y),
			(-v - safe * z) / (safe + y)
		);
		farthest = Math.max(farthest, z);
	}
	distance += Math.max(0.00001, distance * 0.00001);
	if (!Number.isFinite(distance) || distance + farthest >= projection.far) return;
	const shift = plus(
		scaled(projection.right, -x * projection.horizontal),
		scaled(projection.up, -y * projection.vertical)
	);
	const target = plus(subject, scaled(shift, distance));
	const eye = plus(target, scaled(projection.forward, -distance));
	// The package sends the camera registers to the renderer as float32.
	const gpu = ([a, b, c]: Vec3): Vec3 => [Math.fround(a), Math.fround(b), Math.fround(c)];
	if (Math.hypot(...subtract(gpu(target), gpu(eye))) <= 0.00001) return;
	return projectInside({ ...camera, eye: gpu(eye), target: gpu(target) }, settings, bounds);
}

export function focusCamera(camera: FrameCamera, settings: FrameSettings, bounds: Bounds): Fit {
	const result = fitCamera(camera, settings, bounds);
	if (result) return result;
	const wider = [60, 75, 90, 110, 135, 160, 175].find(
		(fov) => fov > (camera.fov ?? 0) && fitCamera({ ...camera, fov }, settings, bounds)
	);
	const smaller = { ...settings, metersPerUnit: Math.max(0.001, settings.metersPerUnit / 100) };
	const smallerFits =
		smaller.metersPerUnit !== settings.metersPerUnit && fitCamera(camera, smaller, bounds);
	const remedy = wider
		? `Set Vertical field of view to ${wider}° or frame a smaller selection.`
		: smallerFits
			? `Set Metres per scene unit to ${smaller.metersPerUnit} or frame a smaller selection.`
			: 'Frame a smaller selection or change the viewing direction to reduce the required depth.';
	throw new FramingError(
		'The selection cannot fit inside the safe area and camera clipping range.',
		remedy
	);
}

export function fixedCamera(camera: FrameCamera, settings: FrameSettings, bounds?: Bounds): Fit {
	const result = projectInside(camera, settings, bounds);
	if (result) return result;
	throw new FramingError(
		'The current camera does not contain the requested composition.',
		'Use Focus on selection or edit Eye, Aim and Vertical field of view before fixing the composition.'
	);
}
