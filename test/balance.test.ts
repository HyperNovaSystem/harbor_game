import { describe, expect, it } from 'vitest'
import {
  Charter,
  HOUR,
  LICENCE_FLOOR,
  Ledger,
  MILESTONES,
  MIN,
  Port,
  Stats,
  advise,
  createHarbor,
  dayOf,
  runDeputy,
} from '../src/index.js'
import { violations } from './helpers.js'

describe('the career, played by the deputy harbour master', () => {
  it('reaches every milestone and wins the charter without going broke', () => {
    const h = createHarbor({ seed: 1 })
    const reached: number[] = []
    let stage = 0
    let lowest = Infinity
    for (let day = 1; day <= 55 && !h.port(Charter).won; day++) {
      for (let quarter = 0; quarter < 96; quarter++) {
        runDeputy(h, 2)
        h.run(15 * MIN, 5 * MIN)
        if (h.port(Charter).stage !== stage) {
          stage = h.port(Charter).stage
          reached.push(dayOf(h.sim.now()))
        }
      }
      lowest = Math.min(lowest, h.port(Ledger).cash)
      expect(h.port(Charter).lost).toBe('')
    }
    console.log('deputy: milestones on days ' + reached.join(', ') + '; lowest balance $' + Math.round(lowest))
    expect(h.port(Charter).won).toBe(true)
    expect(reached).toHaveLength(MILESTONES.length)
    expect(reached[0]).toBeLessThanOrEqual(2) // the licence comes quickly
    expect(reached[1]).toBeLessThanOrEqual(6)
    expect(reached[2]).toBeLessThanOrEqual(25)
    expect(lowest).toBeGreaterThan(0) // the deputy never touches the overdraft
    expect(h.port(Stats).onTime).toBeGreaterThan(h.port(Stats).late * 5)
    expect(violations(h)).toEqual([])
  }, 120_000)

  it('only ever advises what the port will accept', () => {
    const h = createHarbor({ seed: 2 })
    let moves = 0
    for (let hour = 0; hour < 72; hour++) {
      for (let k = 0; k < 4; k++) {
        const next = advise(h)
        if (!next) break
        const result = h.act(next.type, next.payload as never)
        expect(result.accepted, next.why + ': ' + result.reason).toBe(true)
        moves += 1
      }
      h.run(HOUR, 5 * MIN)
    }
    expect(moves).toBeGreaterThan(20)
  })
})

describe('the career, with nobody at the helm', () => {
  it('ticks over for days: no bankruptcy, no licence lost in the first three', () => {
    const h = createHarbor({ seed: 1 })
    for (let hour = 0; hour < 6 * 24; hour++) {
      h.run(HOUR, 5 * MIN)
      if (hour < 3 * 24) expect(h.port(Charter).lost).toBe('')
    }
    expect(h.port(Charter).lost).not.toBe('bankrupt')
    expect(h.port(Ledger).cash).toBeGreaterThan(0)
    expect(h.port(Port).reputation).toBeGreaterThan(LICENCE_FLOOR)
    expect(h.port(Stats).delivered).toBeGreaterThan(1_000)
  })
})
