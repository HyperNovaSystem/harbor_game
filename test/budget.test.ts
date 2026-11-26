import { describe, expect, it } from 'vitest'
import { createBranch, runBranch } from '@domecs/core'
import { createMemoryStorage } from '@domecs/persist'
import {
  FIXED_STEP,
  HOUR,
  MIN,
  STEP_HZ,
  Stats,
  Telemetry,
  createHarbor,
  createSaver,
  installHarbor,
  type Harbor,
} from '../src/index.js'

/** Fixed steps in one 60 fps frame at 64×. */
const FRAME = Math.round((64 * STEP_HZ) / 60)

/** Mean microseconds per fixed step, stepping a 64× frame's worth to a tick as the loop does. */
function stepCost(h: Harbor, steps: number): { mean: number; worstFrame: number } {
  let worst = 0
  const t0 = performance.now()
  for (let done = 0; done < steps; done += FRAME) {
    const f0 = performance.now()
    h.run(FRAME, FRAME)
    worst = Math.max(worst, performance.now() - f0)
  }
  return { mean: ((performance.now() - t0) / steps) * 1000, worstFrame: worst }
}

describe('performance budget (exemplar #2)', () => {
  it('a step of the 20,000-entity hub fits the 1 ms it has at 64×', () => {
    const hub = createHarbor({ scenario: 'hub', seed: 2 })
    hub.run(20 * MIN, FRAME) // settle: the first minutes dispatch the whole workforce
    const cost = stepCost(hub, 2 * HOUR)
    const entities = hub.port(Telemetry).entities
    console.log(
      `hub: ${entities} entities, ${cost.mean.toFixed(0)} µs/step ` +
        `(${((cost.mean * FRAME) / 1000).toFixed(2)} ms per 64× frame of ${FRAME} steps, worst frame ${cost.worstFrame.toFixed(1)} ms)`,
    )
    expect(entities).toBeGreaterThan(18_000)
    expect(cost.mean).toBeLessThan(1_000)
    expect(cost.worstFrame).toBeLessThan(16)
  })

  it('costs grow with what is moving, not with what is stored', () => {
    const small = createHarbor({ scenario: 'hub', seed: 2, fleet: 20, stored: 500 })
    const large = createHarbor({ scenario: 'hub', seed: 2 }) // ten times the ships and the cargo
    small.run(20 * MIN, FRAME)
    large.run(20 * MIN, FRAME)
    const a = stepCost(small, HOUR).mean
    const b = stepCost(large, HOUR).mean
    console.log(`step cost: ${a.toFixed(0)} µs at ${small.port(Telemetry).entities} entities, ${b.toFixed(0)} µs at ${large.port(Telemetry).entities}`)
    expect(b).toBeLessThan(a * 4)
  })

  it('reports what a full save of the hub costs', () => {
    const hub = createHarbor({ scenario: 'hub', seed: 2 })
    hub.run(HOUR, FRAME)
    const saver = createSaver(hub.world, hub.sim, createMemoryStorage())
    const t0 = performance.now()
    const saved = saver.save('autosave', 0)
    const ms = performance.now() - t0
    if (!saved.ok) throw new Error('save failed')
    console.log(`hub save: ${hub.port(Telemetry).entities} entities, ${(saved.value.bytes / 1024).toFixed(0)} KB in ${ms.toFixed(0)} ms`)
    expect(saved.value.bytes).toBeLessThan(2_000_000) // two slots fit in localStorage
    expect(ms).toBeLessThan(1_000)
  })

  it('reports what the engine charges for a branch of the hub', () => {
    const hub = createHarbor({ scenario: 'hub', seed: 2 })
    hub.run(HOUR, FRAME)
    const from = hub.world.snapshot({ pendingEvents: true })
    let t0 = performance.now()
    const branch = createBranch(installHarbor, from, { fixedStep: FIXED_STEP, scale: 1 })
    if (!branch.ok) throw new Error('branch failed')
    const made = performance.now() - t0
    const { world, setup: sim } = branch.value

    // What a slice of the outlook pays (engine H-18): a step through runBranch
    // without the final hash costs about what world.step does; the first
    // call with probes proves each read-only with strict hashes, once.
    const step = { steps: 1, dt: FIXED_STEP, finalHash: false } as const
    const probes = { delivered: () => sim.port(Stats).delivered, now: () => sim.now() }
    t0 = performance.now()
    const bare = runBranch(world, step)
    const one = performance.now() - t0
    t0 = performance.now()
    const proving = runBranch(world, { ...step, probes })
    const proved = performance.now() - t0
    t0 = performance.now()
    const probed = runBranch(world, { ...step, probes })
    const withProbes = performance.now() - t0
    t0 = performance.now()
    world.step(FIXED_STEP)
    const direct = performance.now() - t0
    t0 = performance.now()
    const hashed = runBranch(world, { steps: 1, dt: FIXED_STEP })
    const withHash = performance.now() - t0
    if (!bare.ok || !proving.ok || !probed.ok || !hashed.ok) throw new Error('runBranch failed')
    console.log(
      `hub branch: createBranch ${made.toFixed(0)} ms; one step by runBranch ${one.toFixed(2)} ms ` +
        `(${withHash.toFixed(0)} ms with the final hash), with two probes ${proved.toFixed(0)} ms the first time ` +
        `and ${withProbes.toFixed(2)} ms after; one step by world.step ${direct.toFixed(2)} ms`,
    )
    expect(one).toBeLessThan(withHash)
    expect(withProbes).toBeLessThan(proved)
  })
})
