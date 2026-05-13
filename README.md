# Harbor Authority

DOMECS exemplar #2 from `domecs/doc/exemplars.md`: a port-management sim that stresses large entity counts, selective DOM rendering, variable time scale, and autosave snapshots under load.

## What is implemented

- **Management-sim entity mix**: berths, ships, cranes, workers, warehouses, and thousands of cargo containers.
- **Simulation-first ECS**: ships queue, dock, unload, depart; cranes move containers to the yard; workers put cargo into warehouses; warehouse cargo eventually delivers.
- **Selective rendering**: only the focused berth gets `Visible` components. Background ships/containers keep simulating without DOM nodes.
- **Time scaling**: pause, 1×, 4×, 16×, and 64× controls drive systems through `world.time.scaledDelta`.
- **Autosave pressure**: snapshots can be requested manually and run periodically; transient UI state (`Visible`, `Viewport`) is omitted.
- **Backpressure smoke test**: burst arrival events are handled without dropping events.

## Run

```bash
npm install
npm run dev
```

Then open the Vite URL.

## Test/build

```bash
npm test
npm run build
```

## Controls

- Buttons: pause/1×/4×/16×/64×, add priority ship, snapshot.
- Hotkeys: `Space` pause, `1`/`4`/`6` speed, `←`/`→` focus berth, `A` arrival, `S` snapshot.
