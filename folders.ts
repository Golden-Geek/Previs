import { shapeNames, lamps } from './library.ts';

// A path only initializes the Golden tree. Keys and motion groups are independent
// of these display names, including after a rename or a move between folders.
const categories: [RegExp, string, string][] = [
	[/\b(bag|case|strap|grip|suitcase|trunk|luggage|backpack|handbag)s?\b/, 'Props', 'Luggage'],
	[/\b(seat|bench|chair(?! rail)|sofa|cushion|table|stool|desk|bed)s?\b/, 'Set', 'Furniture'],
	[/\b(window|glass|pane|sill|curtain|frame)s?\b/, 'Set', 'Windows'],
	[/\b(door|handle|knob|hinge|architrave)s?\b/, 'Set', 'Doors'],
	[/\b(lamp|bulb|sconce|lantern|chandelier)s?\b/, 'Set', 'Fixtures'],
	[
		/\b(wall|floor|panel|roof|ceiling|parquet|carpet|runner|beam|column|stair|shelf|rack|rail|post|trim)s?\b/,
		'Set',
		'Structure'
	],
	[/\b(pine|tree|bush|grass|flower|leaf|plant|branch|forest)s?\b/, 'Environment', 'Vegetation'],
	[
		/\b(hill|ridge|mountain|terrain|rock|cliff|road|river|sea|ground|lake)s?\b/,
		'Environment',
		'Landscape'
	],
	[/\b(car|truck|boat|bus|plane|wagon|vehicle|bike|wheel)s?\b/, 'Actors', 'Vehicles'],
	[
		/\b(person|character|head|body|arm|leg|foot|hand|torso|eye|traveler|sleeve|hat)s?\b/,
		'Actors',
		'Characters'
	]
];
const title = (name: string) =>
	name
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/[_-]+/g, ' ')
		.replace(/^./, (c) => c.toUpperCase());
export function presetPath(shape: string) {
	if (lamps.includes(shape)) return ['Lighting'];
	switch (shape) {
		case 'traveler':
			return ['Actors', 'Characters'];
		case 'bird':
			return ['Actors', 'Birds'];
		case 'pine':
			return ['Environment', 'Vegetation'];
		case 'cloud':
			return ['Environment', 'Sky'];
		case 'terrain':
		case 'rock':
			return ['Environment', 'Landscape'];
		case 'mesh':
			return ['Props', 'Meshes'];
		default:
			return ['Props', 'Primitives'];
	}
}
type ObjectRow = {
	key: { parameter: { Str: string } };
	shape: { parameter: { Int: number } };
	group?: { parameter: { Str: string } };
	passing?: unknown;
};
export function sceneFolders(rows: ObjectRow[]) {
	const ids = rows.map((o) =>
		title(o.key.parameter.Str)
			.replace(/(\D)(\d)/g, '$1 $2')
			.toLowerCase()
	);
	const prefixes = ids.map((id) => id.split(' ')[0]);
	const counts = new Map<string, number>();
	for (const prefix of prefixes) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
	return rows.map((row, i) => {
		const shape = shapeNames[row.shape.parameter.Int],
			group = row.group?.parameter.Str;
		const base = presetPath(shape);
		if (lamps.includes(shape)) return base;
		if (row.passing) return ['Environment', 'Passing scenery'];
		if (group) return [base[0], title(group)];
		const prefix = prefixes[i];
		const category = categories.find(([name]) => name.test(ids[i]));
		if (
			['left', 'right', 'front', 'rear', 'back', 'top', 'bottom'].includes(prefix) &&
			(counts.get(prefix) ?? 0) > 1
		)
			return ['Set', title(prefix)];
		if (category) return [category[1], category[2]];
		if (base[0] === 'Props' && prefix.length > 1 && (counts.get(prefix) ?? 0) > 1)
			return ['Props', title(prefix)];
		return base;
	});
}

// The renderer and review sampler consume the same depth-first order as the
// live tree. Never reorder the proposal itself, which owns animation targets.
export function organize<S extends { objects: { collection: ObjectRow[] } }>(settings: S) {
	const rows = settings.objects.collection;
	const paths = sceneFolders(rows);
	return {
		...settings,
		objects: {
			grouped: rows.map((fields: S['objects']['collection'][number], i) => ({
				path: paths[i],
				fields
			}))
		}
	};
}
