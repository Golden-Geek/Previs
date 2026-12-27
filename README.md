# Previs Scene

**Previs - Scene** is a MapGyver extension for editable 3D assemblies, output cameras and timeline motion. It renders **Color** and **Depth** at the media resolution. Parts, materials, attachment links and animation remain editable in the saved project.

## Install and try a scene

Build the archive as described below, then choose **Manage Extensions → Install from File** and select it. Review its permissions before enabling it. This version requires `mapgyver.media.source` 2.23 and `golden.video.triangles` 1.2. Projects saved with an earlier Previs release use that release's authored schema. Open them with the matching release in a separate profile.

| Starter project | What to edit |
| --- | --- |
| [Hinged panel](examples/Hinged%20panel.mapgyver) | Open the **Sequence Editor** from the media row and scrub the hinge clip. In the **Previs Editor**, select the panel or handle to see how each follows its parent. |
| [Depth study](examples/Depth%20study.mapgyver) | Compare **Color** and **Depth**. Adjust **Metres per scene unit** under **Media Parameters → World** or enable **Depth of field** under **Output camera**. |

Create a fresh **Previs Scene** from **Add Media**. Use the **Previs Editor** and Inspector to select and edit parts. **Entities** hold local positions, rotations, pivots and scale. Child entities inherit their parent's transform and appear under that parent in the outliner. **Surfaces** link an entity to geometry and a material. Set full dimensions on the surface and paint under **Materials → Color**. Geometry and materials can be shared by multiple surfaces. Cylinders, cones and capsules use local Y as their axis. Planes and rings lie in local XZ. A zero corner radius or wall thickness selects a size-based default for the shapes that support it.

Use the **Sequence Editor** for local motion. Use **Media Parameters → World** for the background, ground, grid, horizon, lighting and fog. Set **Background type** to **Texture** and link a Picture or other media output to crop it into the camera frame. In **Output camera**, **Focus distance** is measured in metres and can follow an authored track. Depth of field applies to Color and its Freeze Frame. Depth and the free editing view stay sharp.

## Generate and review

Set the brief and any exact counts under **Media Parameters → Generation** and choose **Generate with AI** on the media row. Describe required parts, timing, motion limits and framing. For a larger brief, approve the outline before the planner proposes edits. Generation can use installed providers through the [Previs add-on SDK](sdk/README.md).

Review samples the output camera and subject bounds at cue boundaries and interior poses, with additional samples near framing and motion limits. Changes between samples can be missed. If a finding blocks Apply, **Request repair** reuses the captured brief and preserves the draft's declared requirements. **Auto-correct** can try up to two text repairs and retains the best reviewed draft. Applied edits are saved in the project and play independently of the model and providers.

## Build and verify

Use the portable Golden author tool and `sdk.json` exported by the target MapGyver host. Run the package builder with the Node version pinned by that host's workspace.

```sh
node tools/pack-scene.mjs <golden-cli.mjs> <host-sdk/sdk.json> Previs.golden-extension
node --test tests/*.test.mjs
node tests/scene-package.mjs <golden-cli.mjs> <host-sdk/sdk.json>
```

The builder derives the authored schema, program layout and shader bindings from the scene declarations. For independent providers, export the [publisher signatures and argument helper](sdk/README.md) from the packed archive.

From the [MapGyver checkout](https://github.com/Golden-Geek/MapGyver2), set `MAPGYVER_TEST_BINARY` and `MAPGYVER_TEST_PREVIS_ARCHIVE` to the host and archive to check. Run each command with a fresh output directory and FFmpeg on the path.

```sh
node extensions/previs/tests/portable.mjs <playback-output> --desktop
node extensions/previs/tests/recorder.mjs <recorder-output> --headless --smoke
```
