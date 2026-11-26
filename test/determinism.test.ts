import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  createBranch,
  createRecorder,
  hashSnapshot,
  hashValue,
  replay,
  runBranch,
  type World,
  type WorldSnapshot,
} from '@domecs/core'
import {
  BuildWarehouse,
  BuyCrane,
  Crane,
  FIXED_STEP,
  FocusBerth,
  HOUR,
  Hire,
  Ledger,
  MIN,
  SetOrder,
  SetPolicy,
  Stats,
  UpgradeGate,
  Weather,
  createHarbor,
  createHarborWorld,
  harborOf,
  installHarbor,
  installStage,
  type Harbor,
} from '../src/index.js'
import { violations } from './helpers.js'

const strict = (w: World): string => hashSnapshot(w.snapshot({ pendingEvents: true }), { includeChanges: true })

/** A harbour master with a fixed plan, so two runs can be compared. */
function play(h: Harbor, hoursRun: number): void {
  for (let hour = 0; hour < hoursRun; hour++) {
    if (hour === 1) h.act(Hire, { count: 12 })
    if (hour === 2) h.act(BuildWarehouse, {})
    if (hour === 3) h.act(UpgradeGate, { what: 'lane' })
    if (hour === 4) h.act(BuyCrane, { berth: 1 })
    if (hour === 5) h.act(SetPolicy, { policy: 'smallest' })
    h.run(HOUR, 5 * MIN)
  }
}

/** A world with the sim installed and nothing founded, as a restore target. */
function emptyHarbor(seed = 1): Harbor {
  const world = createHarborWorld({ seed })
  const sim = installHarbor(world)
  return harborOf(world, sim, installStage(world, sim))
}

describe('determinism', () => {
  it('the same seed and the same orders give the same port, to the bit', () => {
    const a = createHarbor({ seed: 42 })
    const b = createHarbor({ seed: 42 })
    play(a, 12)
    play(b, 12)
    expect(strict(a.world)).toBe(strict(b.world))
    expect(a.port(Stats).delivered).toBeGreaterThan(0)

    const c = createHarbor({ seed: 43 })
    play(c, 12)
    expect(strict(c.world)).not.toBe(strict(a.world))
  })

  it('does not depend on how the steps are batched into frames', () => {
    const a = createHarbor({ seed: 7, calm: true })
    const b = createHarbor({ seed: 7, calm: true })
    a.run(3 * HOUR, 1) // one step per frame, as at 1×
    b.run(3 * HOUR, 16) // sixteen per frame, as at 64×
    expect(a.port(Stats)).toEqual(b.port(Stats))
    expect(a.sim.now()).toBe(b.sim.now())
  })

  // 1/15 s is not exact in binary: this holds because the engine counts fixed
  // steps off the time still owed (engine H-16), so step(n × FIXED_STEP) runs n.
  it('gives the same port whatever the frame rate: one step to a frame, sixteen, or seventeen', () => {
    // Standing orders on and cranes about due for service, so the rules and the works crew take part.
    const play = (chunk: number) => {
      const h = createHarbor({ seed: 11 })
      h.act(SetOrder, { order: 'autoService', enabled: true })
      h.act(SetOrder, { order: 'autoRepair', enabled: true })
      for (const id of h.craneIds) h.world.getComponent(id, Crane)!.condition = 0.47
      h.run(40 * HOUR, chunk)
      return h
    }
    // The engine's own tick counter differs with the batching, so compare the entities.
    const state = (h: Harbor): string => hashValue(h.world.snapshot().entities)
    const slow = play(1) // 1×: a step to a frame
    const fast = play(16) // 64× at 60 fps
    const ragged = play(17) // a frame that ran long
    const coarse = play(MIN)
    expect(slow.sim.now()).toBe(fast.sim.now())
    expect(state(fast)).toBe(state(slow))
    expect(state(ragged)).toBe(state(slow))
    expect(state(coarse)).toBe(state(slow))
    expect(slow.port(Ledger).total.repairs).toBeGreaterThan(0) // the standing orders did act
    expect(slow.port(Stats).delivered).toBeGreaterThan(500)
  })

  it('the weather does not care what the harbour master does', () => {
    const forecast = (busy: boolean) => {
      const h = createHarbor({ seed: 99 })
      const seen: string[] = []
      for (let hour = 0; hour < 72; hour++) {
        if (busy && hour % 5 === 0) h.act(Hire, { count: 3 })
        if (busy && hour === 7) h.act(BuildWarehouse, {})
        h.run(HOUR, 15 * MIN)
        seen.push(h.port(Weather).kind)
      }
      return seen.join(',')
    }
    const quiet = forecast(false)
    expect(forecast(true)).toBe(quiet)
    expect(quiet).toMatch(/rain|fog|storm/)
  })
})

