# Previs provider SDK

Export the SDK from the Previs archive you plan to target. Supply the `sdk.json` exported by the host that will install it. Run the exporter from the matching Previs checkout with the portable Golden author tool.

```sh
node tools/export-provider-sdk.mjs <golden-cli.mjs> <host-sdk/sdk.json> <Previs.golden-extension> <new-sdk-directory>
```

The export contains the publisher signatures, generated examples and `arguments.ts`. The helper checks typed arguments against a provider's static descriptor after Golden checks the wire shape. Use it with the handles in the approved request. It checks unique keys, units, defaults, ranges, choices and authorized reference types.

Declare `studio.previs` as a package dependency. Add a required capability for each contract you provide. Give each `provide` contribution a stable local ID, a handler and static `data`. Provide a short label and summary, capability keys, search terms, typed inputs, output types, attachment points, required context capabilities and estimated expansion. The host checks both input and output against the publisher's signatures. Estimate counts for discovery and budget negotiation. Previs measures the actual output before applying it.

```sh
node <golden-cli.mjs> test ./my-provider --host <host-sdk/sdk.json> --dependency <Previs.golden-extension>
node <golden-cli.mjs> pack ./my-provider --host <host-sdk/sdk.json> --dependency <Previs.golden-extension> --out MyProvider.golden-extension
```

- **`studio.previs.recipe@1`** builds a local fragment from the seed, typed arguments, attachment frame, sockets, detail and remaining budget. The root identifies an entity in `rows`. Positions, pivots, dimensions and bounds use metres. XYZ rotations use degrees, applied X then Y then Z. For an assembly placed at the requested frame, set the root pose from `attachment` and use parent-local poses below it. Track endpoints use seconds. Use local keys for all returned references. A rebuild control names one descriptor argument. Use `tracks` for local motion on members of this fragment.
- **`studio.previs.motion@1`** returns tracks on approved target handles and properties. Each track uses an interval inside the requested interval, keys in increasing order and an explicit blend. Positions and pivots use metre vectors, rotation uses an XYZ degree vector and scale uses a scalar. `phase` is a fraction of a cycle. Align authored timing to the supplied frame rate.
- **`studio.previs.check@1`** returns advisory diagnostics from the supplied camera and bound samples. Report a stable code, severity, concise message, approved targets and any measured metrics. A diagnostic can also identify the interval and a suggested adjustment. The camera lens uses vertical FOV in degrees. Positions and bounds use scene units. Use `metersPerUnit` for physical measurements.

Treat descriptor text as display data. Limit outputs to the approved scope and charge the actual expansion against `remaining`. Golden enforces the declared wire and byte limits. The caller validates local links, track conflicts, bounds and project changes before a review is applied.

On a desktop host that exposes media source 2 minor 19, open **Scene tools → Compose with providers**. Choose recipe, motion, and check providers and review their proposed edits. Checks inspect the staged scene and appear as advisory findings. If a selected provider changes or is disabled during review, start a new review before applying the draft.

Recipes that publish or explicitly require a child decision can declare its named slot with Golden's composite binding. The picker offers the slot's checked child options on hosts that expose stable child choices. Use the selected scoped handle at invocation. With no selection, use the recipe's documented local baseline. A saved explicit choice must be resolved again when rebuilding. The saved choice carries no call authority.

Motion contract minor 1 adds an optional `joint` to an approved motion target. Require minor 1 and list `joint` in the contribution's required context to animate the declared joints of the selected assembly. Each supplied target is the joint's controlled entity. The joint describes its local rotation axis and minimum and maximum travel in degrees. Keep the emitted track within that range.
