import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { definition, shaderLayout, triangleProgram } from '../scene/stage/layout.mjs';

const source = definition.contributes.find(({ id }) => id === 'source').data;
const { geometry } = source;
const authored = definition.authoredTypes.find(({ id }) => id === source.settings);
const collection = authored.fields.find(({ id }) => id === geometry.collection[0]).definition;
const shader = shaderLayout(
	['scene.wgsl', 'optics.wgsl']
		.map((file) => readFileSync(new URL('../scene/stage/' + file, import.meta.url), 'utf8'))
		.join('\n')
);

test('one packed layout supplies the declared draw and guide lane sizes', () => {
	const uniformCount =
		geometry.uniforms.length + geometry.uniformChoices.length + geometry.optionalUniforms.length;
	assert.equal(triangleProgram.parameters, 5 + uniformCount);
	assert.equal(triangleProgram.capacity, collection.maxRows * geometry.instancesPerRow);
	assert.equal(triangleProgram.stride, geometry.columns.length * 16);
	assert.equal(triangleProgram.rasterInputs, geometry.rasterInputs.length);
	assert.equal(
		triangleProgram.resolve,
		geometry.views.some(({ resolveWhen }) => resolveWhen)
	);
	assert.match(
		shader,
		new RegExp(`var<uniform> frame: array<vec4f, ${triangleProgram.parameters + 2}>`)
	);
	const part = shader.match(/struct Part \{([^}]+)\}/)[1];
	assert.equal([...part.matchAll(/\w+: vec4f,/g)].length, geometry.columns.length);
	assert.deepEqual(
		[...shader.matchAll(/textureLoad\(entities, vec2i\((\d+), row\), 0\)/g)].map(([, index]) =>
			Number(index)
		),
		geometry.columns.map((_, index) => index)
	);
	assert.match(shader, /@binding\(19\) var lensSurface: texture_2d<f32>;/);
	assert.match(shader, /@binding\(20\) var backgroundImage: texture_2d<f32>;/);
	assert(!shader.includes('{{'));
	assert.throws(() => shaderLayout('{{unknownRegister}}'), /Unknown scene shader binding/);
});
