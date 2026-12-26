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

function portableText(path) {
	return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

using project = mkdtempDisposableSync(join(tmpdir(), 'previs-scene-author-'));
const root = join(import.meta.dirname, '..');
cpSync(join(root, 'scene'), join(project.path, 'scene'), { recursive: true });
mkdirSync(join(project.path, 'sdk'));
for (const file of definition.assets.filter((asset) => asset.startsWith('sdk/'))) {
	writeFileSync(join(project.path, file), portableText(join(root, file)));
}
mkdirSync(join(project.path, 'assets'));
cpSync(join(root, 'assets', 'icon.png'), join(project.path, 'assets', 'icon.png'));
writeFileSync(
	join(project.path, 'extension.ts'),
	"import { defineExtension, schema, type ServiceContracts } from '@golden/sdk';\n" +
		"import { providerMenu, providerPreflight, composeProviders, inspectProviders } from './scene/stage/reviewed-author.ts';\n\n" +
		"import { rebuildMenu, rebuildPreflight, rebuildRecipe } from './scene/stage/reviewed-rebuild.ts';\n\n" +
		"import { normalizeModelPlan } from './scene/planned-scene.ts';\n" +
		"import { inspectScene, refineScene } from './scene/stage/scene-review.ts';\n" +
		"import { planPreflight, preparePlan, composePlan, planRecipeMenu, planRecipePreflight, setPlanRecipe } from './scene/stage/scene-generation.ts';\n" +
		"type ScenePlan = ServiceContracts['studio.previs.scene-plan@1'];\n" +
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
    ctx.services.bind('scene-preflight', (input, { features, data }) =>
      planPreflight(input as unknown as Parameters<typeof planPreflight>[0], features, data?.fingerprint) as unknown as ScenePlan['preflight']['output']);
    ctx.services.bind('scene-prepare', (input) => preparePlan(input as unknown as Parameters<typeof preparePlan>[0]));
    ctx.services.bind('scene-finish', (input) =>
      normalizeModelPlan(input as unknown as Parameters<typeof normalizeModelPlan>[0]) as unknown as ScenePlan['finish']['output']);
    ctx.services.bind('scene-finish-repair', (input) => {
      const { interpretation, limitations, operations } =
        normalizeModelPlan({ ...input, outline: [], inferredCounts: [] } as unknown as Parameters<typeof normalizeModelPlan>[0]);
      return { interpretation, limitations, operations } as unknown as ScenePlan['finish-repair']['output'];
    });
    ctx.services.bind('scene-compose-generation', async (input, { features, data }) =>
      await composePlan(input as unknown as Parameters<typeof composePlan>[0], features, data?.checkpoint, data?.fingerprint) as unknown as ScenePlan['compose-generation']['output']);
    ctx.services.bind('scene-inspect-generation', (input) =>
      inspectScene(input as unknown as Parameters<typeof inspectScene>[0]) as unknown as ScenePlan['inspect-generation']['output']);
    ctx.services.bind('scene-refine-generation', (input) =>
      refineScene(input as unknown as Parameters<typeof refineScene>[0]));
    ctx.services.bind('scene-recipe-menu', (input, { features }) => planRecipeMenu(input as unknown as Parameters<typeof planRecipeMenu>[0], features));
    ctx.services.bind('scene-recipe-preflight', (input, { features }) => planRecipePreflight(input as unknown as Parameters<typeof planRecipePreflight>[0], features));
    ctx.services.bind('scene-choose-recipe', (input) => setPlanRecipe(input));
  }
});\n`
);
writeFileSync(join(project.path, 'scene.json'), JSON.stringify(triangleProgram, null, 2) + '\n');
const source = portableText(join(project.path, 'scene', 'stage', 'scene.wgsl'));
const optics = portableText(join(project.path, 'scene', 'stage', 'optics.wgsl'));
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
