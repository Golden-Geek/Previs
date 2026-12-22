import { type Brief, type Proposal } from './generation.ts';
import { channels, vocabulary } from './library.ts';
import { composeGeneration, planRequest, sampleGeneration } from './materialize.ts';

type Bake = { bake(source: string, input: unknown): Promise<unknown> };
type Additions = Pick<Proposal, 'objects' | 'actions'>;
type Draft = Proposal & { script?: string; baked?: Additions; scriptIssue?: string };
type Request = Brief & {
	allow_script?: boolean;
	fps?: number;
	visual_review?: boolean;
	reviewFrames?: number[];
	openingFrame?: boolean;
	review_rounds?: number;
	previous?: Draft;
};
type RecordValue = Record<string, unknown>;

function record(value: unknown, fields: string, label: string): asserts value is RecordValue {
	if (
		!value ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		Object.keys(value).some((k) => !fields.split(' ').includes(k))
	)
		throw Error(label + ' must be a record with fields ' + fields + '.');
}
function list(value: unknown, max: number, label: string, min = 0): unknown[] {
	if (!Array.isArray(value) || value.length < min || value.length > max)
		throw Error(label + ' must contain ' + min + '..' + max + ' entries.');
	return value;
}
function vector(value: unknown, label: string, limit = 1000): number[] {
	const v = list(value, 3, label, 3);
	if (!v.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= limit))
		throw Error(label + ' needs three numbers within ±' + limit + '.');
	return v as number[];
}
function id(value: unknown, label: string): string {
	if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value))
		throw Error(label + ' needs a short ASCII identifier.');
	return value;
}
function mesh(row: RecordValue, label: string) {
	const vertices = list(row.vertices, 8, label + '.vertices', 3).map((v, i) =>
		vector(v, label + '.vertices[' + i + ']', 0.5)
	);
	const faces = list(row.faces, 8, label + '.faces', 1).map((f, i) => {
		const at = label + '.faces[' + i + ']';
		const face = vector(f, at);
		if (face.some((n) => !Number.isInteger(n) || n < 0 || n >= vertices.length))
			throw Error(at + ' references a missing vertex. Indices start at 0.');
		const [a, b, c] = face.map((n) => vertices[n]);
		const u = b.map((n, k) => n - a[k]),
			v = c.map((n, k) => n - a[k]);
		if (
			Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) <
			1e-7
		)
			throw Error(at + ' is a degenerate triangle.');
		return face;
	});
	return { vertices, faces };
}

// Generated values are untrusted data. Only the reconstructed fields below
// enter the package's ordinary scene validation and typed edit path.
export function additions(value: unknown, base: Proposal, duration: number) {
	record(value, 'objects actions', 'Script result');
	const objects = list(value.objects, 64 - base.objects.length, 'script.objects').map((row, i) => {
		const at = 'script.objects[' + i + ']';
		record(row, 'id shape position rotation size color vertices faces', at);
		const shape = id(row.shape, at + '.shape');
		if (shape !== 'mesh' && (!vocabulary.includes(shape) || 'vertices' in row || 'faces' in row))
			throw Error(at + ' requires a supported shape. Only mesh accepts vertices and faces.');
		return {
			id: id(row.id, at + '.id'),
			shape,
			position: vector(row.position, at + '.position'),
			rotation: vector(row.rotation, at + '.rotation'),
			size: vector(row.size, at + '.size'),
			color: vector(row.color, at + '.color'),
			...(shape === 'mesh' ? mesh(row, at) : {})
		};
	});
	const actions = list(value.actions, 96 - base.actions.length, 'script.actions').map((row, i) => {
		const at = 'script.actions[' + i + ']';
		record(row, 'target channel start end from to', at);
		const channel = id(row.channel, at + '.channel');
		if (!channels.includes(channel)) throw Error(at + ' has an unknown animation channel.');
		const { start, end } = row;
		if (
			typeof start !== 'number' ||
			typeof end !== 'number' ||
			!Number.isFinite(start) ||
			!Number.isFinite(end) ||
			start < 0 ||
			end > duration ||
			start >= end
		)
			throw Error(at + ' needs start < end inside the shot.');
		return {
			target: id(row.target, at + '.target'),
			channel,
			start,
			end,
			from: vector(row.from, at + '.from'),
			to: vector(row.to, at + '.to')
		};
	});
	if (!objects.length && !actions.length)
		throw Error('Script must add objects or actions. Otherwise use an empty script.');
	return { objects, actions };
}

