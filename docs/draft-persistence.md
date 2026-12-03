# Draft Persistence

`createForm` can persist partially completed values to browser storage and restore them after a refresh. Enable it with the `draft` config:

```ts
import { createForm } from "final-form";

const form = createForm({
  initialValues: { name: "", phone: "", city: "" },
  onSubmit: async (values) => {
    await submitRegistration(values);
  },
  draft: {
    key: "registration:draft",
  },
});

form.subscribe(
  ({ draftStatus, draftGeneration, draftConflict }) => {
    // Render a saved/restored/conflict indicator.
  },
  {
    draftStatus: true,
    draftGeneration: true,
    draftConflict: true,
  },
);
```

When `storage` is omitted, the coordinator uses the global `localStorage`. When `eventTarget` is omitted, storage events are listened for on `window`. Custom storage and event targets can be injected for tests or non-browser runtimes.

## Form State

The following fields are exposed on [`FormState`](types/FormState):

- `draftStatus`: one of `idle`, `empty`, `restored`, `saved`, `conflict`, `cleared`, `corrupt`, or `error`.
- `draftGeneration`: the generation currently held by this form instance.
- `draftConflict`: `true` when a write was rejected because another instance advanced the generation.
- `draftRemoteGeneration`: the newer generation observed in storage.
- `draftSavedAt`: timestamp of the latest accepted draft write or tombstone.

A successful `submit()` and `reset()` write a tombstone record. The tombstone advances the shared generation so an older tab cannot overwrite the cleared state with its stale draft.

## Migration And Corrupt Data

Unversioned legacy data shaped as `{ [fieldName]: value }` is migrated to the current envelope. Missing `touched` data becomes `{}`; missing generation defaults to `1`.

If stored JSON cannot be parsed or migrated, the original raw value is copied to a key like `<key>.corrupt.<timestamp>.<instance-id>` before the form falls back to its configured initial values. The unreadable value is not silently discarded.

## Multiple Tabs

Each form instance keeps the generation it last observed. A draft write compares that generation with the current storage generation. The first accepted write advances the shared generation; a stale write is discarded and the form state becomes `conflict`. Local form values are not replaced automatically, so input already entered in the current tab remains visible while the conflict is reported.

The framework-agnostic primitives are also exported: `createDraftCoordinator`, `migrateDraftPayload`, `archiveCorruptDraft`, and `normalizeDraftTouched`.
