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

using project = mkdtempDisposableSync(join(tmpdir(), 'previs-scene-author-'));
const root = join(import.meta.dirname, '..');
cpSync(join(root, 'scene'), join(project.path, 'scene'), { recursive: true });
cpSync(join(root, 'sdk'), join(project.path, 'sdk'), { recursive: true });
mkdirSync(join(project.path, 'assets'));
cpSync(join(root, 'assets', 'icon.png'), join(project.path, 'assets', 'icon.png'));
writeFileSync(
	join(project.path, 'extension.ts'),
	"import { defineExtension } from '@golden/sdk';\n" +
		"import { providerMenu, providerPreflight, composeProviders, inspectProviders } from './scene/stage/reviewed-author.ts';\n\n" +
		'export default defineExtension({\n' +
		JSON.stringify(
			{
				...definition,
				ui: definition.ui.map((entry) => ({ ...entry, entry: 'scene/' + entry.entry })),
				publishes: providerContracts(schema),
				publishesServices: reviewedServices(schema)
			},
			null,
			2
		).slice(2, -2) +
		`,
  activate(ctx) {
    ctx.services.bind('provider-menu', (input, { features }) => providerMenu(input, features));
    ctx.services.bind('preflight', (input, { features }) => providerPreflight(input, features));
    ctx.services.bind('compose', (input, { features }) => composeProviders(input, features));
    ctx.services.bind('inspect-draft', (input, { features }) => inspectProviders(input, features));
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