describe('save and restore', () => {
  it('a save restored into a fresh world carries on exactly as the original does', () => {
    const live = createHarbor({ seed: 5 })
    play(live, 8)
    expect(live.shipIds.length).toBeGreaterThan(0) // ships that arrived long after founding

    // through text, as a real save would go
    const saved = JSON.parse(canonicalJson(live.world.snapshot({ pendingEvents: true }))) as WorldSnapshot
    const twin = emptyHarbor(999) // a different seed: everything must come from the save
    twin.world.restore(saved)
    expect(strict(twin.world)).toBe(strict(live.world))
    expect(violations(twin)).toEqual([])

    const before = twin.port(Stats).unloaded
    for (let hour = 0; hour < 10; hour++) {
      live.run(HOUR, 5 * MIN)
      twin.run(HOUR, 5 * MIN)
      expect(strict(twin.world)).toBe(strict(live.world))
    }
    // the restored port is working, not merely matching: boxes keep coming off ships
    expect(twin.port(Stats).unloaded).toBeGreaterThan(before + 50)
    expect(twin.port(Stats).delivered).toBe(live.port(Stats).delivered)
    expect(violations(twin)).toEqual([])
  })

  it('takes commands after a restore just as before it', () => {
    const live = createHarbor({ seed: 6 })
    play(live, 3)
    const twin = emptyHarbor()
    twin.world.restore(live.world.snapshot({ pendingEvents: true }))
    for (const h of [live, twin]) {
      expect(h.act(Hire, { count: 6 }).accepted).toBe(true)
      expect(h.act(BuyCrane, { berth: 0 }).accepted).toBe(false) // berth 1 already carries two
      h.run(2 * HOUR)
    }
    expect(strict(twin.world)).toBe(strict(live.world))
  })

  it('restoring into the same world rewinds it', () => {
    const h = createHarbor({ seed: 8 })
    play(h, 4)
    const mark = h.world.snapshot({ pendingEvents: true })
    const at = strict(h.world)
    play(h, 6)
    expect(strict(h.world)).not.toBe(at)
    h.world.restore(mark)
    expect(strict(h.world)).toBe(at)
    expect(violations(h)).toEqual([])
    h.run(HOUR)
    expect(violations(h)).toEqual([])
  })

  it('leaves the stage where the harbour master was looking', () => {
    const h = createHarbor({ seed: 8 })
    h.act(FocusBerth, { index: 1 })
    const mark = h.world.snapshot()
    expect(JSON.stringify(mark)).not.toMatch(/OnStage|Listed|Telemetry|Focus/)
    h.run(HOUR)
    h.world.restore(mark)
    h.run(MIN)
    expect(h.world.getResource(h.world.lookupResource('Focus')!)).toMatchObject({ berth: 1 })
  })
})

describe('forecasts and replays', () => {
  it('a branch runs ahead of the live port and predicts it exactly', () => {
    const live = createHarbor({ seed: 13 })
    play(live, 5)
    const from = live.world.snapshot({ pendingEvents: true })
    const branch = createBranch(installHarbor, from, { fixedStep: FIXED_STEP, scale: live.world.time.scale })
    if (!branch.ok) throw new Error(`branch failed: ${branch.error.kind}`)
    const delivered = (w: World) => branch.value.setup.port(Stats).delivered + 0 * w.time.tick
    const run = runBranch(branch.value.world, {
      steps: 4 * HOUR / MIN, // one tick per port minute
      dt: MIN * FIXED_STEP,
      probes: { delivered },
      sampleEvery: 60,
    })
    if (!run.ok) throw new Error(`run failed: ${run.error.kind}`)
    expect(run.value.samples).toHaveLength(4)

    const atBranch = live.port(Stats).delivered
    live.run(4 * HOUR, MIN)
    expect(run.value.finalHash).toBe(strict(live.world))
    expect(run.value.samples.at(-1)!.values.delivered).toBe(live.port(Stats).delivered)
    expect(live.port(Stats).delivered).toBeGreaterThan(atBranch)
  })

  it('a recorded session replays to the same port', () => {
    const live = createHarbor({ seed: 21 })
    const base = live.world.snapshot({ pendingEvents: true })
    const recorder = createRecorder(live.world, { hashEvery: 60 })
    play(live, 6)
    const log = recorder.stop()
    expect(log.gaps).toBeUndefined()
    expect(log.frames.some((f) => f.acts?.some((a) => a.event === 'BuyCrane'))).toBe(true)

    // The replay world gets the same setup, stage tagging included: tagging is
    // presentation, but it runs inside the tick like everything else.
    const twin = emptyHarbor(3)
    const result = replay(twin.world, JSON.parse(JSON.stringify(log)), { base })
    if (!result.ok) throw new Error(`replay failed: ${JSON.stringify(result.error)}`)
    expect(result.value.hash).toBe(strict(live.world))
    expect(twin.port(Stats)).toEqual(live.port(Stats))
  })
})
