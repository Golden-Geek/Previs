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

// Input is already in scene units. No runtime, project access or provider
// lookup is needed. A failing pass publishes neither edits nor partial costs.
export function compile(value: unknown, capture: Capture, limits: Readonly<Cost>): Compilation {
	const budget = new Budget(limits);
	const plan = readPlan(value, budget);
	const graph = validate(plan, capture, budget);
	const origins = prepareOrigins(capture.approvedOrigins, graph, capture.snapshot, budget);
	const proposal = diff(plan, graph, capture, budget, origins);
	return { proposal, cost: budget.cost };
}
