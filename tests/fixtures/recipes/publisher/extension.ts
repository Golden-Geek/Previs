import { defineExtension, schema } from '@golden/sdk';

const owner = 'studio.previs';
const recipe = 'studio.previs.recipe@1';
const service = 'studio.previs.recipes@1';
const budget = { maxInputBytes: 512, maxOutputBytes: 8192, timeoutMs: 500 };

const request = schema.taggedUnion('op', [
	schema.variant('build', [
		schema.field('widthM', schema.number(0.1, 10)),
		schema.field('angleDeg', schema.number(-180, 180)),
		schema.field('durationS', schema.number(0.01, 60))
	])
]);

const id = schema.string(32);
const vector = schema.list(schema.number(-100, 100), 3, 3);
const entity = schema.record([
	schema.field('id', id),
	schema.field('parent', id, false),
	schema.field('t', vector),
	schema.field('pivot', vector)
]);
const hinge = schema.record([
	schema.field('entity', id),
	schema.field('axis', schema.enum(['y'])),
	schema.field('minDeg', schema.number(-180, 180)),
	schema.field('maxDeg', schema.number(-180, 180))
]);
const surface = schema.record([
	schema.field('entity', id),
	schema.field('geometry', schema.enum(['box'])),
	schema.field('dimensions', schema.list(schema.number(0.001, 100), 3, 3))
]);
const socket = schema.record([
	schema.field('id', id),
	schema.field('entity', id),
	schema.field('at', vector)
]);
const key = schema.record([
	schema.field('timeS', schema.number(0, 60)),
	schema.field('value', schema.number(-180, 180))
]);
const track = schema.record([
	schema.field('entity', id),
	schema.field('property', schema.enum(['rotate-y'])),
	schema.field('space', schema.enum(['local'])),
	schema.field('unit', schema.enum(['deg'])),
	schema.field('interpolation', schema.enum(['linear'])),
	schema.field('keys', schema.list(key, 8, 2))
]);
const descriptor = schema.record([
	schema.field('label', schema.string(64)),
	schema.field('entityCount', schema.integer(1, 8)),
	schema.field('trackCount', schema.integer(0, 4))
]);
const response = schema.taggedUnion('kind', [
	schema.variant('fragment', [
		schema.field('root', id),
		schema.field('entities', schema.list(entity, 8, 1)),
		schema.field('hinges', schema.list(hinge, 4)),
		schema.field('surfaces', schema.list(surface, 8)),
		schema.field('sockets', schema.list(socket, 8)),
		schema.field('tracks', schema.list(track, 4))
	])
]);

const route = schema.string(192);
export default defineExtension({
	id: owner,
	name: 'Previs Recipe Fixture',
	version: '1.0.0',
	publishes: [{
		owner, key: recipe, minor: 0, documentation: 'Build an editable local fragment.',
		input: schema.document(request), output: schema.document(response), contribution: schema.document(descriptor),
		participation: ['provide'], cardinality: 'single', selection: 'none', classes: ['quickJs'],
		permissions: [], budget, defaultImplementation: null, fallback: 'rejectInvocation',
		preparation: 'prepare', retirement: 'cancel'
	}],
	permissions: [{ kind: 'service', scope: 'recipes', required: true }],
	usesServices: [{ owner, key: service, methods: ['list', 'run'] }],
	publishesServices: [{
		owner, key: service, minor: 0, effect: 'readOnly', cancellation: 'cancel',
		methods: [{
			id: 'list', handler: 'list', scope: 'recipes', budget,
			input: schema.document(schema.boolean()),
			output: schema.document(schema.list(route, 32))
		}, {
			id: 'run', handler: 'run', scope: 'recipes', budget,
			input: schema.document(schema.record([
				schema.field('route', route), schema.field('request', request),
				schema.field('childInput', schema.string(64), false)
			])),
			output: schema.document(schema.taggedUnion('status', [
				schema.variant('ok', [schema.field('result', response)]),
				schema.variant('error', [schema.field('code', schema.string(64))])
			]))
		}]
	}],
	activate(ctx) {
		ctx.services.bind('list', (_, { features }) => [...features.candidates(recipe)]);
		ctx.services.bind('run', async ({ route, request, childInput }, { features }) => {
			if (!features.candidates(recipe).includes(route)) {
				return { status: 'error', code: 'provider_unavailable' };
			}
			try {
				if (childInput !== undefined) {
					const options = features.childOptions(recipe, route, childInput);
					if (options.length !== 1) return { status: 'error', code: 'select_one_provider' };
					const result = await features.invokeComposite(recipe, route, request, [
						{ input: childInput, handle: options[0].handle }
					]);
					return { status: 'ok', result };
				}
				const result = await features.invoke(recipe, request, route);
				return { status: 'ok', result };
			} catch (error) {
				if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
					return { status: 'error', code: error.code };
				}
				throw error;
			}
		});
	}
});
