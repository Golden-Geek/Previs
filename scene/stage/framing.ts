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

export type FramingCode =
	| 'camera-framing'
	| 'bounds-behind-camera'
	| 'bounds-near-clip'
	| 'bounds-far-clip'
	| 'bounds-screen-clip'
	| 'bounds-screen-margin'
	| 'infeasible-camera-fit';

export class FramingError extends Error {
	readonly remedy: string;
	readonly code: FramingCode;

	constructor(message: string, remedy: string, code: FramingCode = 'camera-framing') {
		super(message);
		this.remedy = remedy;
		this.code = code;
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
	if (!Number.isFinite(camera.roll))
		throw new FramingError('The camera roll is invalid.', 'Set a finite camera roll.');
	const roll = (camera.roll * Math.PI) / 180;
	const c = Math.cos(roll);
	const s = Math.sin(roll);
	const vertical = Math.tan((fov * Math.PI) / 360);
	return {
		right: plus(scaled(right, c), scaled(up, s)),
		up: plus(scaled(up, c), scaled(right, -s)),
		forward,
		vertical,
		horizontal: vertical * settings.aspect,
		safe: 1 - 2 * settings.margin,
		near: clipMeters.near / settings.metersPerUnit,
		far: clipMeters.far / settings.metersPerUnit
	};
}

export type Fit = { readonly eye: Vec3; readonly target: Vec3; readonly focus: number };

type Lens = ReturnType<typeof lens>;
type ScreenPoint = readonly [number, number];

export interface BoundsProjection {
	readonly focus: number;
	readonly minDepth: number;
	readonly maxDepth: number;
	readonly screen?: {
		readonly center: ScreenPoint;
		readonly min: ScreenPoint;
		readonly max: ScreenPoint;
		readonly marginClearance: number;
	};
	readonly issues: readonly FramingCode[];
}

function projectBox(
	camera: FrameCamera,
	projection: Lens,
	metersPerUnit: number,
	bounds: Bounds
): BoundsProjection {
	const relative = (point: Vec3): Vec3 => {
		const delta = subtract(point, camera.eye);
		return [
			dot(delta, projection.right),
			dot(delta, projection.up),
			dot(delta, projection.forward)
		];
	};
	const points = corners(bounds).map(relative);
	const nearest = Math.min(...points.map((point) => point[2]));
	const farthest = Math.max(...points.map((point) => point[2]));
	const midpoint = relative(center(bounds));
	const issues: FramingCode[] = [];
	if (nearest <= 0) issues.push('bounds-behind-camera');
	if (nearest <= projection.near && farthest > 0) issues.push('bounds-near-clip');
	if (farthest >= projection.far) issues.push('bounds-far-clip');
	const depth = {
		focus: midpoint[2] * metersPerUnit,
		minDepth: nearest * metersPerUnit,
		maxDepth: farthest * metersPerUnit
	};
	// A box crossing the eye plane has no finite projected rectangle.
	if (nearest <= 0) return { ...depth, issues };

	const screen = ([x, y, z]: Vec3): ScreenPoint => [
		x / (z * projection.horizontal),
		y / (z * projection.vertical)
	];
	const projected = points.map(screen);
	const min: ScreenPoint = [
		Math.min(...projected.map(([x]) => x)),
		Math.min(...projected.map(([, y]) => y))
	];
	const max: ScreenPoint = [
		Math.max(...projected.map(([x]) => x)),
		Math.max(...projected.map(([, y]) => y))
	];
	const extent = Math.max(...min.map(Math.abs), ...max.map(Math.abs));
	const marginClearance = projection.safe - extent;
	if (extent > 1) issues.push('bounds-screen-clip');
	else if (marginClearance < 0) issues.push('bounds-screen-margin');
	return { ...depth, screen: { center: screen(midpoint), min, max, marginClearance }, issues };
}

export function projectBounds(
	camera: FrameCamera,
	settings: FrameSettings,
	bounds: Bounds
): BoundsProjection {
	return projectBox(camera, lens(camera, settings), settings.metersPerUnit, bounds);
}

export function projectInside(
	camera: FrameCamera,
	settings: FrameSettings,
	bounds?: Bounds
): Fit | undefined {
	const projection = lens(camera, settings);
	const measured = bounds && projectBox(camera, projection, settings.metersPerUnit, bounds);
	if (measured?.issues.length) return;
	const focus =
		measured?.focus ??
		dot(subtract(camera.target, camera.eye), projection.forward) * settings.metersPerUnit;
	if (!(focus >= clipMeters.near && focus <= clipMeters.far)) return;
	return { eye: camera.eye, target: camera.target, focus };
}

function fitRange(
	projection: Lens,
	settings: FrameSettings,
	bounds: Bounds,
	minimumDistance: number
) {
	const { safe, near, far } = projection;
	if (
		!settings.offset.every((component) => Number.isFinite(component) && Math.abs(component) < safe)
	)
		throw new FramingError(
			'Screen offset places the centre outside the safe area.',
			'Move Screen offset toward zero or reduce Safe margin.'
		);
	const subject = center(bounds);
	const [x, y] = settings.offset;
	let distance = Math.max(near, minimumDistance);
	let farthest = -Infinity;
	for (const point of corners(bounds)) {
		const delta = subtract(point, subject);
		const z = dot(delta, projection.forward);
		const u = dot(delta, projection.right) / projection.horizontal;
		const v = dot(delta, projection.up) / projection.vertical;
		distance = Math.max(
			distance,
			near - z,
			(u - safe * z) / (safe - x),
			(-u - safe * z) / (safe + x),
			(v - safe * z) / (safe - y),
			(-v - safe * z) / (safe + y)
		);
		farthest = Math.max(farthest, z);
	}
	distance += Math.max(0.00001, distance * 0.00001);
	return { subject, distance, limit: far - farthest };
}

export function fitConflict(
	camera: FrameCamera,
	settings: FrameSettings,
	bounds: Bounds
): string | undefined {
	const projection = lens(camera, settings);
	const { distance, limit } = fitRange(projection, settings, bounds, 0);
	if (distance < limit) return;
	const metres = (value: number) => (value * settings.metersPerUnit).toFixed(2);
	return (
		`At ${camera.fov}° vertical field of view, the bounds need ${metres(distance)} m of camera distance ` +
		`at the requested margin. The far clip allows less than ${metres(limit)} m.`
	);
}

export function fitCamera(
	camera: FrameCamera,
	settings: FrameSettings,
	bounds: Bounds,
	minimumDistance = 0
): Fit | undefined {
	const projection = lens(camera, settings);
	const { subject, distance, limit } = fitRange(projection, settings, bounds, minimumDistance);
	if (!Number.isFinite(distance) || distance >= limit) return;
	const [x, y] = settings.offset;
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
		fitConflict(camera, settings, bounds) ??
			'The selection cannot fit inside the safe area and camera clipping range.',
		remedy,
		'infeasible-camera-fit'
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
