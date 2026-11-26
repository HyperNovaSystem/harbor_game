import { describe, expect, it } from 'vitest'
import {
  AUTO_SERVICE_BELOW,
  GANG,
  HOUR,
  Ledger,
  MIN,
  Notice,
  ORDER_RULES,
  Orders,
  REPAIR_COST,
  REPAIR_STEPS,
  SERVICE_COST,
  SERVICE_STEPS,
  SLOW_REPAIR_STEPS,
  SetOrder,
  createHarbor,
  type Harbor,
} from '../src/index.js'
import { crane, violations } from './helpers.js'

/** What the port complained about: warnings and alarms raised for the harbour master. */
function complaints(h: Harbor): string[] {
  const out: string[] = []
  h.world.on(Notice, (e) => {
    if (e.tone === 'warn' || e.tone === 'bad') out.push(e.text)
  })
  return out
}

describe('standing orders', () => {
  it('are rules the world can describe', () => {
    const h = createHarbor({ scenario: 'bare' })
    const systems = h.world.describe().systems
    for (const rule of ORDER_RULES) {
      const system = systems.find((s) => s.name === `rule:${rule.name}`)
      expect(system?.meta).toEqual({ rule: rule.name })
      expect(system?.schedule).toBe('fixed')
    }
  })

  it('preventive maintenance sends a worn, idle crane for service — once', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: 50_000 })
    const nagged = complaints(h)
    const [craneId] = h.craneIds
    crane(h, craneId!).condition = AUTO_SERVICE_BELOW - 0.05
    h.run(5 * MIN)
    expect(crane(h, craneId!).state).toBe('idle') // the order is off by default

    expect(h.act(SetOrder, { order: 'autoService', enabled: true }).accepted).toBe(true)
    h.run(2 * MIN)
    expect(crane(h, craneId!).state).toBe('service')
    h.run(SERVICE_STEPS + 5 * MIN)
    expect(crane(h, craneId!).state).toBe('idle')
    expect(crane(h, craneId!).condition).toBe(1)
    expect(crane(h, craneId!).order).toBe('')
    expect(h.port(Ledger).total.repairs).toBe(SERVICE_COST) // paid for exactly once
    expect(nagged).toEqual([])
    expect(violations(h)).toEqual([])
  })

  it('leaves a crane alone while it is working or still in good shape', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [2], workers: 2 * GANG, cash: 50_000, ships: [{ teu: 40 }] })
    h.act(SetOrder, { order: 'autoService', enabled: true })
    const [worn, fresh] = h.craneIds
    h.run(30 * MIN)
    crane(h, worn!).condition = 0.3
    h.run(10 * MIN)
    expect(crane(h, worn!).state).toBe('cycling') // mid-ship: not interrupted
    expect(h.port(Ledger).total.repairs).toBe(0)
    h.run(HOUR) // ship done
    h.run(SERVICE_STEPS + 10 * MIN)
    expect(crane(h, worn!).condition).toBe(1)
    expect(crane(h, fresh!).condition).toBeLessThan(1)
    expect(h.port(Ledger).total.repairs).toBe(SERVICE_COST)
  })

  it('does not nag when the port cannot pay', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: SERVICE_COST - 1_000 })
    const nagged = complaints(h)
    h.act(SetOrder, { order: 'autoService', enabled: true })
    const [craneId] = h.craneIds
    crane(h, craneId!).condition = 0.2
    h.run(30 * MIN)
    expect(crane(h, craneId!).state).toBe('idle')
    expect(nagged).toEqual([])
    h.port(Ledger).cash = 20_000
    h.run(2 * MIN)
    expect(crane(h, craneId!).state).toBe('service')
  })

  it('rush repairs pay the works crew the moment a crane breaks', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: 50_000 })
    const nagged = complaints(h)
    h.act(SetOrder, { order: 'autoRepair', enabled: true })
    expect(h.port(Orders).autoRepair).toBe(true)
    const [craneId] = h.craneIds
    const k = crane(h, craneId!)
    k.state = 'broken'
    k.until = h.sim.now() + SLOW_REPAIR_STEPS
    h.run(2 * MIN)
    expect(crane(h, craneId!).until).toBeLessThanOrEqual(h.sim.now() + REPAIR_STEPS)
    expect(h.port(Ledger).total.repairs).toBe(REPAIR_COST)
    h.run(REPAIR_STEPS + MIN)
    expect(crane(h, craneId!).state).toBe('idle')
    expect(h.port(Ledger).total.repairs).toBe(REPAIR_COST)
    expect(nagged).toEqual([])
  })
})
