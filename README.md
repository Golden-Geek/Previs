# Previs 0.29.0

Install [Previs 0.29.0](https://github.com/Golden-Geek/Previs/releases/tag/v0.29.0) with **Manage Extensions → Install from Git URL** using `https://github.com/Golden-Geek/Previs`. Use [MapGyver 2 beta 17](https://github.com/Golden-Geek/MapGyver2/releases/tag/1.0.0b17) or a later host with `mapgyver.media.source@1.19`, `golden.video.triangles@1.1` and Golden's separate `maxAuthoredNodes` budget. The renderer uses the media resolution. Generation uses [Golden's response selection](https://github.com/Golden-Geek/GoldenCore/blob/main/packages/golden-sdk/README.md#host-mediated-ai-generation). Custom JavaScript uses the [Golden script service](https://github.com/Golden-Geek/GoldenCore/blob/main/packages/golden-sdk/README.md#baking-generated-javascript).

Previs 0.28.0 passed installer qualification on seven desktop targets. [Installer verification](https://github.com/Golden-Geek/MapGyver2/blob/main/docs/progress/previs.md#23-december-2026--armv7-default-graphics-and-recording).

In **Manage Extensions**, activate the Previs revision that matches the project's saved settings schema. Only one revision of Previs is active at a time.

- **Previs 0.29.0** opens [Carriage-100kmh-optics.mapgyver](examples/Carriage-100kmh-optics.mapgyver), which uses settings schema 6 and animation clip schema 2.
- [Previs 0.28.0](https://github.com/Golden-Geek/Previs/releases/tag/v0.28.0) opens the schema 5 [Carriage-100kmh.mapgyver](examples/Carriage-100kmh.mapgyver).
- [Previs 0.11.1](dist/Previs-0.11.1.golden-extension) or [0.11.0](dist/Previs-0.11.0.golden-extension) opens the schema 1 [Carriage.mapgyver](examples/Carriage.mapgyver) and the [three editable review projects](https://github.com/Golden-Geek/MapGyver2/blob/main/docs/progress/evidence/previs-projects-2026-12-22.zip).

![Traveler approaching a glowing gate at sunrise](assets/traveler.jpg)

## Previs Scene candidate

The source 2 scene is an opt-in package with its own authored types. Build it with Node and the portable Golden author tool supplied by a host SDK that exposes media source major 2, minor 22.

```sh
node tools/pack-scene.mjs <path-to-extension-tool-cli.mjs> <path-to-sdk.json> <output.golden-extension>
```

Install the archive in a test profile and create **Previs Scene**. From the media row, open **Scene tools** to review and apply a transform, box or linked hinge. The hinge review includes a binding from **Hinge scale** under **Exposed controls** to the hinge's uniform scale. Either value can be edited. Use the **3D Editor** for attachments and the **Sequence Editor** for local motion. The renderer uses the media resolution and exposes Depth and Color channels.

Set the brief and any exact counts under **Media Parameters → Generation**, then choose **Generate with AI** on the media row. Describe required subjects, timing, motion limits and framing in the brief. Larger briefs can use an outline that you approve before generation proposes edits.

Review shows findings from the staged scene. It measures the selected output camera and subject bounds at cue boundaries and interior poses, with additional samples near framing and motion limits. Changes between samples can be missed. If a finding blocks Apply, **Request repair** reuses the captured brief and preserves the draft's declared requirements. **Auto-correct** can try up to two text repairs, and the best reviewed draft stays available.

After adding a box, use **Geometry → Shape** to choose a box, sphere, cylinder, cone, capsule, plane, rounded body or ring. Set the full dimensions in metres under **Surfaces**. Cylinders, cones and capsules use local Y as their axis. Planes and rings lie in local XZ. A plane with zero Y dimension is flat. Set **Corner radius** for rounded bodies and **Wall thickness** for rings under **Geometry**. A zero value selects a size-based default. Edit **Materials → Color** for paint. Copies can share the geometry and material while keeping their own dimensions and visibility.

Select two sibling pivots in the **3D Editor** and use **Sweep through pivots** to create a beam. Select up to nine pivots in order to build a sweep with a rectangular profile and rounded elbows. Each span starts at 0.18 m wide and thick in its parent's units. Edit the resulting parts and their surface dimensions individually, or move the new assembly root to carry them together.

To repeat a surface, select its transform first and then two to eight sibling pivots. **Repeat surface at pivots** places copies at those pivots, retaining the prototype's local rotation, scale and pivot. The instance group records the path and ordered members. Edit the copies' transforms and sizes directly, and edit their shared geometry or paint on the referenced records. **Add socket** accepts an owner transform or an existing socket record.

Open **Animate** from the media row, select one transform in the **3D Editor** and pause on the starting frame. **Hold local pose** keys position, rotation, pivot and uniform scale. **Translate X**, **Y** or **Z** moves one metre along that axis in the parent frame. **Rotate** adds 45° to the selected local rotation component and **Spin** adds 360°. The clip lasts one second or fits the remaining frames if the timeline ends sooner. Each property starts at its authored value or the preceding track endpoint. The tool reports overlaps on the same transform property during review. After applying, change the clip timing in the **Sequence Editor** and edit its endpoints and progress curve in the Inspector.

**Animate scale** increases uniform scale by 25%. **Oscillate** creates an eased cycle that turns 45° in each direction and returns to its starting orientation. For **Repeat rotation** or **Repeat scale**, select two to four independent transforms in order. Each gets two cycles on its own layer with evenly spaced phase offsets. Repeat scale cycles between 75% and 125% of the starting scale. Turns and phase offsets round to the nearest frame. The period is one second with a minimum of four frames. The sequence end trims any unfinished cycle.

For **Follow path**, select the moving transform first, then one to eight guide pivots in order. It travels from its starting pivot through the guides. **Follow and face path** also points local +Z along each span and changes heading at each turn. The tool converts authored guide positions into the mover's parent frame. A guide at the starting pivot can mark the start explicitly. **Orbit X**, **Y** or **Z** uses a second selected pivot as the center and makes a full turn around that parent-frame axis at the current axial offset. Its 16 editable chords stay within 2% of the orbit radius. These tools start with two seconds, with a minimum of one frame per segment. They fit the remaining timeline when there are enough frames for every segment. The baked motion continues to inherit movement from the mover's attachment parent.

Open **World** to review and apply **Clear environment**, **Studio environment** or **Exterior environment**. The resulting settings live under **Media Parameters → World**. Ground, grid and horizon have separate switches. Use **Ground** to set the plane height and color, **Grid** to set spacing in scene units, and **Fog** to set the distance density and tint. **Metres per scene unit** converts distances for camera clipping, Depth and fog. It defaults to 1 and accepts values from 0.001 to 1000. Coordinates, attachments and existing keys stay in scene units. **Use lighting** switches between the world light and the surface's unlit color. Enable **Cast shadows** to project shadows onto the ground from visible surfaces with **Casts shadow** enabled. These controls can render an environment before any objects have been added.

Under **Background**, choose **Texture** and point **Background image** at a Picture or another media output. The image fills the camera frame with a centered crop at its original proportions. Transparent pixels show the gradient colors. **Show background** and **Show horizon** work independently. Freeze Frame uses the same image and framing as the Color output.

Open **Frame** and choose **Focus on selection** to fit the visible bounds of the selected parts or assemblies at the paused playhead. It uses the output's aspect ratio and the camera's current direction and vertical field of view. **Safe margin** reserves space at the edges. **Screen offset** places the subject centre in the frame. Use **Keep fixed composition** to save the sampled Eye, Aim and physical focus distance in the output camera. Review the shot before applying. If the requested bounds cannot fit, the review reports a correction for the lens, world scale or selection.

Under **Output camera**, enable **Depth of field** to soften the Color output and its Freeze Frame. **Focus distance** measures metres along the camera's view axis and follows any authored focus track. **Defocus amount** sets the strength. The Depth channel and the free editing view stay sharp.

For a moving shot, pause at its start and select the assembly. **Follow with camera** tracks its bounds over the next second. **Orbit camera** turns around the selection on the world Y axis over two seconds. Both stop at the sequence end if it comes sooner. **Cut to selection** switches at the paused frame and holds that composition until the next camera clip. The resulting clips expose editable Eye, Aim, field of view and focus tracks in the **Sequence Editor**. Use an unattached output camera and a free camera interval for these tools.

The candidate uses package ID `studio.previs`. Keep the released package active in profiles that open the example projects below.

## Try a shot

1. Create a Previs media. Open its Sequence Editor from the media row. Double-click the cue bar and select the new cue. Write Scene, Animation and Camera directions in the Inspector. Mark a hard change of shot with Camera cut.
2. Open the 3D Editor from the same row. Press **+** beside the scene search field and choose a cube, sphere or another preset. Adjust the transform or edit the selected object in the Inspector. Use the [shape index](#procedural-models) for the Shape control. Size gives the full dimensions in meters.
3. Edit the sky, floor, sun and grid. Render style 0 shades the scene, 1 uses flat colors and 2 draws wireframe. Use wire opacity to overlay edges on shaded or flat geometry.
4. Color starts enabled. Enable Depth separately in Channels, set the far distance above the near distance and invert if needed. The shader uses linear distance along the camera's forward axis. Configure any recording manually.

### Editing the scene

After generation the 3D Editor sorts objects into Golden folders. Open **Set → Left** to find the left luggage rack in the carriage example, **Props → Luggage** for bags, or **Environment → Passing scenery** for the animated exterior. Click the arrow beside a folder to collapse it. Searching for an object ID like `left_rack` reveals the path even inside a collapsed branch. Clearing the search restores the previous view.

Preset additions open their destination automatically. Cubes and spheres go under **Props → Primitives** and light sources under **Lighting**. The starter sphere stays at the root until generation. Empty branches disappear from the outliner. Automatic placement uses shapes, repeated ID prefixes, English part names and procedural sets. Folders organize the view independently of the Group parameter used by timeline layers and focused mentions.

The outliner uses object IDs to label unnamed rows. Search for either the displayed name or the ID. Use the switch to the left of the object to disable it in the scene. The eye controls its editor gizmo. The trash button removes the object. You can remove every object and keep the camera, sky and floor. Press **+** to add an object to the empty scene. Undo restores removed objects and their motion. Avoid reusing a removed ID manually because its tracks stay in the timeline.

Open **Generate with AI → Revise scene** and describe the change. With the selection clear, the model can revise existing scene objects. The target picker follows the 3D Outliner. Check a folder to select its descendants, check individual objects, or mention an ID such as `@cube1`. Use **Clear selection** to return to whole-scene scope. Select a motion track to revise its endpoints. Review the proposed changes before applying them.

For a new take, open **Generate with AI** and check **Use current scene**. Expand the counts to see which IDs have been added, disabled or removed since the last applied generation. Try “Turn @cube1 into a brown suitcase at the same position. Keep the rest of the carriage.” Saving prompt settings and reopening the project preserve the comparison. Changing an ID counts as removing the old ID and adding a new one.

This option starts off. When enabled, it shares visible base poses, shape, group, color and relevant material or light controls with the provider. Disabled and removed objects contribute names only. It leaves out mesh vertices, animation keys and internal addresses. The review flags missing manual additions and returning disabled or removed IDs. Check the draft before applying. A model can still change objects, and full replacement drops disabled objects omitted from the result. Undo restores the previous version. Use **Revise scene** to update existing values and retain existing animations and disabled objects.

In the Sequence Editor, default cue labels pick up a short title from your directions. Double-click the label to give the cue a name you want to keep. Generation preserves custom names.

### Framing and focusing

Click **Preview output camera** in the 3D Editor to see the rendered shot. The Camera's **Field of View** sets the base angle in degrees.

Select an animation block in the Sequence Editor and open **Tracks** in the Inspector. Each track shows its target and property, for example **Camera · Field of View**. Double-click a row title to give it a custom name. **From** and **To** use numbers for scalar channels, color controls for colors, and vectors for transforms.

**Blend → Override** uses the authored endpoints. A block without a fade-out reaches **To** at its end and holds that value until the next block for the same property. During a fade or overlap, the timeline weights still apply. **Blend → Add** treats both endpoints as offsets from the base. For a base FOV of 45°, From 0 and To 10 end at 55°. Reopen an existing project with the updated package active to convert the saved endpoints and add the Blend control.

Open **Depth of Field** under Camera and enable it for the Color channel. Set **Focus Distance** in metres from the camera, or leave it at zero to follow the camera target. **Blur Amount** controls how soft objects in front of and behind that plane appear.

### Lighting a shot

In the 3D Editor press **+** and choose **Omni light**, **Spot light** or **Directional light**. Select the light in the outliner. Set **Base color** and **Light intensity** in the Inspector. Lower the environment sun intensity to see the new light more clearly. Use the switch beside the name to compare the shot with and without that light.

- An omni light shines in all directions from its position. Both omni and spot lights use inverse-square falloff with a smooth cutoff at **Light range (m)**.
- A spot light aims along local +Z. Set rotation to `[-90, 0, 0]` to aim straight down. **Spot cone (degrees)** is the full beam width. Increase **Spot edge** toward 1 to soften the boundary.
- A directional light shines along local +Z across the whole scene. Rotation controls direction. Position only moves its editor handle.

Try “Put a warm spotlight over the door and fade it up from 6 to 10 seconds.” For a focused edit, select the light or mention its ID. Use `@group:lights` to adjust the group. Generated actions can animate intensity (`power`), range (`reach`), `cone` and `softness`, plus the applicable transform and color channels. Scalar actions use `[value, 0, 0]` endpoints. Scripted lights also accept these scalar fields directly.

Lights illuminate shaded surfaces without drawing a visible emitter or changing Depth. Only the environment sun projects shadows. The Inspector shares one set of fields across objects. Settings that do not apply to a shape have no effect.

### Train carriage example

[Watch the preview](https://github.com/Golden-Geek/MapGyver2/blob/main/docs/progress/evidence/previs-speed-2026-12-22.mp4). Install the archive, then open [Carriage-100kmh-optics.mapgyver](examples/Carriage-100kmh-optics.mapgyver). This authored example uses the same timed brief as the live comparison. It is an empty vintage carriage at 1920 × 720 (8:3). The camera holds on the window wall for ten seconds, turns right through 90° in two seconds and holds the view of the end door through 18 seconds. The windows are gaps in the wall and the passing scenery has editable motion blocks.

Under **Media Parameters → Environment**, change **Background speed (km/h)**. The shot starts at 100 km/h, about 27.78 metres per second. Set it to 0 for stationary scenery. The change is local and works while paused. Speed sets the distance at the current playhead time, so changing it can shift which landmark is in view. Stretching a Passing block to twice its original duration halves its effective speed. Disabling it leaves the object at its anchor.

For generation, describe passing scenery in the scene or motion directions. Use **Passing scenery** tracks for landmarks and ordinary **Position** for independent paths. Previs warns if the detected request has no passing tracks. It leaves existing Position curves unchanged. In a structured action, use `channel: "passing"`, `from: [0,0,0]` and `to: [-80,0,0]` for an 80 m repeat toward negative X. In Custom JavaScript, `passing(id,-80)` creates that action for the full shot. The repeat interval is centered on X = 0. Set the object's starting X inside the interval and put the wrap points outside the camera view. Use different depths for near and far objects. The renderer moves the geometry relative to the 3D Editor anchor.

In **Media Parameters → Camera**, adjust **Camera shake** in degrees and **Shake speed** in cycles per second. The example uses 0.31° at 1.15 Hz. Set strength to zero for a steady view. New shots start steady. Each generated camera block carries a Shake timing track so seeks, retiming and the Color and Depth outputs use the same source time. Edit the Progress curve to vary the speed. The 3D Editor’s free view stays steady. Older shots without a timing track need one before shake will animate.

## Generate from the timeline

Choose a provider and model under **Preferences → AI Providers**. For local generation, start LM Studio's server and select an installed language model. Enter a scene description in the Direction folder or give at least one cue a direction. For example, describe a red ball on the left, ask it to move right by the next cue and mark a close-up at the second cue.

For short, structured requests, you can try **Preferences → AI Providers → LM Studio → Skip Reasoning**. This optional setting applies to all extensions using LM Studio. The model picker indicates whether the selected model supports it. For custom scripts, leave it off. In three Gemma 12B trials with reasoning disabled, the model failed to produce a valid mesh in time for visual review. Check framing and motion in the preview when comparing settings.

To track a subject, enter a short object ID such as `walker` in **Direction → Follow subject**. Name that ID in the directions if there are several subjects. Leave the field blank for free framing. At generation, Previs centers the camera on that object at cue, position and size boundaries and adjusts the distance for readability. Camera angles, cuts and field of view come from the shots. The result is a set of editable camera blocks. Motion between boundaries can drift, especially if a cue splits a move or you edit the subject afterwards. Check for foreground obstructions in the preview.

Select **Generate with AI** on the media row. **Frame Ratio** starts at the current resolution. The presets keep the width and round the height to whole pixels. For the carriage select **Custom** and enter 1920 × 720. Previs supplies framing, frame rate, duration, seed, camera settings and timed directions automatically.

In **What should be adjustable?**, list any controls you need. For example, enter “background speed, camera shake, seat color and luggage position”. Leave it blank if you have no specific requests. The model can provide additional controls. It uses existing parameters, named objects and animation tracks. A request for an unsupported control does not create a new parameter type.

**Save settings** writes the directions and size to the media together. Undo reverses this edit. Check the destination and inputs, then select **Generate**. Editing directions alone sends nothing. The first request uses text and structured data unless you attach and approve [visual references](#give-visual-directions).

The generation dialog shows elapsed time while the model works. After two similar requests in the session it can estimate the wait for that model and action. The estimate can vary with the complexity of the shot. During a revision the previous draft stays visible. Once a candidate passes validation, you can watch the frame count and preview as the app renders.

The app renders up to eight frames locally, including action samples and pairs around camera cuts. Select **Enlarge frames** to inspect the sheet. Check the motion direction, framing, layer names, block counts and warnings.

### Check and correct a draft

Previs checks each draft locally. Set **Auto-correct** before generating to let the app send the proposal and diagnostics back for up to five text-only corrections. It starts off. **Direction → Review rounds** can reduce the limit further. A clean report ends text correction. If the next attempt fails or leaves as many warnings, the previous valid proposal stays available. You still decide whether to apply it.

Use explicit camera cues such as “Turn right 90 degrees” at the start of the move and “FOV 41” at the end. Previs compares the camera heading across those cues and checks whether a cut actually changes the camera. “Move ball by the next cue” checks for a position change and a deadline. Use object IDs when several objects move.

Before accepting a repair or visual review, Previs compares the two drafts at the same sample frames. It checks the main subject for new clipping, occlusion and loss of visibility. It also checks previously satisfied cue deadlines, turns, cuts, lens settings, named subjects and explicit object counts. If a revision fails these checks, Previs keeps the earlier draft. It may still improve that draft locally as described below. Inspect the result before applying. Sampling can miss problems between frames, and the checks cannot judge every detail of the brief.

Previs checks each object's starting position against its first position block. A jump without a cut or explicit snap is flagged with the two frame numbers. Previs rejects a new jump introduced by a revision.

For a simple crossing, specify a single subject, left-to-right or right-to-left travel, a wide opening cue with the starting side and a move by the next cue, then a closer cut with the ending side and a stop. Previs can match the starting pose to the first block. If the model still omits motion after a text repair, Previs can add a position block and fit both views. If two attempts place the same single move entirely before its start cue, run it past the cut or return an invalid interval, Previs can fit it between the two cues. Give the subject a name and a clear start and end. The review identifies local adjustments. This recovery requires structured generation with scripts off, no reference pictures or existing scene edits, and a clean check of the adjusted result. Ambiguous moves still need your direction.

If a revision loses a correctly timed crossing, Previs can refit the earlier draft's wide view and closer cut while keeping the original motion. For a single editable block, include `Exactly one position action.` Previs checks the count and can join continuous generated segments between the two cues. It keeps existing timeline edits out of this repair. The result must pass the local checks. The review identifies any changes before you apply them.

Starting from a reference picture or sketch keeps these automatic local adjustments off throughout that generation. Previs remembers that you used a reference without forwarding the picture or caption on retries. **Review frames** can still send the approved contact sheet.

An explicit total such as `Exactly two objects.` counts visible scene objects after procedural groups expand. Lights are separate. For a single crossing, try `Only one red sphere named ruby moves from left to right. No other objects.` On a revision, Previs can remove unrequested static props from this new draft and lift a level path out of the floor. It moves the initial pose and both endpoints together. The review reports these changes before you apply them. It leaves ambiguous cases, existing scenes and reference-guided poses for review.

On a revision, Previs can reframe a simple wide shot locally when a single subject moves left to right or right to left. It checks the start and end of the move, fits the opening camera to the motion path and frame ratio, then checks the result again. This leaves the object, track and timing in place. The review identifies each local camera change.

For a **Close-up** or **Closer shot** cut, Previs compares the subject's estimated size in the frame immediately before and after the cut. In a crowd, name the subject in the camera direction, for example `Close-up of @ruby`. Previs warns when the estimated projected area grows by less than 50%. For a **Close-up**, it also warns when the estimated diameter stays below 20% of the shorter frame dimension. The edge checks for spheres, boxes, cones and cylinders account for object rotation and the frame ratio. The estimate uses depth, vertical FOV and object dimensions, so inspect the rendered frames for occlusion and silhouette changes.

On a revision, Previs can fit a final close-up to a single stationary subject while keeping the incoming lens and viewing direction. Automatic fitting aims to keep the object within 70% of the shorter frame dimension and checks the resulting shot again. Tracking, explicit camera constraints, reference pictures and more complex staging still need model or manual corrections.

Previs samples framing and sightlines for travelers, a tracked subject or a single moving object. It checks for subjects outside the shot, very small subjects, vertical cropping of travelers and obstructions by unrotated terrain or boxes. The measurements are approximate. Inspect the sheet for partial occlusion, other shapes and complex choreography. A world-only channel such as Sun or a camera-only Roll action with an undeclared target is routed to its sole destination and listed in the warnings. Conflicts with declared objects still require repair.

English directions naming a flock, grove, ridge or cloudbank help Previs check whether a group appeared. Ask to “animate the sun” to check for changes to the built-in light direction. These text checks can miss synonyms or misunderstand a request. They suggest corrections and leave the proposal editable.

For visual review of a structured scene, the model can return all camera shots and leave both object and action lists empty to reuse them. Previs checks the resulting scene again and shows any new framing before Apply.

- **Request repair** sends directions, the previous proposal and diagnostics without images.
- **Visual review** is off by default. To ask for visual feedback, enable **Direction → Visual review** before generating. Then select **Review frames** to send the displayed sheet as one JPEG along with the proposal and directions. Choose a vision-capable model for this step. The package supplies frame numbers and projected positions of moving objects. Review the revised sheet yourself. A model can miss mistakes.
- **Review rounds** limits both kinds of requests together. It defaults to two. Set it to zero for local preview only after generation. The dialog reports cumulative token use.
- **Review frames** normally sends only the displayed sheet. To let the model inspect its revisions as well, tick the checkbox showing the destination and maximum additional sheets before clicking **Review frames**. This permission applies only to that chain of revisions. An unchanged proposal stops the loop.
- **Apply changes** replaces the camera pose, objects and clip layers in one undo step. Directions, cues and render settings remain in place. **Cancel** discards the proposal.

Changing Visual review while a proposal is open invalidates the request. Close the dialog and generate again with the new setting. With sharing off, you can still enlarge frames, request text repairs and apply changes.

## Give visual directions

1. Open **Generate with AI**. Save any changes to the prompt fields and frame size. For a partial change, choose **Edit selection**.
2. Choose **Add references**. Import PNG, JPEG or WebP pictures or start a **New sketch** using the current frame ratio. You can combine up to eight images. Draw freehand or enter a short label before dragging a block or arrow. Each drawing has its own undo and redo.
3. Add a caption to describe what matters. Leave time empty for general art direction, or enter seconds to tie an image to a moment. For example, label a block “door” and caption the drawing “Frame the door here when the camera finishes turning” at 12 seconds. The preview includes block and arrow labels, ink colors and normalized coordinates in the caption by default. Uncheck **Include block and arrow labels, colors and coordinates in caption** to send the drawing without these extra details.
4. Choose **Done** and **Review & send**. Check the images, captions, times and selected model. Choose **Send with…** to approve this request. Use a vision-capable model. To stay text-only, choose **Back → Remove all**.

References stay local in the open dialog until approval and are discarded on close. The model receives rasterized JPEGs at up to 1024 pixels per side. The original filenames and metadata stay local. Automatic text corrections omit references. Reviewing rendered frames has its own approval. Arrows are visual guidance and the model can misinterpret them. Check the proposal before applying it.

### Draw on a camera frame

1. Pause playback and open **Generate with AI → Add references**. Use **Playhead**, pick a cue, or enter a zero-based frame number. **Freeze frame** renders the output camera locally. It leaves the playhead where it was.
2. Draw a **Move arrow** from the object. Its displacement moves the object's center in the camera plane. Adjust **Depth** to move closer or farther along the new viewing ray. Draw a **Scale box** around a box or sphere to fit it proportionally inside the drawn dimensions. Scaling keeps the center fixed.
3. Check **Target**, the proposed values and the dashed outline. Selection takes priority. If the mark has no unique match, choose an object yourself. For complex shapes you can move their anchor. Passing scenery and directional lights have no fixed screen target here.
4. Choose **Key at frame** for a correction on an active animation block. Leave it off to offset the base value and track endpoints. **Apply locally** uses the last mark and refreshes the picture. The app samples the edited frame again and checks the projected center and dimensions. Each local edit has its own Undo. These edits work without a configured model and remain in the project when you close the dialog.

To give the marks to a model instead, use **Done → Review & send**. You can omit camera and target details from the caption. The preview outline and internal IDs stay local. The approval screen shows the exact marked picture and text. In **Edit selection**, the drawing is a reference for the model. Return to the full prompt to apply local transforms.

## Edit a selection with AI

Select an object in the 3D Editor or a block in the Sequence Editor, then use **Generate with AI → Edit selection** on the media row. You can also start there with no selection. Filter the list, check the rows you want or type mentions. Checked rows and mentions are combined. Clear any rows you want to leave out.

- `Turn @ball green` changes the object's base color. Use `@"front panel"` for names containing spaces.
- `Set emission to 2 on @group:lamps` addresses every object in that group.
- `Change the end of @track:ball.Position to [3,1,0]` edits motion. If several blocks match, choose the rows by start time. Select tracks explicitly when an animation overrides a base value.

Check **Values shared** before **Suggest changes**. Only the request, selected rows and any approved references go to the configured model. Project identifiers stay local. Review the old and new values, then **Apply selection** or **Revise request**. Undo restores the whole edit. A stale proposal requires a fresh request.

You can adjust position, rotation, size, color, roughness, emission and motion endpoints. Existing manual key offsets still apply. Use the timeline for timing and the original procedural controls for clock, cycle and passing speed. Use full generation for new objects or a different scene structure.

## Procedural models

For a 12-second example, ask for a traveler in a red jacket walking across a mountain pass toward a glowing ring. Add a cue at 0 seconds for a wide tracking shot. At 4 seconds bring the sun up behind a ridge and have a flock fly overhead. At 8 seconds turn on **Camera cut** and ask for a closer view of the traveler and gate. [See the eight review frames](https://github.com/Golden-Geek/MapGyver2/blob/main/docs/progress/evidence/previs-traveler-2026-12-22.jpg).

| Shape | Model | Editing notes |
| --- | --- | --- |
| 0–3 | Box, sphere, cylinder, cone | Use **Size** to scale the three axes independently. |
| 4 | Ring | Its axis is Y. Rotate 90° around X for an upright hoop. |
| 5 | Terrain | Place the center half its height above the ground. **Variation** changes the ridgeline. |
| 6–8 | Pine, rock, cloud | Change **Variation** for different crowns, stone contours or cloud lobes. |
| 9 | Bird | Set length, height and wingspan. **Motion cycle** controls the wings. |
| 10 | Traveler | Try a size of 1.35 × 1.8 × 0.6 m with the center at y = 0.9 m. **Motion cycle** controls the gait. |
| 11 | Mesh | Edit individual vertices and triangle indices in the **Mesh** folder. |
| 12 | Omni light | Position, color, intensity and range. |
| 13 | Spot light | Position, rotation, color, intensity, range, beam width and edge softness. |
| 14 | Directional light | Rotation, color and intensity. |

A **flock** creates seven birds, a **grove** nine pines, a **cloudbank** five clouds and a **ridge** five hills. Describe one member’s size and the center of the group. The package uses the object ID and scene seed to place the members. The first member keeps the original ID. Every member gets its own editable row, with the original ID as its group. Changing the seed affects the next generation. The generation limit is 64 objects and 96 actions after expansion.

Give a traveler or bird a path with consecutive position actions. Previs adds motion cycle and heading tracks to the same block. Each leg eases to a stop at its endpoint. The heading follows the path unless the proposal includes a rotation action. Moving a cue retimes all the tracks. If you change the travel distance by hand, adjust the cycle endpoints too. A full walking stride covers 0.72 times the nominal height. A wing beat covers 1.6 times the wingspan.

## Custom objects and motion

With **Custom JavaScript** off, Previs asks for objects, cameras and actions only. The same three fields apply to references, repairs and visual reviews. Golden rejects extra response fields before they reach Previs. If the local model returns an invalid response, its optional text retry keeps the same format.

Turn on **Direction → Custom JavaScript** to let the model add parts and motion with a short script. This is off by default. Try asking for a folded red diamond kite with six vertices and eight triangular faces. Add a cue for takeoff, then a later cue for a closer view. Ask the model to use JavaScript to fly the kite between the cues. [Preview the test shot](https://github.com/Golden-Geek/MapGyver2/blob/main/docs/progress/evidence/previs-kite-2026-12-22.jpg).

The script has access to the seed, duration in seconds, frame rate and cue times. Golden runs the script twice in isolated runtimes and compares the results. Previs checks the additions against the structured scene. If a script times out, throws an error or refers to a missing vertex, use **Request repair** to send the previous proposal and diagnostics. Review the rendered result before applying. Only the original compact proposal goes back to the model for revision, along with diagnostics, directions and any explicitly requested visual feedback.

Three helpers work inside the sandbox. Each returns an ordinary record. The model can also write the records directly.

- `polygon(id, position, size, color, points, rotation)` accepts a convex outline of three to eight XY pairs or a side count. A regular polygon starts at the top. Four sides make a diamond.
- `mesh(id, position, size, color, vertices, faces, rotation)` uses XYZ vertices and zero-based triangle indices. Both shape helpers center the geometry and fit its longest axis into a unit cube before applying the object's size. Rotation defaults to zero.
- `move(id, start, end, from, to, channel)` creates an action in seconds. The default channel is `position`.

This example flies a triangular part between two cues.

```js
const [start, end] = input.cues;
const a = [-2, 1.5, 0], b = [2, 1.5, 0];
return {
  objects: [polygon('sail', a, [2, 2, 1], [1, .1, 0], 3)],
  actions: [move('sail', start, end, a, b)]
};
```

For a revision, the model can return `"="` in the script field to keep a previously baked script. Previs reruns the source in isolation and validates its output with the revised scene.

After Apply, select a mesh in **Objects**. Each part supports up to eight local vertices and eight triangle faces. Vertex coordinates range from −0.5 to 0.5 along each axis and scale with **Size**. Each face is a triple of vertex indices starting at zero. Repeat a vertex in a face to hide it. Split more complex models into parts. Each part has its own transform and material.

The script can also animate existing objects. Each timed segment becomes a block with editable endpoints and a **Progress** curve. Only the resulting objects and animation are saved. The script runs during generation. Review sampling, editing and playback use the baked values.

## Edit playback offline

Play or scrub the Sequence Editor after applying. Move a cue to stretch the adjacent shots and actions. Turn off **Follow Cues** on a block to keep its absolute timing. Drag a block edge to change its duration. Overlap blocks on the same property for a transition. Disable a block or layer to remove its contribution.

Edit a track's **From**, **To** and **Progress** curve to change the move. The default curve eases in and out. A finished track holds its last value until the next block. An explicit fade-out returns to the underlying pose. A track's target must match a unique object ID or the reserved name `camera` or `world`.

| Target | Properties |
| --- | --- |
| Object ID | Position, Rotation, Size, Color, Roughness, Emission, Cycle |
| `camera` | Eye, Target, Fov, Roll |
| `world` | Sky, Horizon, Floor, Grid, Sun, Tint, Intensity |

Use degrees for angles and linear RGB for color. Scalar properties read the first component. Drop the media into another Sequence to play it at the parent block's local time, including the source offset. This leaves the original playhead alone.

For a sunrise, animate **Sun** from a low direction toward the horizon to a higher direction, increase **Intensity**, and shift **Tint** from orange to pale yellow. Sky, horizon and floor colors can change independently. Projected shadows follow the animated meshes on the ground plane. They are excluded from Depth.

## Edit motion in 3D

Open **3D Editor** on the media row. Scrub or play the same timeline at the bottom of the viewport. Pause at the frame you want to edit. Select an object to highlight its blocks in the Sequence Editor, or select a block to work on its subject in 3D.

- **Offset** moves the whole path. Drag a handle to adjust the base pose and both ends of each matching move, including disabled blocks.
- Click **Offset** to switch to **Keyframe**. Drag a handle over an enabled move for that property. This creates a local correction with a key on each axis. Dragging again at that frame updates those keys. If there is no move for the handle, use Offset or add the track first. Use a frame at full weight for rotations.
- Select the block in the Sequence Editor to edit its X, Y and Z curves. Their timing follows the block when you move a cue or stretch the block. The original **From**, **To** and **Progress** remain editable.

## Regroup without generating again

Use the granularity controls above the layers in the Sequence Editor. They also appear in the Direction folder. The choices save with the media and work offline.

| Layer granularity | What appears |
| --- | --- |
| Combined | One animation layer |
| Camera and scene | A separate camera layer with the other objects together |
| Groups | Objects sharing a **Group** name on their 3D object rows appear together |
| Objects | One layer per animated target |

**Block granularity** combines actions across the whole animation, between shots marked by Camera cut, or between cues. **Actions** shows each source block. Simultaneous actions stack within the layer so you can select each one.

Click a grouped block to select its clips together. Drag to move all of them, resize to scale their timing, or use the enable control to toggle them together. A fade handle affects clips touching that edge. Undo reverses the gesture in one step.

Choose **Show source clips** or double-click a grouped block to edit an individual action. **Return to grouping** restores the saved view. The editor keeps the underlying tracks, curves and clip identities intact. A warning explains when a merge would hide conflicting states or a block crosses a grouping boundary. Resolve the difference in the source clips or leave them separate.

## Build from this repository

Use Node 26.5.0, a compatible built MapGyver host, and the [Golden extension author CLI](https://github.com/Golden-Geek/GoldenCore/tree/main/packages/golden-extension-tool) on PATH. From this checkout, export the SDK and pack the source.

```powershell
MapGyver.exe --export-extension-sdk ../host-sdk
golden_extension pack . --host ../host-sdk/sdk.json --out ../Previs-local.golden-extension
node --test "tests/{carriage,close-up,continuity,custom,folders,generation,library,lights,recorder,revision}.test.mjs"
```

### Independent Previs Scene providers

Previs Scene publishes recipe, motion and advisory check contracts. The [provider SDK guide](sdk/README.md) shows how to export the signatures from a packed Previs archive and build against a selected host SDK. The [hinged panel](tests/fixtures/providers/panel), [phase swing](tests/fixtures/providers/phase) and [frame margin](tests/fixtures/providers/margin) examples each build in their own package against that same archive.

### Recipe routing fixture checks

The [recipe fixtures](tests/fixtures/recipes) exercise two package-owned decisions. The mechanism kit implements `studio.previs.recipe@1` and publishes `lab.mechanisms.profile@1`. The sections package implements the latter. The test publisher uses the Previs package ID, so install the test archives only in a disposable profile.

Prepare the [Golden author tools](https://github.com/Golden-Geek/MapGyverExtensionSDK#author-locally), including `GOLDEN_EXTENSION_ARCHIVE` and `GOLDEN_EXTENSION_TEST`. Pass the CLI module, a host export and a new output directory.

```sh
node tests/recipes.mjs .golden-author/packages/golden-extension-tool/cli.mjs ../host-sdk/sdk.json ../recipe-packages
```

Each provider builds in a separate directory with its direct publisher's archive. The command exports both publisher SDKs, checks missing dependencies, and runs bounded QuickJS cases for the panel, section and plinth. The panel's width sets both the distance from the pin to the panel centre and the offset from the centre to the tip, each at half width. Only the pin has an angular track. The independent plinth package accepts the same request and returns a static square base with a socket on top.

## MapGyver integration checks

Run the checks below from the [MapGyver2 checkout](https://github.com/Golden-Geek/MapGyver2) with this repository checked out at `extensions/previs`. They use the MapGyver test harness.

The live checks below use LM Studio unless you explicitly select ChatGPT. Use **Preferences → AI Providers** to select a provider and model in the app. ChatGPT supports Model default, Low, Medium and High. LM Studio uses the model's sampling defaults unless **Custom sampling** is enabled. Its seed controls inference separately from the scene seed. **Retry invalid text once** allows one more local attempt after truncation or a malformed result. It never resends images. The timeout applies to each attempt.

To reproduce the account comparisons, use the commands below with a linked ChatGPT account. These send the synthetic directions and, when available, the rendered contact sheet and proposal for review. Each run uses a fresh project and preferences profile. Substitute `--chatgpt-medium` or `--chatgpt-high` for Low. For the other two comparisons use `gpt-6.1-terra --chatgpt-default` or `gpt-6-luna --chatgpt-default` as the model and effort. Choose a new output directory each time.

```powershell
node extensions/previs/tests/custom-live.mjs .local-sol-kite gpt-6.2-sol --chatgpt-low
node extensions/previs/tests/procedural.mjs .local-sol-traveler gpt-6.2-sol --chatgpt-low --follow
node extensions/previs/tests/carriage.mjs .local-sol-carriage gpt-6.2-sol --chatgpt-low
```

Run from the repository root with the pinned Node version and installed workspace dependencies. The native check needs a built MapGyver executable and Golden's extension archive tool. Set `MAPGYVER_TEST_BINARY` and `GOLDEN_EXTENSION_ARCHIVE` to override the default debug binaries. Use a fresh directory per run.

```powershell
node --test extensions/previs/tests/*.test.mjs
node extensions/previs/tests/carriage.mjs .local-previs-carriage
node extensions/previs/tests/carriage.mjs .local-previs-carriage-fixture --fixture
node extensions/previs/tests/carriage.mjs .local-previs-carriage-script --fixture --scripted
node extensions/previs/tests/carriage.mjs .local-previs-carriage-live google/gemma-4-26b-a4b-qat
node extensions/previs/tests/custom.mjs .local-previs-kite
node extensions/previs/tests/custom-live.mjs .local-previs-kite-live google/gemma-4-12b-qat
node extensions/previs/tests/procedural.mjs .local-previs-traveler
node extensions/previs/tests/procedural.mjs .local-previs-traveler-live google/gemma-4-12b-qat
node extensions/previs/tests/playback.mjs .local-previs-playback
node extensions/previs/tests/grouping.mjs .local-previs-grouping
node extensions/previs/tests/focus.mjs .local-previs-focus
node extensions/previs/tests/references.mjs .local-previs-references
node extensions/previs/tests/viewport.mjs .local-previs-viewport
node extensions/previs/tests/workbench.mjs .local-previs-dialog --progress
node extensions/previs/tests/workbench.mjs .local-previs-live google/gemma-4-12b-qat
node extensions/previs/tests/native.mjs .local-previs-offline
node extensions/previs/tests/native.mjs .local-previs-replay --replay
node extensions/previs/tests/native.mjs .local-previs-plan google/gemma-4-12b-qat
node extensions/previs/tests/native.mjs .local-previs-review google/gemma-4-12b-qat --review
```

The carriage check generates an editable reference project and measures the speed and parallax of two markers in rendered frames. It also checks pause, scrubbing, edits, undo and reopening. Use `--fixture` to send the full 64-object reference through Generate, visual review, a curve edit and reopen with a simulated provider. Add `--scripted` to generate the same tracks through the isolated `passing` helper. Append `--preview` to the offline command to also encode a 512 × 192, 30 fps MP4 with FFmpeg using the local review renderer. Append `--skip-reasoning` to the live command to compare the same brief. Inspect the frames even when all technical checks pass.

The custom check uses a simulated provider with the installed package and real QuickJS runtime. It covers invalid scripts, deterministic baking, visual review, playback and edits to mesh vertices and motion curves. The live variant sends synthetic directions and a rendered review sheet to the selected LM Studio model. It uses the model's usual settings. Append `--skip-reasoning` to compare with the same directions in a separate test profile.

The procedural check exercises the full generation dialog with a controlled model reply, then checks the applied motion against review frames. The live traveler test checks expanded groups, sun elevation and motion cycles. Inspect the contact sheet as well. Red pixels are only an approximate test of walker visibility. Its optional model argument runs a separate live test that sends the synthetic traveler directions and a rendered review sheet to LM Studio. Append `--follow` to either traveler command to track `walker`. Append `--skip-reasoning` to the live traveler command to test this preference. Use an optimized QuickJS build for large scenes.

The offline playback check compares staged frames with applied media and tests cue movement, curves, fades, nesting and reopening. The workbench checks drive the desktop dialog against a simulated service and a live local model respectively. The live workbench test opts into sending one synthetic contact sheet to LM Studio. The first two `native.mjs` runs require no model. Replay uses a previously recorded Gemma response. The last two runs select a local model in an isolated profile using Golden Preferences and require LM Studio on loopback. The plan check sends synthetic timed directions only. The review check additionally sends a deliberately faulty proposal, package diagnostics and one JPEG from the synthetic Color channel. Each check records the exact archive and host hashes. No desktop capture is sent.

Golden validates the wire schema. The package checks references and intervals, then checks the result against the original cue snapshot. The installed package runs `materialize.ts` and `pose.ts` in Golden’s QuickJS sandbox to build editable camera shots and object actions. The host validates the draft and applies it with the [media operations](https://github.com/Golden-Geek/MapGyver2/blob/main/docs/reference/media-extensions.md#preparing-a-media-replacement). The separate native harness also checks persistence and exercises a synthetic image request. See the [implementation record](https://github.com/Golden-Geek/MapGyver2/blob/main/docs/progress/previs.md#phase-4-evidence).

## Releases

Push a tag such as `v1.2.3` that matches the version declared by the extension. The [MapGyver Extension SDK workflow](https://github.com/Golden-Geek/MapGyverExtensionSDK) packs and validates one installable archive, then publishes it on the tagged [GitHub release](https://github.com/Golden-Geek/Previs/releases).

In MapGyver's Extension Manager, choose **Install from Git URL** and enter `https://github.com/Golden-Geek/Previs`. The manager checks for newer stable releases and lets you review an update before enabling it.
