import type { Proposal } from './changes.ts';
import { Budget, type Cost } from './cost.ts';
import { diff } from './diff.ts';
import { prepareOrigins } from './origins.ts';
import { readPlan } from './read.ts';
import { validate, type Capture } from './validate.ts';

export interface Compilation {
	readonly proposal: Proposal;
	readonly cost: Readonly<Cost>;
}

export type Checkpoint = () => Promise<null>;

// Input is already in scene units. No runtime, project access or provider
// lookup is needed. A failing pass publishes neither edits nor partial costs.
function* compilation(
	value: unknown,
	capture: Capture,
	limits: Readonly<Cost>
): Generator<void, Compilation> {
	const budget = new Budget(limits);
	const plan = readPlan(value, budget);
	yield;
	const graph = validate(plan, capture, budget);
	yield;
	const origins = prepareOrigins(capture.approvedOrigins, graph, capture.snapshot, budget);
	yield;
	const proposal = yield* diff(plan, graph, capture, budget, origins);
	return { proposal, cost: budget.cost };
}

export function compile(value: unknown, capture: Capture, limits: Readonly<Cost>): Compilation {
	const pass = compilation(value, capture, limits);
	let step = pass.next();
	while (!step.done) step = pass.next();
	return step.value;
}

export async function compileReviewed(
	value: unknown,
	capture: Capture,
	limits: Readonly<Cost>,
	checkpoint?: Checkpoint
): Promise<Compilation> {
	if (!checkpoint) return compile(value, capture, limits);
	const pass = compilation(value, capture, limits);
	await checkpoint();
	let step = pass.next();
	while (!step.done) {
		await checkpoint();
		step = pass.next();
	}
	return step.value;
}
