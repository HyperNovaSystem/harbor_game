# Harbor Authority

A port management game, and [DOMECS](https://github.com/HyperNovaSystem/domecs)
exemplar #2 (`domecs/doc/exemplars.md`): a simulation of some 20,000 entities
of which the page draws about 300.

You are the harbour master. Ships anchor in the roadstead with a contract;
berth them, unload them and get the cargo out of the gate inside their
laytime and the line pays a bonus — keep them waiting and it charges
demurrage and thinks less of the port. Spend what you earn on cranes,
berths, sheds, staff and the gate, and work through a four-milestone charter
from a two-berth feeder port to the hub of the coast.

```sh
npm install     # expects the engine checked out beside this repo, at ../domecs (3.0.0: main)
npm run dev     # play
npm test        # typecheck, then the test suite (about a minute)
npm run build
npm run e2e     # build, then 36 checks of the real page in headless Chromium
npm run balance # day-by-day read-out of the career, for tuning src/sim/data.ts
```

## Playing

The chain is ship → crane → yard → carrier → shed → gate, and money arrives
at the far end of it.

| | |
|---|---|
| **Berth** | The dispatcher sends waiting ships to free berths that have a crane and are deep enough. Promise a ship a berth from the roadstead list to overrule it. |
| **Cranes** | Each needs a gang of four and lifts boxes into the berth's yard. They wear with every lift and break down if neglected. |
| **Yard** | A full yard stops the cranes. Only the top box of a stack can be taken. |
| **Carriers** | Idle workers drive boxes from the yards to the nearest shed with room. |
| **Sheds** | Customs holds a box before the gate may release it. Reefers spoil unless they wait in a cold store. |
| **Gate** | One truck per lane per turn-round, by day. This is when the handling fee is paid. Later: a night gate and a rail spur. |

The strip under the quay shows each link of that chain at a glance and turns
amber or red at the one holding the rest up. Click a link to open the tab
that deals with it.

A ship's **laytime** runs from the moment she drops anchor. Clear her inside
it for her dues plus a quarter; after it, demurrage by the hour. A ship left
at anchor for twice her laytime sails for a rival port. **Reputation** is a
running score of recent service and decides how many ships the lines send.
Storms stow the cranes and close the roadstead: no ship is sent to a berth
and none casts off until the storm passes, though one already docking or
undocking finishes, and arrivals slow to a quarter and drop anchor. Laytime
clocks stop for a storm; rain and fog slow things down. A charter ship pays
her bonus if she is cleared inside her window, and her penalty if she is not,
whether she sails late, gives up waiting or is turned away.

The **Charter** tab lists what the next milestone asks for and what it opens:
bigger ships and deeper berths, faster cranes, rush charters, the cold chain,
rail. Run out of credit at the bank, or of standing with the lines, and the
port closes.

Other things worth knowing:

- **Standing orders** (Port tab) automate crane maintenance and the hauling
  order. **Dispatch** chooses how the queue is served.
- **Outlook** (Books tab) runs the port six hours ahead in three alternate
  futures and shows the spread.
- **Deputy** hands the port to a heuristic harbour master that plays through
  the same commands you do. It wins the charter in about forty port days.
- **New → Hub sandbox** founds the exemplar's full-size port: 8 berths, 12
  cranes, 500 workers, 40 warehouses and 200 loaded ships waiting.

| Key | |
|---|---|
| `Space` | pause / resume |
| `1` `2` `3` `4` | 1×, 4×, 16×, 64× |
| `←` `→` | look at the next berth |
| `Q` `W` `E` `R` `T` | Berth, Port, Books, Charter, Log |
| `D` | hand over to the deputy |
| `S` | save (the port also autosaves) |
| `H` | how to play |

## How it is built

```
src/sim/   the simulation: headless, deterministic, no DOM
src/ui/    the browser shell: views, panels, artwork
test/      mechanics, determinism, saves, the DOM, soak, balance, budget
```

**The simulation** runs on the engine's `fixed` schedule at 15 steps to the
port minute, and the port clock is the engine's step count
(`world.time.fixedTick`). Every deadline is an integer step and every piece of
state is a component, so a run is a pure function of the seed and the
commands issued:

- the same seed and orders give the same port, bit for bit;
- it does not matter how the steps fall into frames — one a frame at 1× or
  sixteen at 64× (`test/determinism.test.ts`);
- a save restored into a freshly built world carries on exactly as the
  original would have;
- a recorded session replays to the same hash, and a branch run ahead of the
  live port predicts it exactly.

Systems hold live queries and no entity ids. Relations are stored on the
owning side — a ship's `hold`, a berth's `yard`, a shed's `stock` — and
timers are deadlines rather than countdowns, so nothing ever walks the
containers: a step of the 20,000-entity hub costs about 0.1 ms, against the
1 ms it has at 64×.

Everything a player can do is one of twenty **commands** (`src/sim/commands.ts`),
each a `defineCommand`: a description, a schema the engine checks before any
tick (a missing field, a fraction, a crane id that names no crane), and a
handler whose verdict — done, or refused with the reason — is what the
command returns. The buttons issue them by name; so can an agent, through
the engine's bridge:

```js
harbor.bridge.observe().manifest.events   // every command, with its fields
harbor.issue('BuyCrane', { berth: 1 })    // false, and a toast with the reason, if the port refuses
harbor.runMinutes(60)                     // an hour of port time, now
```

(`harbor` is on `window` in the running game.)

**The page** is `@domecs/dom` views over those entities. Only what stands at
the focused berth carries the transient `OnStage` tag and gets a DOM node:
the ship, her cranes, their gangs, the carriers on the apron and a couple of
hundred containers, each of which sits inside the element of whatever is
holding it and so rides along for free. Moving things are drawn every frame
from schedules the sim already stores, interpolated between fixed steps.
Sky, sea, weather and night are CSS; the artwork is inline SVG. There are no
image files.

The side panel and the pipeline strip sum up many entities at once, so they
are drawn as strings and patched into the page (`paint`, from `@domecs/dom`).
A button keeps its focus through a repaint, and nothing under the pointer
changes while it is being pressed.

Engine packages used: `@domecs/core` (world, fixed schedule, own RNG streams,
resources, commands, branches, replay, the agent bridge), `@domecs/dom`,
`@domecs/persist` (saves in the columnar codec — the 20,000-entity hub is
under 1 MB — with the game's format and a menu summary in each save's
header, so a load refuses an old save by reading one line), `@domecs/rules`
(standing orders) and `@domecs/inspector`.

## Findings

- [`FINDINGS.md`](FINDINGS.md) — what is unfinished or untested in this app.
- `../domecs/doc/FINDINGS_harbor.md`, in the engine repo — what building it
  turned up in the engine: seven defects, eleven gaps, four proposals and the
  measurements behind them, all fixed in engine 3.0.0, which this build
  runs on; and what moving onto 3.0.0 turned up (§7).