function expanded(draft: Draft): Proposal {
	const { objects, cameras, actions, baked } = draft;
	return baked
		? { objects: [...objects, ...baked.objects], cameras, actions: [...actions, ...baked.actions] }
		: { objects, cameras, actions };
}

function diagnostic(error: unknown) {
	const fault = error as { code?: string; line?: number; column?: number };
	const location = Number.isInteger(fault?.line)
		? ' at line ' + fault.line + ', column ' + fault.column
		: '';
	switch (fault?.code) {
		case 'timeout':
			return 'Script took too long. Use fewer iterations.';
		case 'output':
			return 'Script must return small, finite, synchronous JSON with objects and actions arrays.';
		case 'unstable':
			return 'Script results differed between runs. Use only deterministic math and input.seed.';
		default:
			return 'Script failed' + location + '. Check syntax, variable names and memory use.';
	}
}

export async function composeScript<P extends Draft>(
	{ request, result }: { request: Request; result: { proposal: P } },
	scripts?: Bake
) {
	const { proposal } = result;
	const { script } = proposal;
	if (!script?.trim()) return composeGeneration({ request, result: { proposal } });
	const reject = (scriptIssue: string) => ({
		proposal: { ...proposal, scriptIssue },
		issues: [scriptIssue],
		warnings: [],
		summary: 'The scene needs corrections.',
		repairLimit: request.review_rounds ?? 2
	});
	if (!request.allow_script)
		return reject(
			'Custom JavaScript is off. Return an empty script and use structured objects and actions.'
		);
	if (!scripts)
		return reject('This host does not support isolated scripts. Return an empty script.');
	let raw: unknown;
	try {
		raw = await scripts.bake(script, {
			seed: request.seed,
			duration: request.duration,
			fps: request.fps ?? 60,
			cues: request.cues.map((c) => c.at)
		});
	} catch (error) {
		return reject(diagnostic(error));
	}
	try {
		const draft = { ...proposal, baked: additions(raw, proposal, request.duration) };
		const output = composeGeneration({ request, result: { proposal: expanded(draft) } });
		return {
			...output,
			proposal: draft,
			summary: output.issues.length
				? output.summary
				: output.summary + ' Includes baked JavaScript.'
		};
	} catch (error) {
		return reject(error instanceof Error ? error.message.slice(0, 180) : 'Invalid script result.');
	}
}

// Sampling receives the validated data with the draft. It has no path to
// the script service. Review only sends the compact source back to the model.
export function sampleScript({
	request,
	proposal,
	frame
}: {
	request: Request;
	proposal: Draft;
	frame: number;
}) {
	if (proposal.script?.trim() && (!proposal.baked || !request.allow_script || proposal.scriptIssue))
		throw Error('Missing approved bake.');
	return sampleGeneration({ request, proposal: expanded(proposal), frame });
}
export function prepareScript(request: Request) {
	const { previous } = request;
	const review =
		request.visual_review === true &&
		(request.review_rounds ?? 2) > 0 &&
		previous &&
		(request.openingFrame || request.reviewFrames?.length);
	if (!review) request = { ...request, openingFrame: false, reviewFrames: undefined };
	const prompt = planRequest({ ...request, previous: previous && expanded(previous) });
	if (previous) {
		const payload = JSON.parse(prompt.input);
		const { objects, cameras, actions, script } = previous;
		payload.repair.previous = { objects, cameras, actions, script: script ?? '' };
		if (previous.scriptIssue) payload.repair.diagnostics = [previous.scriptIssue];
		prompt.input = JSON.stringify(payload);
	}
	prompt.instructions += request.allow_script
		? ' For custom shapes or motion, script may be a short strict JavaScript function body. Otherwise set script to "". It receives input {seed,duration,fps,cues:[seconds]}. No imports, clock, random or APIs. Return {objects:[],actions:[]} with additions only, same fields as the main lists. In script only, shape "mesh" adds vertices (3..8 local XYZ triples within -0.5..0.5, scaled by size) and faces (1..8 triangles of zero-based vertex indices). Use several parts for complex models. Sample custom paths into consecutive actions.'
		: ' Set script to "".';
	return { ...prompt, imageCount: review ? 1 : 0 };
}
