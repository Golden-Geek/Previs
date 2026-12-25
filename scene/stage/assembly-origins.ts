import type { Change, Proposal } from '../changes.ts';
import { localId, type Handle } from '../identity.ts';
import { providerKeys } from '../provider-limits.ts';
import { readOriginMembership } from './read-origins.ts';
import type { readScene } from './read-scene.ts';

export const detachTool = { id: 'detach-generator', label: 'Detach generated assembly' };

export function selectedOrigins(
	{ reader, records }: ReturnType<typeof readScene>,
	selected: readonly Handle[]
) {
	const origins = readOriginMembership(reader);
	const parents = new Map(origins.map(({ handle, parent }) => [handle, parent]));
	const owners = new Map<Handle, Handle>();
	for (const origin of origins) {
		owners.set(origin.handle, origin.handle);
		for (const { handle, member } of origin.outputs) {
			owners.set(handle, origin.handle);
			if (member) owners.set(member, origin.handle);
		}
	}
	const entityLinks = new Map<Handle, Handle>();
	for (const entity of records.get('entity') ?? []) {
		const origin = reader.reference(entity, 'origin');
		if (origin && parents.has(origin)) {
			entityLinks.set(entity, origin);
			if (!owners.has(entity)) owners.set(entity, origin);
		}
	}
	function root(start: Handle) {
		let current = start;
		const seen = new Set([current]);
		for (let parent = parents.get(current); parent; parent = parents.get(current)) {
			if (seen.has(parent)) throw Error('Recipe origin cycle');
			seen.add(parent);
			current = parent;
		}
		return current;
	}
	const roots = new Set<Handle>();
	const selectedOwners = new Set<Handle>();
	for (const item of selected) {
		const owner = owners.get(item);
		if (owner) {
			selectedOwners.add(owner);
			roots.add(root(owner));
		}
	}
	return {
		all: origins,
		origins: origins.filter(({ handle }) => roots.has(root(handle))),
		selectedOwners,
		entityLinks
	};
}

export function detachGenerators(
	scene: ReturnType<typeof readScene>,
	selected: readonly Handle[]
): Proposal {
	const { all, origins, entityLinks } = selectedOrigins(scene, selected);
	if (!origins.length) {
		return {
			changes: [],
			review: {
				diagnostics: [
					{
						code: localId('select-generator'),
						severity: 'error',
						expected: 'A generated assembly',
						actual: 'The selection does not belong to a generated assembly.',
						remedy: 'Select a generated part in the 3D Editor.'
					}
				]
			}
		};
	}
	const removed = new Set(origins.map(({ handle }) => handle));
	const { reader, records } = scene;
	const trackRows = new Set(records.get('track'));
	for (const origin of all) {
		if (
			origin.parent ||
			removed.has(origin.handle) ||
			reader.value(origin.handle, 'str', 'contract') !== providerKeys.motion
		)
			continue;
		const live = origin.outputs.flatMap(({ member }) => (member ? [member] : []));
		// A motion origin devoted to the assembly detaches with it. Shared
		// motion stays indexed so other assemblies keep their own authoring link.
		if (
			live.length &&
			live.every((track) => {
				if (!trackRows.has(track)) return false;
				const target = reader
					.fields(track)
					.find(({ at }) => at.fields.length === 1 && at.fields[0] === 'target');
				const value = target?.value;
				if (
					value?.kind !== 'reference' ||
					value.unavailable ||
					!value.target ||
					value.target.fields.length
				)
					return false;
				const owner = entityLinks.get(value.target.handle);
				return owner !== undefined && removed.has(owner);
			})
		)
			removed.add(origin.handle);
	}
	const changes: Change[] = [];
	for (const [handle, origin] of entityLinks) {
		if (removed.has(origin))
			changes.push({ kind: 'reference', at: { handle, fields: [localId('origin')] } });
	}
	for (const handle of removed) changes.push({ kind: 'delete', handle });
	return { changes };
}
