import { describe, expect, it } from 'vitest'
import { createMemoryStorage } from '@domecs/persist'
import { HOUR, MIN, Telemetry, createHarbor, createSaver, type Harbor } from '../src/index.js'

/** Mean microseconds per fixed step, stepping 16 to a frame as the loop does at 64×. */
function stepCost(h: Harbor, steps: number): { mean: number; worstFrame: number } {
  let worst = 0
  const t0 = performance.now()
  for (let done = 0; done < steps; done += 16) {
    const f0 = performance.now()
    h.run(16, 16)
    worst = Math.max(worst, performance.now() - f0)
  }
  return { mean: ((performance.now() - t0) / steps) * 1000, worstFrame: worst }
}

describe('performance budget (exemplar #2)', () => {
  it('a step of the 20,000-entity hub fits the 1 ms it has at 64×', () => {
    const hub = createHarbor({ scenario: 'hub', seed: 2 })
    hub.run(20 * MIN, 16) // settle: the first minutes dispatch the whole workforce
    const cost = stepCost(hub, 2 * HOUR)
    const entities = hub.port(Telemetry).entities
    console.log(
      `hub: ${entities} entities, ${cost.mean.toFixed(0)} µs/step ` +
        `(${((cost.mean * 16) / 1000).toFixed(2)} ms per 64× frame, worst frame ${cost.worstFrame.toFixed(1)} ms)`,
    )
    expect(entities).toBeGreaterThan(18_000)
    expect(cost.mean).toBeLessThan(1_000)
    expect(cost.worstFrame).toBeLessThan(16)
  })

  it('costs grow with what is moving, not with what is stored', () => {
    const small = createHarbor({ scenario: 'hub', seed: 2, fleet: 20, stored: 500 })
    const large = createHarbor({ scenario: 'hub', seed: 2 }) // ten times the ships and the cargo
    small.run(20 * MIN, 16)
    large.run(20 * MIN, 16)
    const a = stepCost(small, HOUR).mean
    const b = stepCost(large, HOUR).mean
    console.log(`step cost: ${a.toFixed(0)} µs at ${small.port(Telemetry).entities} entities, ${b.toFixed(0)} µs at ${large.port(Telemetry).entities}`)
    expect(b).toBeLessThan(a * 4)
  })

  it('reports what a full save of the hub costs', () => {
    const hub = createHarbor({ scenario: 'hub', seed: 2 })
    hub.run(HOUR, 16)
    const saver = createSaver(hub.world, hub.sim, createMemoryStorage())
    const t0 = performance.now()
    const saved = saver.save('autosave', 0)
    const ms = performance.now() - t0
    if (!saved.ok) throw new Error('save failed')
    console.log(`hub save: ${saved.value.entities} entities, ${(saved.value.bytes / 1024).toFixed(0)} KB in ${ms.toFixed(0)} ms`)
    expect(saved.value.bytes).toBeLessThan(2_000_000) // two slots fit in localStorage
    expect(ms).toBeLessThan(1_000)
  })
})
