// Optional Windows LM Studio trial with synthetic prompts, a fresh profile and explicit visual review.
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { animatedScene } from './animated-scene.mjs';

const model = process.argv[3];
assert(model, 'Specify a local vision model from LM Studio');
const {
	ballScene,
	native,
	page,
	root,
	proof,
	post,
	verifyHost,
	refresh,
	set,
	child,
	children,
	node,
	seq,
	items,
	errors,
	seek,
	check
} = await animatedScene();
const dialog = page
	.locator('.gc-confirmation-dialog')
	.filter({ has: page.locator('#media-generation-title') });
const button = (name) => dialog.getByRole('button', { name, exact: true });
proof.model = model;
proof.rounds = [];
async function review(stage) {
	await button('Apply changes')
		.or(dialog.getByText('The scene needs corrections.', { exact: true }))
		.or(button('Close'))
		.first()
		.waitFor({ timeout: 240000 });
	const text = await dialog.innerText();
	proof.rounds.push({ stage, text });
	console.log(stage, text.slice(-540));
	if (await button('Apply changes').count()) {
		const url = await dialog
			.getByRole('img', { name: 'Draft frames in timeline order' })
			.getAttribute('src');
		await writeFile(path.join(root, stage + '.jpg'), Buffer.from(url.split(',')[1], 'base64'));
	}
	assert.equal(await button('Close').count(), 0, text);
}
try {
	await page.locator('.gc-dv-tab[data-content-panel-id="media-manager"]').click();
	const graph = await post('snapshot', { scope: 'wholeGraph' });
	const providers = graph.nodes.find((n) => n.decl_id === 'ai_providers');
	await refresh();
	await set(child(child(providers, 'lm_studio'), 'model'), { Str: model });
	const { ref, media } = await ballScene();
	const settings = () => child(child(node(media), 'parameters'), 'extension_settings');
	const direction = (k) => child(child(settings(), 'directions'), k);
	await set(direction('allow_script'), { Bool: true });
	// Reserve the last round for the image even after two text repairs.
	await set(direction('review_rounds'), { Int: 3 });
	await set(direction('visual_review'), { Bool: true });
	await set(direction('description'), {
		Str: 'Use JavaScript. One bright red kite. Top-level objects and actions empty. In script return one mesh (id kite, a diamond in XY made of two triangles, size [2,2,1]) and one position action from [-2,1.5,0] to [2,1.5,0] between 6 and 18 seconds. Wide camera [0,2,-7], then cut to [2,2,-4]. Keep it simple.'
	});
	await refresh();
	await page
		.locator(
			'section[data-panel-id="media-manager"] [data-tree-node-id="' + node(media).node_id + '"]'
		)
		.first()
		.getByRole('button', { name: 'Generate with AI', exact: true })
		.click();
	await button('Generate').click();
	await review('first');
	for (let i = 0; i < 2 && !(await button('Apply changes').count()); i++) {
		assert(await button('Request repair').count());
		await button('Request repair').click();
		await review('repair' + i);
	}
	assert(await button('Review frames').count());
	await button('Review frames').click();
	await review('review');
	const result = await dialog.innerText();
	assert.match(result, /Includes baked JavaScript/);
	assert.match(result, /The model (revised|returned)/);
	await button('Apply changes').click();
	await dialog.waitFor({ state: 'hidden', timeout: 30000 });
	await refresh();
	const actors = children(child(settings(), 'objects'));
	const kite = actors.find((a) => child(a, 'shape').data.param.value.Int === 11);
	assert(kite);
	const mesh = child(kite, 'mesh');
	proof.geometry = Object.fromEntries(
		children(mesh).map((n) => [n.decl_id, n.data.param.value.Vec3])
	);
	const layers = items(seq(ref), 'clips');
	proof.blockCounts = layers.map((l) => items(l, 'clip').length);
	assert(layers.length > 1);
	for (const frame of [360, 720, 1079, 1080]) {
		await seek(ref, frame);
		await check(ref, 'frame-' + frame, (v) => v.red > 120);
	}
	assert(proof.samples['frame-1079'].x - proof.samples['frame-360'].x > 36);
	await verifyHost();
	assert.deepEqual(errors, []);
	proof.cases = ['LM Studio', 'visual review', 'mesh', 'motion', 'camera cut'];
} finally {
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	await native.close();
}
