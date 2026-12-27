import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileRevisions } from '../scene/revision.ts';
import { revisionReferences } from '../scene/stage/revision-capture.ts';

const zero = [0, 0, 0];
const entity = (handle, label, parent) => ({
	handle,
	key: 'scene/' + handle,
	kind: 'entity',
	label,
	enabled: true,
	parent,
	position: zero,
	rotation: zero,
	pivot: zero,
	scale: 1
});
const flight = entity('first-flight', 'Flight');
const left = entity('first-left', 'Left hinge', flight.handle);
const right = entity('first-right', 'Right hinge', flight.handle);
const lane = {
	handle: 'first-lane',
	key: 'scene/left-motion',
	kind: 'track',
	label: 'Sweep',
	target: { role: 'row', entity: left.handle },
	property: 'rotation',
	enabled: true,
	interval: { startS: 0, endS: 1 },
	blend: 'override'
};
const capture = {
	rows: [flight, left, right, lane],
	selected: [left.handle],
	settings: 'first-settings',
	durationS: 3,
	fps: 24
};
const brief = { scope: 'edit', brief: 'Attach Left hinge to Right hinge.' };
const refs = revisionReferences(capture, brief, [{ alias: 'e1', row: left }]);
const alias = (id) => refs.find(({ row }) => row.handle === id).alias;
const review = (ops, options = {}) =>
	compileRevisions(ops, {
		scope: 'edit',
		still: false,
		refs,
		capture,
		occupied: [],
		prefix: 'revision-',
		metresPerUnit: 2,
		trackFormats: [{ alias: alias(lane.handle), channel: 'rotation', unit: 'deg' }],
		...options
	});
const op = (key, target, edit) => ({ kind: 'revision', key, target, edit });

test('scoped aliases admit a selected entity, its track and read-only attachment anchors', () => {
	assert.equal(alias(left.handle), 'e1');
	assert.equal(refs.find(({ row }) => row.handle === lane.handle).editable, true);
	assert.equal(refs.find(({ row }) => row.handle === right.handle).editable, false);
	const attachment = op('attach-left', 'e1', { action: 'attach', parent: alias(right.handle) });
	assert.deepEqual(review([attachment]).changes, [
		{
			kind: 'move',
			handle: left.handle,
			parent: { handle: right.handle, fields: [] }
		}
	]);
	assert.deepEqual(review([op('detach', 'e1', { action: 'detach' })]).changes, [
		{
			kind: 'move',
			handle: left.handle,
			parent: { handle: capture.settings, fields: ['entities'] },
			after: flight.handle
		}
	]);
	const changePosition = {
		action: 'set',
		field: 'position',
		value: { type: 'vector', value: [6, 4, 2] }
	};
	assert.deepEqual(
		review([op('move-left', 'e1', changePosition)]).changes[0].value.value,
		[3, 2, 1]
	);
	for (const target of [right.handle, alias(right.handle), 'other-project-hinge', 'r999']) {
		assert.throws(() => review([op('outside-scope', target, changePosition)]), /editable alias/);
	}
	assert.throws(
		() => review([attachment, op('delete', 'e1', { action: 'remove' })]),
		/both removes and modifies/
	);
	assert.throws(
		() => review([op('loop', 'e1', { action: 'attach', parent: 'e1' })]),
		/parent cycle/
	);
});

test('track endpoint edits touch one authored field and new motion avoids existing spans', () => {
	assert.deepEqual(
		review([
			op('revise', alias(lane.handle), {
				action: 'track-endpoint',
				end: 'to',
				value: { type: 'vector', value: [0, 72, 0] }
			})
		]).changes,
		[
			{
				kind: 'set',
				at: { handle: lane.handle, fields: ['to_vector'] },
				value: { kind: 'vec3', value: [0, 72, 0] }
			}
		]
	);
	const motion = {
		action: 'add-track',
		label: 'Settle',
		property: 'rotation',
		startS: 1,
		endS: 2,
		from: [0, 72, 0],
		to: zero
	};
	const addition = review([op('settle', 'e1', motion)]);
	assert.deepEqual(addition.timelineAppend[0].clips[0], {
		handle: 'motion1',
		label: 'Settle',
		startFrame: 24,
		endFrame: 48
	});
	assert(!addition.changes.some((change) => change.at?.handle === lane.handle));
	assert.throws(
		() => review([op('settle', 'e1', { ...motion, startS: 0.5 })]),
		/overlaps existing motion/
	);
	assert.throws(() => review([op('settle', 'e1', motion)], { still: true }), /moving scene/);
});

test('shot scope admits an individual camera setting and blocks a world edit', () => {
	const zoom = op('lens', 'scene', {
		action: 'set',
		field: 'camera-fov',
		value: { type: 'number', value: 18 }
	});
	assert.deepEqual(review([zoom], { scope: 'revise-shot' }).changes, [
		{
			kind: 'set',
			at: { handle: capture.settings, fields: ['camera', 'fov'] },
			value: { kind: 'float', value: 18 }
		}
	]);
	assert.throws(
		() =>
			review(
				[
					op('sky', 'scene', {
						action: 'set',
						field: 'background-enabled',
						value: { type: 'enabled', value: false }
					})
				],
				{ scope: 'revise-shot' }
			),
		/only changes shot or camera fields/
	);
});
