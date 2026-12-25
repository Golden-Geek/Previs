import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { providerContracts } from '../scene/provider-contracts.mjs';
import { definition, shaderLayout, triangleProgram } from '../scene/stage/layout.mjs';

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
cpSync(join(root, 'scene'), project.path, { recursive: true });
cpSync(join(root, 'sdk'), join(project.path, 'sdk'), { recursive: true });
mkdirSync(join(project.path, 'assets'));
cpSync(join(root, 'assets', 'icon.png'), join(project.path, 'assets', 'icon.png'));
writeFileSync(
	join(project.path, 'extension.ts'),
	"import { defineExtension } from '@golden/sdk';\n\nexport default defineExtension(" +
		JSON.stringify({ ...definition, publishes: providerContracts(schema) }, null, 2) +
		');\n'
);
writeFileSync(join(project.path, 'scene.json'), JSON.stringify(triangleProgram, null, 2) + '\n');
const source = readFileSync(join(project.path, 'stage', 'scene.wgsl'), 'utf8');
const optics = readFileSync(join(project.path, 'stage', 'optics.wgsl'), 'utf8');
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
