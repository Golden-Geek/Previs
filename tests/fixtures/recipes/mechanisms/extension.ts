import { defineExtension, schema, type Diagnostic } from '@golden/sdk';

const owner = 'lab.mechanisms';
const profile = 'lab.mechanisms.profile@1';
const service = 'lab.mechanisms.profiles@1';
const budget = { maxInputBytes: 512, maxOutputBytes: 1024, timeoutMs: 500 };
const width = schema.number(0.1, 10);
const section = schema.record([
	schema.field('heightM', schema.number(0.01, 20)),
	schema.field('thicknessM', schema.number(0.001, 1))
]);
const baseline = { heightM: 2, thicknessM: 0.06 };

export default defineExtension({
	id: owner,
	name: 'Mechanism Kit',
	version: '1.0.0',
	dependencies: [{ id: 'studio.previs', range: '^1.0.0' }],
	requires: [{ owner: 'studio.previs', id: 'studio.previs.recipe', major: 1, minMinor: 0 }],
	contributes: [{
		id: 'hinged-panel', contract: 'studio.previs.recipe', major: 1, kind: 'provide', handler: 'panel',
		children: [{ input: 'section', contract: profile }],
		data: { label: 'Hinged panel', entityCount: 3, trackCount: 1 }
	}],
	publishes: [{
		owner, key: profile, minor: 0, documentation: 'Size the panel section for a given width in metres.',
		input: schema.document(schema.record([schema.field('widthM', width)])),
		output: schema.document(section), contribution: null,
		participation: ['provide'], cardinality: 'single', selection: 'none', classes: ['quickJs'],
		permissions: [], budget, defaultImplementation: null, fallback: 'rejectInvocation',
		preparation: 'prepare', retirement: 'cancel'
	}],
	permissions: [{ kind: 'service', scope: 'profiles', required: true }],
	usesServices: [{ owner, key: service, methods: ['sample', 'reenter'] }],
	publishesServices: [{
		owner, key: service, minor: 0, effect: 'readOnly', cancellation: 'cancel',
		methods: [{
			id: 'sample', handler: 'sample', scope: 'profiles', budget,
			input: schema.document(schema.record([
				schema.field('widthM', width), schema.field('route', schema.string(192), false)
			])),
			output: schema.document(schema.taggedUnion('status', [
				schema.variant('ok', [schema.field('profile', section)]),
				schema.variant('error', [schema.field('code', schema.string(64))])
			]))
		}, {
			id: 'reenter', handler: 'reenter', scope: 'profiles', budget,
			input: schema.document(schema.boolean()),
			output: schema.document(schema.record([
				schema.field('code', schema.string(64)),
				schema.field('path', schema.list(schema.string(128), 8))
			]))
		}]
	}],
	activate(ctx) {
		ctx.features.bindComposite('panel', async (request, children) => {
			const { widthM, angleDeg, durationS } = request;
			const handle = children.selected('section');
			const dimensions = handle === null ? baseline : await children.invoke('section', handle, { widthM });
			const half = widthM / 2;
			return {
				kind: 'fragment',
				root: 'mount',
				entities: [
					{ id: 'mount', t: [0, 0, 0], pivot: [0, 0, 0] },
					{ id: 'pin', parent: 'mount', t: [0, 0, 0], pivot: [0, 0, 0] },
					{ id: 'panel', parent: 'pin', t: [half, 0, 0], pivot: [0, 0, 0] }
				],
				hinges: [{ entity: 'pin', axis: 'y', minDeg: -180, maxDeg: 180 }],
				surfaces: [{ entity: 'panel', geometry: 'box', dimensions: [widthM, dimensions.heightM, dimensions.thicknessM] }],
				sockets: [{ id: 'tip', entity: 'panel', at: [half, 0, 0] }],
				tracks: [{
					entity: 'pin', property: 'rotate-y', space: 'local', unit: 'deg', interpolation: 'linear',
					keys: [{ timeS: 0, value: 0 }, { timeS: durationS, value: angleDeg }]
				}]
			};
		});
		ctx.services.bind('sample', async ({ widthM, route }, { features }) => {
			if (route === undefined) return { status: 'ok', profile: baseline };
			if (!features.candidates(profile).includes(route)) return { status: 'error', code: 'provider_unavailable' };
			try {
				return { status: 'ok', profile: await features.invoke(profile, { widthM }, route) };
			} catch (error) {
				return { status: 'error', code: (error as Diagnostic).code };
			}
		});
		ctx.services.bind('reenter', async (_, { features }) => {
			try {
				await features.invoke('studio.previs.recipe@1',
					{ op: 'build', widthM: 1, angleDeg: 90, durationS: 1 }, 'lab.mechanisms:hinged-panel');
				return { code: 'unexpected_success', path: [] };
			} catch (error) {
				const diagnostic = error as Diagnostic;
				return { code: diagnostic.code, path: diagnostic.details.dependencyChain };
			}
		});
	}
});
