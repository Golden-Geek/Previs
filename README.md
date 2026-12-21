# Previs 0.2.0

This development preview supports manual blocking and scene generation from timed directions. Install [the archive](dist/Previs-0.2.0.golden-extension) in Manage Extensions on a host with `mapgyver.media.source@1.5` and `golden.video.triangles@1`. The renderer uses the media resolution.

![Example scene rendered with the four primitives](assets/primitives.jpg)

## Try a shot

1. Create a Previs media. Open its Sequence Editor from the media row. Double-click the cue bar and select the new cue. Write Scene, Animation and Camera directions in the Inspector. Mark a hard change of shot with Camera cut.
2. Open the 3D Editor from the same row. Select the subject or the camera. Adjust the transform or edit Media Parameters. Add more object rows with unique IDs. Shape values 0 through 3 select box, sphere, cylinder and cone. Size gives the full dimensions in meters.
3. Edit the sky, floor, sun and grid. Render style 0 shades the scene, 1 uses flat colors and 2 draws wireframe. Use wire opacity to overlay edges on shaded or flat geometry.
4. Color starts enabled. Enable Depth separately in Channels, set the far distance above the near distance and invert if needed. The shader uses linear distance along the camera's forward axis. Configure any recording manually.

## Generate from the timeline

Choose a provider and model under **Preferences → AI Providers**. For local generation, start LM Studio's server and select an installed language model. Enter a scene description in the Direction folder or give at least one cue a direction. For example, describe a red ball on the left, ask it to move right by the next cue and mark a close-up at the second cue.

Select **Generate with AI** on the media row. Check the destination and inputs, then select **Generate**. Editing directions alone sends nothing. This action sends text and structured data only. **Request repair** returns the previous proposal and diagnostics to the same model. Review rounds limits the number of repairs. Compare layer names, block counts, warnings and total token use, then **Apply changes** or **Cancel**. Applying replaces the camera, objects and clip layers in one undo step. Directions, cues and render settings remain in place.

This version renders the opening pose. It stores typed camera and object blocks with tracks and progress curves. Animated playback, cue retiming of generated motion, grouping controls and visual review of staged frames are in development. Granularity settings currently store intent.

## Development checks

Run from the repository root with the pinned Node version and installed workspace dependencies. The native check needs a built MapGyver executable and Golden's extension archive tool. Set `MAPGYVER_TEST_BINARY` and `GOLDEN_EXTENSION_ARCHIVE` to override the default debug binaries. Use a fresh directory per run.

```powershell
node --test extensions/previs/tests/generation.test.mjs
node extensions/previs/tests/workbench.mjs .local-previs-dialog
node extensions/previs/tests/workbench.mjs .local-previs-live google/gemma-4-12b-qat
node extensions/previs/tests/native.mjs .local-previs-offline
node extensions/previs/tests/native.mjs .local-previs-replay --replay
node extensions/previs/tests/native.mjs .local-previs-plan google/gemma-4-12b-qat
node extensions/previs/tests/native.mjs .local-previs-review google/gemma-4-12b-qat --review
```

The workbench checks drive the desktop dialog against a simulated service and a live local model respectively. The first two `native.mjs` runs require no model. Replay uses a previously recorded Gemma response. The last two runs select a local model in an isolated profile using Golden Preferences and require LM Studio on loopback. The plan check sends synthetic timed directions only. The review check additionally sends a deliberately faulty proposal, package diagnostics and one JPEG from the synthetic Color channel. Each check records the exact archive and host hashes. No desktop capture is sent.

Golden validates the wire schema. The package checks references and intervals, then checks the result against the original cue snapshot. The installed package runs `materialize.ts` and `pose.ts` in Golden’s QuickJS sandbox to build editable camera shots and object actions. The host validates the draft and applies it with the [media operations](../../docs/reference/media-extensions.md#preparing-a-media-replacement). The separate native harness also checks persistence and exercises a synthetic image request. See the [implementation record](../../docs/progress/previs.md#phase-4-evidence).
