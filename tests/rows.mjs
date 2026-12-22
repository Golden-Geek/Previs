import { materialize } from '../materialize.ts';
import { organize } from '../folders.ts';
// Follow Golden organizational folders only. A row can itself contain fields and nested collections.
export function collectionRows(children, parent) {
	return children(parent).flatMap((node) =>
		node.user_role === 'regular' && node.node_type === 'folder'
			? collectionRows(children, node)
			: [node]
	);
}

export function groupedPatch(...args) {
	const patch = materialize(...args);
	return { ...patch, settings: organize(patch.settings) };
}
