# Harbor Authority — Findings

App-level deficiencies: bugs, missing features and gaps in *this* codebase.
Engine deficiencies are in `../domecs/doc/FINDINGS_harbor.md`.

## Open

### Not verified

- **No play-testing by a person.** The balance is tuned against the deputy
  harbour master (`src/sim/pilot.ts`, `test/balance.test.ts`), which reaches
  the milestones on about days 1, 2, 14 and 40 and never goes overdrawn. That
  shows the career is winnable and not degenerate; it says nothing about
  whether it is fun, or whether a person finds it too easy once capacity runs
  ahead of demand (the deputy's reputation sits at 100 for most of the late
  game).
- **Looked at in headless Chromium only**, with software rendering, at
  1600×960. Frame rates on a real GPU are not measured — the 3–4 ms of script
  per 64× frame at hub size is, the browser's own paint is not. Firefox and
  Safari are untried. The narrow-screen layout (below 1040 px) stacks the
  columns and has not been used on a phone.
- **The browser check is not part of `npm test`.** `npm run e2e` drives the
  built game in headless Chromium through 28 checks (buttons, refusals, berth
  promises, hotkeys, tooltips, the outlook, save and reload, the deputy, a new
  hub port at 64×). It needs a Chromium that `playwright-core` can find, so it
  is a separate script and the Pages workflow does not run it — nor does the
  workflow run the unit tests; it only builds.

### Known limits

- **Saving a hub-size port hitches for about 90 ms.** 36 ms of that is the
  engine's `snapshot()` and cannot be moved off the main thread from here
  (engine ledger O-9); the rest is packing and `JSON.stringify`, which could
  go to a worker. The shell autosaves once a minute and when the tab is
  hidden, so it is rare, and at career size a save is about a millisecond.
- **Starting an outlook at hub size hitches three times** (one `restore()`
  per branch, about 80 ms each). A worker would cure it; the branch code is
  already DOM-free.
- **One autosave and one manual slot.** No named saves, no export or import.
  Saves from the 0.1 build are ignored (new storage prefix), not migrated.
- **Hotkeys are read from the DOM, not `@domecs/input`**, because of engine
  finding H-1 (a quick tap is dropped). Go back to the plugin when that is
  fixed.
- **The step rate is 16 Hz, not the exemplar's 15**, because of engine
  finding H-16. All durations are written in port minutes, so changing it
  back is one constant.
- **The first two milestones can be reached without touching anything.** The
  starting port copes with stage-0 traffic by itself. Arguably fine as a
  gentle start; the third milestone needs berths, which need decisions.
- **The gate is abstract.** Trucks and trains are counted, not drawn, and the
  sheds on the backdrop are scenery: they do not show how full the real ones
  are (the Port tab does).
- **The deputy can repeat itself** ("lay off idle hands" twice in a row) when
  the player's hiring and its own idea of the right headcount disagree.
- **Sandbox switches have no UI.** `Port.calm`, `Port.arrivals` and
  `Port.arrivalScale` are world state that only tests and the console set.
- **Accessibility is partial.** Controls are real buttons with labels and the
  game is playable from the keyboard through the panels, but stage entities
  are not focusable and their tooltips are pointer-only. Reduced-motion is
  honoured for the ambient animation, not for the crane.
- **No sound.**

## Resolved

- **Restore did not rehydrate the sim's closure ref arrays** (`src/sim.ts`,
  2026-06-10). `createHarbor` captured `shipIds`, `containerIds` and the rest
  at construction, so after a restore the cranes could not find their boxes
  and berths never cleared. Resolved 2026-11-25 by the rewrite: systems hold
  live queries and no ids, and relations are data on the owning component.
  `test/determinism.test.ts` restores a mid-play save into a fresh world with
  a different seed and compares strict hashes hour by hour for ten hours;
  `test/saves.test.ts` does the same through the storage layer.
- **Post-restore transient re-seat lived in the browser shell** (2026-06-10).
  Resolved 2026-11-25: the focus is a transient *resource*, which a restore
  leaves alone, and the stage tags are re-derived every rendered frame by a
  plugin, so there is nothing to re-seat.
- **Entities were never despawned** (found and fixed 2026-11-25). The first
  sim kept every departed ship and delivered container for ever, so the world
  and every save grew without bound. Ships are now despawned when they clear
  the berth and containers when they pass the gate; the soak tests run five
  port days and check the books balance.
- **Ships could be sent to, or stranded at, a berth with no crane** (found by
  the soak test and fixed 2026-11-25). The dispatcher now skips a berth with
  nothing on its rails, and the last crane cannot be moved away from a ship.
- **Standing orders made the outcome depend on the frame rate** (found and
  fixed 2026-11-25; engine finding H-17). They were rules that emitted a
  command; they are now rules that write a field, acted on in the fixed
  phase.
