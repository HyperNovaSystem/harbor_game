# Harbor Authority — Findings

App-level deficiencies (bugs, missing features, DX gaps in *this* codebase).
Engine deficiencies belong in the DOMECS root ledger (`../domecs/FINDINGS.md`).

## Open

- **Restore does not rehydrate the sim's closure ref arrays** (`src/sim.ts`).
  `createHarbor` captures `shipIds` / `containerIds` (and the other id arrays)
  at construction, and `findAboardContainer` / `findYardContainer` /
  `refreshVisibility` iterate those arrays rather than live queries. A boot
  restore of a mid-play autosave brings back ships/containers spawned *after*
  the initial boot (arrival-poisson, manual arrivals) as world entities — the
  live queries see them — but the closure arrays don't contain their ids, so:
  cranes can't find their aboard containers (`loadRemaining > 0` ships never
  finish unloading and their berth stays occupied), workers can't haul their
  yard containers, and they never appear in the focused-berth viewport.
  Fix direction: derive lookups from the live `world.query(Has(...))` results
  (or rebuild the id arrays after restore) instead of construction-time arrays.
  Surfaced 2026-06-10 while wiring the `@domecs/persist` autosave/restore path.

- **Post-restore transient re-seat lives in the browser shell** (`src/main.ts`
  `restoreAutosave()`). `world.restore()` drops transient components by design,
  so main.ts re-adds `Viewport` and emits `FocusBerthEvent` to rebuild the
  `Visible` sample. Works, but the sim arguably owns its own post-restore
  rehydration; pairs with the engine ledger's "post-restore transient-view
  rebuild" recipe gap. Revisit if a second restore call-site appears.
