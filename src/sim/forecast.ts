/**
 * The outlook: where the port is heading if the harbour master does nothing.
 *
 * A forecast is a handful of *branches* — fresh headless worlds built by the
 * same `installHarbor` and restored from one snapshot of the live port — each
 * stepped a few port hours ahead. The live world is never touched: taking the
 * snapshot is a read.
 *
 * Each branch is reseeded, so each is a different run of luck from the same
 * starting position: different ships turn up, a crane does or does not break.
 * (An un-reseeded branch is not a forecast but the future itself — the engine
 * is deterministic — and showing it would tell the player exactly which ship
 * arrives when. `luck: 'same'` exists for the test that proves that.)
 *
 * Work is done in slices (`advance`) so a browser can spread it over frames.
 */
import { createBranch, seedToState, type RngState, type World, type WorldSnapshot } from '@domecs/core'
import { Ledger, Port, Stats } from './components.js'
import { FIXED_STEP, installHarbor } from './harbor.js'
import type { Sim } from './sim.js'
import { HOUR, MIN } from './time.js'

export interface ForecastPoint {
  /** Port clock step of the sample. */
  step: number
  cash: number
  /** Ships at anchor. */
  queue: number
}

export interface Future {
  points: ForecastPoint[]
  /** Change over the horizon. */
  cash: number
  delivered: number
  late: number
  diverted: number
  peakQueue: number
  reputation: number
}

export interface ForecastOptions {
  /** Port hours to look ahead. Default 6. */
  hours?: number
  /** How many runs of luck to try. Default 3. */
  futures?: number
  /** `fresh` (default) reseeds every branch; `same` keeps the live world's dice. */
  luck?: 'fresh' | 'same'
  /** Port minutes between samples. Default 15. */
  sampleMinutes?: number
}

export interface Forecast {
  readonly horizon: number
  readonly futures: readonly Future[]
  /** 0..1 */
  readonly progress: number
  readonly done: boolean
  /** Why it could not be made, if it could not. */
  readonly error: string | null
  /** Do up to `budgetMs` of work. Returns true once the forecast is complete. */
  advance(budgetMs: number): boolean
}

interface Branch {
  world: World
  sim: Sim
  future: Future
  start: { cash: number; delivered: number; late: number; diverted: number }
  steps: number
}

/** A seed for future `k` that depends only on the snapshot, so a forecast is itself repeatable. */
function seedFor(snap: WorldSnapshot, k: number): RngState {
  const [a, b, c, d] = snap.seed
  return seedToState([(a ^ (0x9e3779b9 * (k + 1))) >>> 0, (b + snap.tick) >>> 0, (c ^ (k * 0x85ebca6b)) >>> 0, d])
}

const waiting = (sim: Sim): number => {
  let n = 0
  for (const e of sim.ships.entities) if (e.Ship.state === 'anchored') n++
  return n
}

export function startForecast(live: World, options: ForecastOptions = {}): Forecast {
  const horizon = Math.round((options.hours ?? 6) * HOUR)
  const count = Math.max(1, options.futures ?? 3)
  const every = Math.max(1, Math.round(options.sampleMinutes ?? 15)) * MIN
  const fresh = (options.luck ?? 'fresh') === 'fresh'
  // One snapshot serves every branch; events in flight go with it.
  const from = live.snapshot({ pendingEvents: true })

  const branches: Branch[] = []
  let prepared = 0
  let error: string | null = null

  const prepare = (k: number): void => {
    const seed = seedFor(from, k)
    // Reseeding a snapshot is data only: new shared and root seeds, own streams re-derived.
    const snap: WorldSnapshot = fresh ? { ...from, seed, rngRoot: seed, rngStreams: undefined } : from
    // Branches run at 1×, a port minute per tick, whatever speed the live port is at.
    const made = createBranch(installHarbor, snap, { fixedStep: FIXED_STEP, scale: 1 })
    if (!made.ok) {
      error = made.error.kind === 'restore_failed' ? made.error.cause.message : `once systems: ${made.error.names.join(', ')}`
      return
    }
    const { world, setup: sim } = made.value
    const stats = sim.port(Stats)
    const cash = sim.port(Ledger).cash
    branches.push({
      world,
      sim,
      steps: 0,
      start: { cash, delivered: stats.delivered, late: stats.late, diverted: stats.diverted },
      future: {
        points: [{ step: sim.now(), cash, queue: waiting(sim) }],
        cash: 0, delivered: 0, late: 0, diverted: 0, peakQueue: waiting(sim), reputation: sim.port(Port).reputation,
      },
    })
  }

  const sample = (b: Branch): void => {
    const stats = b.sim.port(Stats)
    const cash = b.sim.port(Ledger).cash
    const queue = waiting(b.sim)
    b.future.points.push({ step: b.sim.now(), cash, queue })
    b.future.cash = cash - b.start.cash
    b.future.delivered = stats.delivered - b.start.delivered
    b.future.late = stats.late - b.start.late
    b.future.diverted = stats.diverted - b.start.diverted
    b.future.peakQueue = Math.max(b.future.peakQueue, queue)
    b.future.reputation = b.sim.port(Port).reputation
  }

  const forecast: Forecast = {
    horizon,
    get futures() {
      return branches.map((b) => b.future)
    },
    get progress() {
      const total = count * horizon
      return total === 0 ? 1 : (branches.reduce((n, b) => n + b.steps, 0) + 0) / total
    },
    get done() {
      return error !== null || (prepared === count && branches.every((b) => b.steps >= horizon))
    },
    get error() {
      return error
    },
    advance(budgetMs) {
      const until = performance.now() + budgetMs
      // Restoring a big snapshot is the expensive part: one branch per slice.
      if (prepared < count && error === null) {
        prepare(prepared)
        prepared += 1
        return forecast.done
      }
      for (const b of branches) {
        while (b.steps < horizon) {
          // A port minute per tick, as the tests step it: commands and reports settle each tick.
          b.world.step(MIN * FIXED_STEP)
          b.steps += MIN
          if (b.steps % every === 0 || b.steps >= horizon) sample(b)
          if (performance.now() >= until) return forecast.done
        }
      }
      return forecast.done
    },
  }
  return forecast
}

/** The spread of a number across the futures, for "between X and Y" read-outs. */
export function spread(futures: readonly Future[], pick: (f: Future) => number): { low: number; high: number } {
  let low = Infinity
  let high = -Infinity
  for (const f of futures) {
    const v = pick(f)
    low = Math.min(low, v)
    high = Math.max(high, v)
  }
  return futures.length === 0 ? { low: 0, high: 0 } : { low, high }
}
