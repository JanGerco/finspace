## What this changes

<!-- One paragraph. What it does, and why — not a file list; the diff has that. -->

## Verification

- [ ] `npm run check` passes (typecheck + tests)
- [ ] `npm run build` succeeds
- [ ] Ran it — describe what you actually saw, not what should happen

## Invariants

- [ ] No secret is stored, and no `safeStorage` import was added
- [ ] The agent gained no built-in tools
- [ ] Layout logic still lives only in `src/shared/workspace/`
- [ ] Nothing here places, signs or implies an order
- [ ] No network call from the renderer

## Docs

- [ ] `docs/ARCHITECTURE.md` updated if the architecture moved
- [ ] `docs/KNOWN-ISSUES.md` updated if this fixes or introduces a known issue

## Notes for the reviewer

<!-- Anything deliberately left undone, and anything you are unsure about. -->
