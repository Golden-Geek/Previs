# Previs 0.1.0

This development preview supports manual blocking and timed directions. Install [the archive](dist/Previs-0.1.0.golden-extension) in Manage Extensions on a host with `mapgyver.media.source@1.4` and `golden.video.triangles@1`. The renderer uses the media resolution.

![Example scene rendered with the four primitives](assets/primitives.jpg)

## Try a shot

1. Create a Previs media. Open its Sequence Editor from the media row. Double-click the cue bar and select the new cue. Write Scene, Animation and Camera directions in the Inspector. Mark a hard change of shot with Camera cut.
2. Open the 3D Editor from the same row. Select the subject or the camera. Adjust the transform or edit Media Parameters. Add more object rows with unique IDs. Shape values 0 through 3 select box, sphere, cylinder and cone. Size gives the full dimensions in meters.
3. Edit the sky, floor, sun and grid. Render style 0 shades the scene, 1 uses flat colors and 2 draws wireframe. Use wire opacity to overlay edges on shaded or flat geometry.
4. Color starts enabled. Enable Depth separately in Channels, set the far distance above the near distance and invert if needed. The shader uses linear distance along the camera's forward axis. Configure any recording manually.

The timeline stores typed animation blocks, tracks and progress curves. Animated playback, automatic generation from the UI, cue-driven retiming of generated actions, regrouping and undoable replacement are still in development. Granularity and review settings store intent for that workflow. Editing directions does not send data anywhere.

## Development checks

Run from the repository root with the pinned Node version and installed workspace dependencies. The native check needs a built MapGyver executable and Golden's extension archive tool. Set `MAPGYVER_TEST_BINARY` and `GOLDEN_EXTENSION_ARCHIVE` to override the default debug binaries. Use a fresh directory per run.

```powershell
node --test extensions/previs/tests/generation.test.mjs
node extensions/previs/tests/native.mjs .local-previs-offline
node extensions/previs/tests/native.mjs .local-previs-replay --replay
node extensions/previs/tests/native.mjs .local-previs-plan google/gemma-4-12b-qat
node extensions/previs/tests/native.mjs .local-previs-review google/gemma-4-12b-qat --review
```

The first two native runs require no model. Replay uses a previously recorded Gemma response. The last two select a local model in an isolated profile using Golden Preferences and require LM Studio on loopback. The plan check sends synthetic timed directions only. The review check additionally sends a deliberately faulty proposal, package diagnostics and one JPEG from the synthetic Color channel. Each check records the exact archive and host hashes. No desktop capture is sent.

Golden validates the wire schema. The package checks references and intervals, then checks the result against the original cue snapshot. The test harness calls `materialize.ts` and `pose.ts` to build editable camera shots and object actions. It validates and replaces settings and layers through the [media operations](../../docs/reference/media-extensions.md#preparing-a-media-replacement), then checks undo, redo and reopening. These helpers still need to be connected to an explicit app action. See the [implementation record](../../docs/progress/previs.md#phase-4-evidence).
