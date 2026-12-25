import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { providerContracts } from '../scene/provider-contracts.mjs';
import { definition, shaderLayout, triangleProgram } from '../scene/stage/layout.mjs';
import { reviewedServices } from '../scene/stage/reviewed-tool-wire.mjs';

const [authorTool, sdk, archive] = process.argv.slice(2).map((value) => resolve(value));
assert(
	authorTool && sdk && archive,
	'Pass the portable Golden CLI, host sdk.json and output archive'
);
const { schema } = await import(
	pathToFileURL(createRequire(authorTool).resolve('@golden/sdk')).href
);

// Let the author tool evaluate schema constructors directly. The expanded
// schema shapes stay available to the package's declaration builders.
const constructors = new WeakMap();
const declaredSchema = Object.fromEntries(
	Object.entries(schema).map(([name, build]) => [
		name,
		(...args) => {
			const value = build(...args);
			constructors.set(value, { name, args });
			return value;
		}
	])
);

function declaration(value) {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
	const constructor = constructors.get(value);
	if (constructor)
		return `schema.${constructor.name}(${constructor.args.map(declaration).join(', ')})`;
	if (Array.isArray(value)) return `[${value.map(declaration).join(', ')}]`;
	return `{${Object.entries(value)
		.filter(([, member]) => member !== undefined)
		.map(([key, member]) => `${JSON.stringify(key)}: ${declaration(member)}`)
		.join(',\n')}}`;
}

using project = mkdtempDisposableSync(join(tmpdir(), 'previs-scene-author-'));
const root = join(import.meta.dirname, '..');
cpSync(join(root, 'scene'), join(project.path, 'scene'), { recursive: true });
cpSync(join(root, 'sdk'), join(project.path, 'sdk'), { recursive: true });
mkdirSync(join(project.path, 'assets'));
cpSync(join(root, 'assets', 'icon.png'), join(project.path, 'assets', 'icon.png'));
writeFileSync(
	join(project.path, 'extension.ts'),
	"import { defineExtension, schema } from '@golden/sdk';\n" +
		"import { providerMenu, providerPreflight, composeProviders, inspectProviders } from './scene/stage/reviewed-author.ts';\n\n" +
		"import { rebuildMenu, rebuildPreflight, rebuildRecipe } from './scene/stage/reviewed-rebuild.ts';\n\n" +
		'export default defineExtension({\n' +
		declaration({
			...definition,
			ui: definition.ui.map((entry) => ({ ...entry, entry: 'scene/' + entry.entry })),
			publishes: providerContracts(declaredSchema),
			publishesServices: reviewedServices(declaredSchema)
		}).slice(1, -1) +
		`,
  activate(ctx) {
    ctx.services.bind('provider-menu', (input, { features, data }) => providerMenu(input, features, data?.fingerprint));
    ctx.services.bind('preflight', (input, { features, data }) => providerPreflight(input, features, data?.fingerprint));
    ctx.services.bind('compose', (input, { features, data }) => composeProviders(input, features, data?.fingerprint, data?.checkpoint));
    ctx.services.bind('inspect-draft', (input, { features, data }) => inspectProviders(input, features, data?.checkpoint));
    ctx.services.bind('rebuild-menu', (input, { features, data }) => rebuildMenu(input, features, data?.fingerprint));
    ctx.services.bind('rebuild-preflight', (input, { features, data }) => rebuildPreflight(input, features, data?.fingerprint));
    ctx.services.bind('rebuild', (input, { features, data }) => rebuildRecipe(input, features, data?.fingerprint, data?.checkpoint));
  }
});\n`
);
writeFileSync(join(project.path, 'scene.json'), JSON.stringify(triangleProgram, null, 2) + '\n');
const source = readFileSync(join(project.path, 'scene', 'stage', 'scene.wgsl'), 'utf8');
const optics = readFileSync(join(project.path, 'scene', 'stage', 'optics.wgsl'), 'utf8');
writeFileSync(join(project.path, 'scene.wgsl'), shaderLayout(source + '\n' + optics));

execFileSync(
	process.execPath,
	[authorTool, 'pack', project.path, '--host', sdk, '--out', archive],
	{
		stdio: 'inherit',
		windowsHide: true,
		cwd: project.path
	}
);
