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
  1600×960 and 1280×760. Frame rates on a real GPU are not measured — the 3–4 ms of script
  per 64× frame at hub size is, the browser's own paint is not. Firefox and
  Safari are untried. The narrow-screen layout (below 1040 px) stacks the
  columns and has not been used on a phone.
- **The browser check is not part of `npm test`.** `npm run e2e` drives the
  built game in headless Chromium through 32 checks: buttons, refusals, berth
  promises, hotkeys, clicks at the speed of a hand and keyboard focus while
  the panel repaints at 64×, tooltips, the outlook, save and reload, the
  deputy, and a new hub port at 64×. It needs a Chromium that
  `playwright-core` can find, so it is a separate script. The Pages workflow
  runs neither it nor the unit tests; it only builds.

### Known limits

- **Saving a hub-size port hitches for about 90 ms.** 36 ms of that is the
  engine's `snapshot()` and cannot be moved off the main thread from here
  (engine ledger O-9); the rest is packing and `JSON.stringify`, which could
  go to a worker. The shell autosaves once a minute and when the tab is
  hidden, so it is rare, and at career size a save is about a millisecond.
- **Starting an outlook at hub size hitches three times** (one `restore()`
  per branch, about 80 ms each). A worker would cure it; the branch code is
  already DOM-free.
- **Panels change shape when the port does.** A ship coming alongside or a
  crane bought adds lines to the Berth tab, so a button can move while the
  pointer is on its way to it. The press itself is safe: nothing under the
  pointer changes until the click. Text that comes and goes on its own is kept
  out of wrapping paragraphs. Patching goes by position, so if a list gains
  an item above a focused button, the focus passes to its neighbour. Keys on
  list items would fix that.
- **One autosave and one manual slot.** No named saves, no export or import.
  Saves from the 0.1 build are ignored (new storage prefix), not migrated.
- **Hotkeys are read from the DOM, not `@domecs/input`**, because of engine
  finding H-1 (a quick tap is dropped). Go back to the plugin when that is
  fixed. (Fixed on the engine's `fix/harbor-findings` branch, not merged yet.)
- **The step rate is 16 Hz, not the exemplar's 15**, because of engine
  finding H-16. All durations are written in port minutes, so changing it
  back is one constant. (Fixed on the engine's `fix/harbor-findings` branch,
  not merged yet.)
- **A milestone sheet replaces whatever sheet is open.** The
  `MilestoneReached` handler calls `showModal`, so a milestone that lands
  while the New-port or help sheet is up swaps it out, and the player loses
  the dialog they were using. `npm run e2e` meets it now and then: after the
  deputy has run at 16×, the "Harbour licence" milestone can land in the
  150 ms between opening New port and clicking Hub sandbox, and the click
  waits for a button that is gone (2 of 5 runs on 2026-11-26; a probe caught
  the milestone sheet replacing the New-port sheet at step 11,471). The
  simulation is not at fault — a deputy career run hashes the same on the
  engine before and after the Harbor fixes. Fix: hold milestone sheets while
  another sheet is open, and show them when it closes.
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
- **Clicks were lost while the panels repainted** (found and fixed
  2026-11-25; engine finding H-7). The panels were rewritten with `innerHTML`
  a few times a second, so a button pressed at the speed of a hand was often
  replaced before it was released, and the click never fired: 3 of 12 were
  lost at 64×. A focused button lost the focus on every repaint, so the
  panels could not be worked from the keyboard while the clock ran. `paint`
  now patches the page in place and holds off while a button is held down.
  The "everyone is busy" warning, which re-wrapped its paragraph and moved the
  buttons below it, now sits in the card's header. 0 of 200 such clicks lost
  at any speed; `test/paint.test.ts` and `npm run e2e` check it.
- **Standing orders made the outcome depend on the frame rate** (found and
  fixed 2026-11-25; engine finding H-17). They were rules that emitted a
  command; they are now rules that write a field, acted on in the fixed
  phase.
