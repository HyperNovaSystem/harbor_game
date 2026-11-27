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
  built game in headless Chromium through 37 checks: buttons, refusals, berth
  promises, hotkeys, clicks at the speed of a hand and keyboard focus while
  the panel repaints at 64×, tooltips, the outlook, save and reload, an
  autosave from the 0.1 build, the deputy, a new hub port at 64×, and the
  tick the game ends (a command and a speed sent in it, the steps of its
  frame). It needs a Chromium that
  `playwright-core` can find, so it is a separate script. The Pages workflow
  runs neither it nor the unit tests; it only builds. Its 64× check counts
  port time over three wall-clock seconds, so a busy machine can fail it: it
  did once on 2026-11-27, with a second headless browser running beside it
  (6,209 steps against the 6,300 it asks for; 6,546 to 6,689 when the machine
  was otherwise idle).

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
  Nothing is migrated: a save of another format is refused, and the player is
  told why. The 0.1 build's autosave (the same storage key, no format) is
  refused at boot that way, and the next autosave replaces it; the
  unreleased format-2 builds' slots are deleted at boot.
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

The first five entries were found by a local Codex review (`codex review`)
of the 3.0 branch on 2026-11-27; each fix has a test that failed first.

- **A command sent in the tick the game ended was lost** (fixed 2026-11-27).
  The game-over sheet paused the port by issuing `SetSpeed` through
  `world.action()` from its `GameOver` listener. Listeners run while the
  engine delivers a tick's events, so that started a tick inside the tick,
  and a command delivered with the verdict was refused as "its handler
  system … is disabled or removed". The listener now pauses with
  `world.setScale(0)`, so none of the steps due in that frame run past the
  closing time the sheet shows, and a `tickEnd` subscriber pauses again once
  the tick's commands have run, since a `SetSpeed` delivered with the verdict
  would otherwise start the clock again behind the sheet (the review's second
  and third passes). `npm run e2e` checks all three. The engine should refuse
  such a call (engine H-25).
- **A charter ship could leave without paying her penalty** (fixed
  2026-11-27). The offer reads "−penalty if not", but only a ship that sailed
  late paid it; one turned away, or one that gave up waiting, cost nothing
  extra. All three now go through `missCharter` (the penalty, a mark against
  the service, a notice saying how), and a charter ship's Turn away button
  shows the penalty.
- **A cold store brought spoiled reefers back** (fixed 2026-11-27). Arriving
  at a cold store, or being in a shed when it was refitted, cleared a reefer's
  deadline even when it had already passed, so the gate took the full fee
  and counted nothing spoiled. Cold now stops only the clocks still running;
  a spoiled box keeps its deadline, and its tooltip says it has spoiled (it
  read "spoils in 0m").
- **A check in `npm run e2e` could not fail** (fixed 2026-11-27). The hub's
  node count still looked for `data-eid` after the stage moved to the
  engine's `data-entity`, so it counted nothing and "fewer than 400" always
  held. It counts `data-entity` and asks for more than 40 (it finds 100).
- **Storms do not stop ships already moving** (settled 2026-11-27, as
  designed). The review read "the roadstead is closed" as stopping every
  movement. A storm stops ships from starting to move: none is sent to a
  berth and none casts off until it passes. A ship already docking or
  undocking finishes, as one in the middle of a manoeuvre would, and
  arrivals go on at a quarter of the rate and anchor. The README now says
  so.
- **An outlook outlived a Load** (fixed 2026-11-26). The Books tab kept the
  forecast made of the port before the load, and one still being worked out
  went on stepping branches of the old snapshot. The engine's
  `signals.restored` (3.0) now drops it, with the waiting milestone sheets;
  `npm run e2e` checks it (33/33 on five runs in a row).
- **Hotkeys were read from the DOM because `@domecs/input` dropped quick
  taps** (settled 2026-11-26). Engine 3.0 fixed the tap (H-1), but the
  hotkeys stay a DOM listener: each issues a command through `world.action`,
  which runs a tick of its own and cannot be called from a system or tick
  hook, and they must work while the port is paused.
- **The step rate was 16 Hz, not the exemplar's 15** (fixed 2026-11-26).
  Engine 2.x lost a fixed step now and then with a step that is not exact in
  binary (H-16), so Harbor ran at 1/16 s. Engine 3.0 counts steps off the time
  owed: Harbor is back at 15 Hz (64× is sixteen steps a frame), its own
  `Clock` component and the system that counted it are gone (the clock is
  `world.time.fixedTick`, H-3), and the sub-rate systems — now five a minute,
  not four, since a rate must divide the step rate — each run on a step of
  their own (`phase`, H-14). The determinism test holds over 40 port hours at
  one, sixteen and seventeen steps a frame.
- **A milestone sheet replaced whatever sheet was open** (fixed 2026-11-26).
  `MilestoneReached` called `showModal`, so a milestone landing while the
  New-port or help sheet was up swapped it out, and `npm run e2e` failed now
  and then at "New → Hub sandbox" (2 of 5 runs). A milestone now waits for
  the open sheet to close, and a restore drops any that were waiting (through
  the engine's `signals.restored`). The e2e also pauses the port before
  starting a new one: a sheet can open on its own while the port runs at 16×.
  32/32 on five runs in a row.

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
  at any speed; `test/paint.test.ts` and `npm run e2e` check it. Since engine
  3.0, `paint` and `watchPresses` are `@domecs/dom`'s, ported from here.
- **Standing orders made the outcome depend on the frame rate** (found and
  fixed 2026-11-25; engine finding H-17). They were rules that emitted a
  command; they are now rules that write a field, acted on in the fixed
  phase. Engine 3.0's fixed event systems would make an emitted order
  frame-rate independent, but it would be in flight between two steps, where
  a save drops it (`src/sim/orders.ts`).
