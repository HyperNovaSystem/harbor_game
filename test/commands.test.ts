import { createAgentBridge } from '@domecs/core'
import { describe, expect, it } from 'vitest'
import { BuyCrane, COMMANDS, Hire, MoveCrane, SetSpeed, Stats, createHarbor } from '../src/index.js'

// The commands are `defineCommand`s (engine P-1, H-5, H-6): the handler's
// verdict is the command's, and the schema refuses a bad payload before any
// tick.
describe('commands', () => {
  it('are described as commands, each with a schema', () => {
    const h = createHarbor({ scenario: 'bare' })
    const events = h.world.describe().events
    for (const type of COMMANDS) {
      const d = events.find((e) => e.name === type.name)
      expect(d?.command, type.name).toBe(true)
      expect(d?.fieldsSource, type.name).toBe('schema')
    }
    // Reports are not commands.
    expect(events.find((e) => e.name === 'Notice')?.command).toBeUndefined()
  })

  it('return the handler’s refusal, by token and by name', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: 1_000 })
    const r = h.act(BuyCrane, { berth: 0 })
    expect(r.accepted).toBe(false)
    expect(r.reason).toMatch(/Not enough cash/)
    const bridge = createAgentBridge(h.world)
    const byName = bridge.act('BuyCrane', { berth: 0 })
    expect(byName.accepted).toBe(false)
    expect(byName.reason).toBe(r.reason)
    expect(h.act(Hire, { count: 0 }).reason).toMatch(/at least one/)
  })

  it('refuse a payload the schema rules out without running a tick', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1] })
    const tick = h.world.time.tick
    const handled = h.port(Stats).commands
    const notACrane = h.berthIds[0]!
    for (const [type, payload, why] of [
      [MoveCrane, { crane: notACrane, berth: 0 }, /must name an entity with Crane/],
      [MoveCrane, { crane: h.craneIds[0]!, berth: 1.5 }, /must be an integer/],
      [BuyCrane, { berth: 99 }, /must be <= 7/],
      [BuyCrane, {}, /missing required field "berth"/],
      [SetSpeed, { scale: Number.NaN }, /finite number/],
    ] as const) {
      const r = h.act(type as typeof BuyCrane, payload as never)
      expect(r.accepted, JSON.stringify(payload)).toBe(false)
      expect(r.reason).toMatch(why)
    }
    expect(h.world.time.tick).toBe(tick)
    expect(h.port(Stats).commands).toBe(handled)
  })

  it('count every command the port handled, carried out or refused', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: 1_000 })
    const before = h.port(Stats).commands
    h.act(SetSpeed, { scale: 4 })
    h.act(BuyCrane, { berth: 0 }) // refused: no cash
    expect(h.port(Stats).commands).toBe(before + 2)
    expect(h.world.time.scale).toBe(4)
  })
})
