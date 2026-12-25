import type { CatalogEntry, ChildChoice, ChildOption, FeatureContracts } from '@golden/sdk';
import { bytes } from '../cost.ts';
import { providerKeys } from '../provider-limits.ts';
import type { ChildBinding } from '../types.ts';

type Key = (typeof providerKeys)[keyof typeof providerKeys];
type Route = CatalogEntry<Key>;
type Arg = FeatureContracts[typeof providerKeys.recipe]['input']['args'][number];

export interface ChildPicker {
	childOptions?(
		contract: Key,
		implementation: string,
		input: string
	): readonly Readonly<Pick<ChildOption, 'descriptor' | 'choice' | 'catalogRevision' | 'handle'>>[];
}

type Fingerprint = (text: string) => string;
const limit = 16;
const visibleChoices = 63;
const baseline = 'baseline';
const hex = /^[0-9a-f]{64}$/;

function choices(
	route: Route,
	features: ChildPicker,
	fingerprint: Fingerprint | undefined,
	saved: readonly ChildBinding[]
) {
	if (!features.childOptions || !fingerprint) return [];
	const used = new Set(route.descriptor.inputs.map(({ key }) => key));
	return route.childInputs.map((input) => {
		let next = 1;
		while (used.has(`child-choice-${next}`)) next++;
		const key = `child-choice-${next}`;
		used.add(key);
		const title = input.replace(/[-_]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
		const selected = saved.find((binding) => binding.input === input)?.choice;
		const options = features.childOptions!(route.contract, route.implementation, input).filter(
			({ choice, catalogRevision }) =>
				choice && catalogRevision && hex.test(choice) && hex.test(catalogRevision)
		);
		const visible = options.slice(0, visibleChoices);
		const savedOption = selected && options.find(({ choice }) => choice === selected);
		if (savedOption && !visible.includes(savedOption)) {
			visible.splice(visibleChoices - 1, 1, savedOption);
		}
		return {
			key,
			input,
			title,
			selected,
			options: visible.map(({ descriptor, catalogRevision, choice, handle }) => {
				const name = (descriptor as { label?: unknown } | null)?.label;
				const label = typeof name === 'string' && name.trim() && bytes(name) <= 108 ? name : title;
				return {
					key: fingerprint(JSON.stringify([input, choice, catalogRevision])),
					choice: choice!,
					handle,
					label
				};
			})
		};
	});
}

export function childChoiceFields(
	route: Route,
	features: ChildPicker,
	fingerprint?: Fingerprint,
	saved: readonly ChildBinding[] = []
) {
	return choices(route, features, fingerprint, saved)
		.filter(({ options, selected }) => options.length || selected)
		.slice(0, Math.max(0, limit - route.descriptor.inputs.length))
		.map(({ key, title, options, selected }) => {
			const counts = new Map<string, number>();
			for (const { label } of options) counts.set(label, 1 + (counts.get(label) ?? 0));
			const visible = options.map(({ key, label, choice }) => ({
				key,
				label:
					(counts.get(label) === 1 ? label : `${label} · ${choice.slice(0, 8)}`) +
					(choice === selected ? ' (saved)' : '')
			}));
			const current = options.find(({ choice }) => choice === selected);
			return {
				key,
				label: selected
					? `${title} provider (${current ? 'saved choice when empty' : 'saved choice unavailable'})`
					: `${title} provider`,
				kind: 'reference' as const,
				required: false,
				choices: selected ? [{ key: baseline, label: 'Use local baseline' }, ...visible] : visible
			};
		});
}

export function resolveChildChoices(
	route: Route,
	args: readonly Arg[],
	features: ChildPicker,
	fingerprint?: Fingerprint,
	saved: readonly ChildBinding[] = []
) {
	const entries = choices(route, features, fingerprint, saved);
	const byKey = new Set(entries.map(({ key }) => key));
	const bindings: ChildBinding[] = [];
	const children: ChildChoice[] = [];
	for (const entry of entries) {
		const submitted = args.filter(({ key }) => key === entry.key);
		if (submitted.length > 1 || submitted.some(({ kind }) => kind !== 'reference'))
			throw Error('Invalid child provider selection.');
		const value = submitted[0]?.value;
		if (value === baseline || (!value && !entry.selected)) continue;
		const option = entry.options.find((item) =>
			value ? item.key === value : item.choice === entry.selected
		);
		if (!option) throw Error(`${entry.title} provider changed or is unavailable. Select it again.`);
		children.push({ input: entry.input, handle: option.handle });
		bindings.push({ input: entry.input, choice: option.choice });
	}
	if (saved.some(({ input }) => !entries.some((entry) => entry.input === input)))
		throw Error('A saved child provider slot is unavailable.');
	return { args: args.filter(({ key }) => !byKey.has(key)), bindings, children };
}
