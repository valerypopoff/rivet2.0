# Full-text project search plan

Status: implemented and locally validated on 30 November 2026.

## Problem and scope

Project-wide search truncated each text field to 12,000 characters before
matching. Code, Code (legacy), and Object JSON templates therefore lost matches
near the end of large values. The same behavior was reproduced before and after
the earlier Subgraph-name search change.

Search should inspect complete configured text fields while keeping result
previews small. Existing field selection, case-insensitive matching, whole-query
preference, separate-word fallback, graph navigation, and Subgraph lookup
lifetimes remain authoritative. Execution, stored projects, and recordings do
not change.

## Completed work

- [x] Reproduce missing matches across the former cutoff and at the end of large
  values using the real Code, Code (legacy), and Object editor definitions.
- [x] Preserve complete string values in `serializeGraphSearchValue`. Retain the
  existing size, depth, entry-count, and cycle protections for structured values.
- [x] Reuse the memoized normalized index. Collect previews in source order with
  at most five 300-character excerpts, plus ellipses, without materializing every
  match range. Count all matching occurrences independently of preview limits.
- [x] Correct source offsets when lowercasing expands Unicode characters. Share
  the mapping between snippets and highlighting, with a same-length fast path
  and no full per-character mapping allocation.
- [x] Preserve result navigation and query/selection behavior in the existing
  headless shortcut suite, including a match after a long Unicode JSON value.

The implementation owners are
[`graphSearch.ts`](../../packages/app/src/hooks/graphSearch.ts) and
[`NavigationBar.tsx`](../../packages/app/src/components/NavigationBar.tsx).
The maintained behavior is documented in
[`editor-bridge.md`](editor-bridge.md#search-shortcut-behavior).

## Validation

The final review passed 45 focused App tests and all eight cases in
`hosted-editor-search-shortcuts.spec.ts`, including full-text matching and
correct Unicode highlighting. App TypeScript, focused lint, import-boundary,
test-style, and documentation-link checks passed. The existing concurrency and
timeout safeguards were unchanged. The desktop frontend and CLI builds also
passed before commit.

Repeat the focused checks with the repository's pinned Node and Yarn:

```sh
yarn workspace @valerypopoff/rivet-app run test:files src/hooks/graphSearch.test.ts src/hooks/subgraphSearch.test.ts src/state/graphBuilder.test.ts
yarn workspace @valerypopoff/rivet-app exec tsc --noEmit --incremental
yarn workspace @valerypopoff/rivet-app exec eslint src/hooks/graphSearch.ts src/hooks/graphSearch.test.ts src/components/NavigationBar.tsx
yarn check:file-tree
```

Run `yarn studio-server:ui:observe hosted-editor-search-shortcuts.spec.ts` with
`PLAYWRIGHT_HEADLESS=1`, `PLAYWRIGHT_SLOW_MO=0`, and `PLAYWRIGHT_BASE_URL` set to the
current frontend. Before committing, also run the desktop frontend and CLI
builds required by the local recurrence checklist.
