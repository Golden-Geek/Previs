import { collectionRows } from './rows.mjs';
// Optional Windows trial with synthetic prompts, a fresh profile and explicit visual review.
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { timer, inspectMotion } from './live-metrics.mjs';
import { accountEffort, animatedScene, selectModel } from './animated-scene.mjs';

const model = process.argv[3];
const skipReasoning = process.argv.includes('--skip-reasoning');
assert(model, 'Specify a vision model ID');
const scene = await animatedScene(!!accountEffort());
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
} = scene;
const clock = timer(proof);
const dialog = page
	.locator('.gc-confirmation-dialog')
	.filter({ has: page.locator('#media-generation-title') });
const button = (name) => dialog.getByRole('button', { name, exact: true });
proof.model = model;
proof.rounds = [];
proof.skipReasoning = skipReasoning;
async function review(stage) {
	await button('Apply changes')
		.or(dialog.getByText('The scene needs corrections.', { exact: true }))
		.or(button('Close'))
		.first()
		.waitFor({ timeout: 240000 });
	const text = await dialog.innerText();
	clock.stop(stage, text);
	const usage = /(\d+) input tokens\s*·\s*(\d+) output tokens/.exec(text);
	proof.rounds.push({
		stage,
		text,
		...(usage && { inputTokens: Number(usage[1]), outputTokens: Number(usage[2]) })
	});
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
	assert.equal(child(providers, 'provider').data.param.value.Enum, 'lm_studio');
	const local = child(providers, 'lm_studio');
	await selectModel(scene, providers, model);
	if (skipReasoning) await set(child(local, 'skip_reasoning'), { Bool: true });
	const { ref, media } = await ballScene();
	const settings = () => child(child(node(media), 'parameters'), 'extension_settings');
	const direction = (k) => child(child(settings(), 'directions'), k);
	await set(direction('allow_script'), { Bool: true });
	proof.reviewLimit = direction('review_rounds').data.param.value.Int;
	assert.equal(proof.reviewLimit, 2);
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
	await clock.click(button('Generate'));
	await review('first');
	for (let i = 0; i < proof.reviewLimit - 1 && !(await button('Apply changes').count()); i++) {
		assert(await button('Request repair').count());
		await clock.click(button('Request repair'));
		await review('repair' + i);
	}
	assert(await button('Review frames').count());
	await clock.click(button('Review frames'));
	await review('review');
	const result = await dialog.innerText();
	assert.match(result, /Includes baked JavaScript/);
	assert.match(result, /The proposal (changed during review|is unchanged)/);
	await button('Apply changes').click();
	await dialog.waitFor({ state: 'hidden', timeout: 30000 });
	await refresh();
	assert((await post('project-save', { path: path.join(root, 'Kite.mapgyver') })).ok);
	proof.authored = await inspectMotion(scene, ref);
	const actors = collectionRows(children, child(settings(), 'objects'));
	const kite = actors.find((a) => child(a, 'shape').data.param.value.Int === 11);
	assert(kite);
	proof.kite = {
		id: child(kite, 'key').data.param.value.Str,
		size: child(kite, 'size').data.param.value.Vec3,
		actorCount: actors.length
	};
	const mesh = child(kite, 'mesh');
	proof.geometry = Object.fromEntries(
		children(mesh).map((n) => [n.decl_id, n.data.param.value.Vec3])
	);
	const faces = Object.entries(proof.geometry)
		.filter(([id, face]) => id.startsWith('face_') && new Set(face).size === 3)
		.map(([, face]) => face);
	assert.equal(faces.length, 2, 'Expected two active triangles');
	const vertices = [...new Set(faces.flat())].map((i) => proof.geometry['vertex_' + i]);
	assert.equal(vertices.length, 4);
	for (const [u, v] of [
		[0, 0.5],
		[0.5, 0],
		[0, -0.5],
		[-0.5, 0]
	]) {
		assert(
			vertices.some(([x, y, z]) => Math.hypot(x - u, y - v, z) < 0.06),
			'Expected a diamond in XY'
		);
	}
	const [a, b] = faces[0]
		.filter((i) => faces[1].includes(i))
		.map((i) => proof.geometry['vertex_' + i]);
	assert(Math.hypot(a[0] + b[0], a[1] + b[1]) < 0.12, 'Expected a shared diagonal');
	const layers = items(seq(ref), 'clips');
	proof.blockCounts = layers.map((l) => items(l, 'clip').length);
	assert(layers.length > 1);
	for (const frame of [0, 359, 360, 720, 1079, 1080]) {
		await seek(ref, frame);
		let attempts = 0;
		await check(ref, 'frame-' + frame, (v) => ++attempts >= 3 && v.red > 120);
	}
	const sample = (frame) => proof.samples['frame-' + frame];
	assert(
		Math.hypot(sample(359).x - sample(360).x, sample(359).y - sample(360).y) < 1.5,
		'Jump at motion start'
	);
	assert(sample(1079).x - sample(360).x > 36);
	assert(sample(720).x > sample(360).x && sample(720).x < sample(1079).x);
	assert(sample(1080).red > sample(1079).red * 1.3, 'Expected a closer shot after the cut');
	assert(proof.rounds.at(-1).outputTokens > 0);
	await verifyHost();
	assert.deepEqual(errors, []);
	proof.cases = [proof.provider || 'LM Studio', 'visual review', 'mesh', 'motion', 'camera cut'];
} finally {
	await writeFile(path.join(root, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
	await native.close();
}
