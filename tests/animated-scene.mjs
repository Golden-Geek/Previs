// Run from the repository root with a fresh evidence directory. No model or network required.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openInstalledMedia } from '../../../apps/mapgyver/tests/browser/installed-media.mjs';
export function accountEffort() {
	const options = process.argv.slice(3).filter((arg) => arg.startsWith('--chatgpt-'));
	if (!options.length) return null;
	assert.equal(options.length, 1, 'Choose one ChatGPT effort');
	const effort = options[0].slice('--chatgpt-'.length);
	assert(['default', 'low', 'medium', 'high'].includes(effort), 'Invalid ChatGPT effort');
	assert(!process.argv.includes('--skip-reasoning'));
	return effort;
}

export async function animatedScene(linkedAccount = false, extras = []) {
	const {
		native,
		root,
		proof,
		errors,
		session,
		post,
		intent,
		set,
		refresh,
		node,
		children,
		child,
		verifyHost
	} = await openInstalledMedia(
		[
			{
				name: 'previs',
				directory: 'extensions/previs',
				archive: process.env.MAPGYVER_TEST_PREVIS_ARCHIVE
			},
			{ name: 'fold' },
			...extras
		],
		{ linkedAccount }
	);
	const { page, base } = native;
	const operation = (operation, payload) =>
		intent({ kind: 'invokeAppOperation', namespace: 'mapgyver.media', operation, payload });
	const edit = (payload) => operation('edit', payload);
	const items = (n, type) => children(n).filter((c) => c.node_type === 'golden.timeline.' + type);
	const seq = ({ media }) => items(node(media), 'sequence')[0];
	const seek = (ref, frame) => set(child(seq(ref), 'position_ms'), { Float: (frame * 1000) / 60 });
	const enabled = (n, enabled) =>
		intent({ kind: 'patchMeta', node: n.node_id, patch: { enabled } });
	const undo = () => intent({ kind: 'undo' });
	async function create(name) {
		const { reference } = await edit({
			kind: 'CreateMediaByType',
			media_type: 'blueprint::extensions::studio.' + name + ':source',
			label: name
		});
		await edit({
			kind: 'ConfigureMediaResolution',
			media: reference.media,
			size: { kind: 'Fixed', extent: { width: 640, height: 360 } }
		});
		await refresh();
		return reference;
	}
	let token;
	proof.samples = {};
	const measure = (jpeg) =>
		page.evaluate(async (data) => {
			const image = await createImageBitmap(
				new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })
			);
			const canvas = document.createElement('canvas');
			canvas.width = 320;
			canvas.height = 180;
			const ctx = canvas.getContext('2d');
			ctx.drawImage(image, 0, 0, 320, 180);
			image.close();
			const p = ctx.getImageData(0, 0, 320, 180).data;
			let red = 0,
				sum = 0,
				vertical = 0;
			for (let i = 0; i < p.length; i += 4)
				if (p[i] > 80 && p[i] > 1.8 * p[i + 1] && p[i] > 1.8 * p[i + 2]) {
					sum += (i / 4) % 320;
					vertical += Math.floor(i / (320 * 4));
					red++;
				}
			const mid = (90 * 320 + 160) * 4;
			return {
				y: red ? Number((vertical / red).toFixed(2)) : null,
				x: red ? Number((sum / red).toFixed(2)) : null,
				red,
				floor: p[(150 * 320 + 88) * 4],
				rgb: [...p.slice(mid, mid + 3)]
			};
		}, jpeg);
	async function check(reference, label, match) {
		const deadline = Date.now() + 9000;
		let last;
		await delay(150);
		do {
			const response = await fetch(base + '/api/ui/browser-preview', {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
				body: JSON.stringify({
					source: JSON.stringify({ kind: 'Channel', reference }),
					quality: 'high',
					refresh: true
				}),
				signal: AbortSignal.timeout(6000)
			});
			assert(response.ok, 'Preview request failed ' + response.status);
			if (response.status === 200) {
				const bytes = Buffer.from(await response.arrayBuffer());
				last = await measure(bytes.toString('base64'));
				if (match(last)) {
					proof.samples[label] = last;
					console.log(label, last);
					await writeFile(path.join(root, label + '.jpg'), bytes);
					return last;
				}
			}
			await delay(120);
		} while (Date.now() < deadline);
		throw Error(label + ' ' + JSON.stringify(last));
	}

	async function ballScene() {
		const ref = await create('previs');
		const { media } = ref;
		const settings = child(child(node(media), 'parameters'), 'extension_settings');
		await set(child(child(settings, 'directions'), 'description'), {
			Str: 'Move the red ball, then cut closer.'
		});
		const cues = () => items(child(seq(ref), 'cues'), 'cue');
		let cut;
		for (const t of [18, 6]) {
			const before = cues().map((n) => n.uuid);
			await intent({
				kind: 'createUserItem',
				parent: child(seq(ref), 'cues').node_id,
				node_type: 'golden.timeline.cue',
				initial_params: []
			});
			await refresh();
			const cue = cues().find((c) => !before.includes(c.uuid));
			await set(child(cue, 'time_ms'), { Float: t * 1000 });
			const fields = child(cue, 'extension_settings');
			await set(child(fields, 'cut'), { Bool: t === 18 });
			await set(child(fields, 'motion'), { Str: t === 6 ? 'Move across' : 'Stop' });
			if (t === 18) cut = cue.uuid;
		}
		await refresh();
		const { guard, input } = await operation('mediaGenerationInputs', { media });
		assert.equal(input.fps, 60);
		const proposal = {
			objects: [
				{
					id: 'ball',
					shape: 'sphere',
					position: [-1, 1, 0],
					rotation: [0, 0, 0],
					size: [2, 2, 2],
					color: [1, 0, 0]
				}
			],
			cameras: [
				{ cue: 0, eye: [0, 2, -8], target: [0, 1, 0], fov: 55 },
				{ cue: 1, eye: [0, 2, -5], target: [0, 1, 0], fov: 55 }
			],
			actions: [
				{ target: 'ball', channel: 'position', start: 6, end: 18, from: [-1, 1, 0], to: [1, 1, 0] },
				{
					target: 'ball',
					channel: 'size',
					start: 12,
					end: 18,
					from: [2, 2, 2],
					to: [2.4, 2.4, 2.4]
				}
			]
		};

		return { ref, media, settings, cues, cut, guard, input, proposal };
	}
	token = await session();
	return {
		ballScene,
		native,
		root,
		proof,
		errors,
		post,
		intent,
		set,
		refresh,
		node,
		children,
		child,
		verifyHost,
		page,
		operation,
		edit,
		items,
		seq,
		seek,
		enabled,
		undo,
		create,
		check,
		measure
	};
}

export async function selectModel(scene, providers, model) {
	const { page, set, child, refresh, proof } = scene;
	const effort = accountEffort();
	if (!effort) {
		await set(child(child(providers, 'lm_studio'), 'model'), { Str: model });
		return;
	}
	const available = await page.evaluate(async () =>
		(
			await window.__TAURI_INTERNALS__.invoke('chatgpt_account', { request: { action: 'models' } })
		).models.map((m) => m.slug)
	);
	assert(available.includes(model), 'Selected ChatGPT model unavailable');
	const account = child(providers, 'chatgpt');
	await set(child(account, 'model'), { Str: model });
	await set(child(account, 'reasoning_effort'), { Enum: effort });
	await set(child(providers, 'provider'), { Enum: 'chatgpt' });
	await refresh();
	assert.equal(child(providers, 'provider').data.param.value.Enum, 'chatgpt');
	assert.equal(child(account, 'model').data.param.value.Str, model);
	assert.equal(child(account, 'reasoning_effort').data.param.value.Enum, effort);
	proof.provider = 'chatgpt';
	proof.effort = effort;
}
