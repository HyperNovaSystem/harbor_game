import { describe, expect, it } from 'vitest'
import {
  BuildBerth,
  BuyCrane,
  CRANE_COST,
  CRANE_CYCLE,
  CRANE_MOVE_STEPS,
  Container,
  Crane,
  EXPEDITE_COST_PER_TEU,
  Expedite,
  GANG,
  HOUR,
  Hire,
  Labor,
  MIN,
  MoveCrane,
  REPAIR_COST,
  REPAIR_STEPS,
  RepairCrane,
  SERVICE_COST,
  SERVICE_STEPS,
  SLOW_REPAIR_STEPS,
  ServiceCrane,
  Stats,
  UpgradeBerth,
  UpgradeCrane,
  Weather,
  YARD_SLOTS,
  berthBuildCost,
  berthUpgradeCost,
  craneUpgradeCost,
  createHarbor,
  yardCount,
  type Harbor,
} from '../src/index.js'
import { berth, berthId, cash, census, crane, ship, violations } from './helpers.js'

/** Run until the first ship is alongside. */
function alongside(h: Harbor): number {
  const [id] = h.shipIds
  for (let i = 0; i < 100 && ship(h, id!).state !== 'berthed'; i++) h.run(MIN)
  expect(ship(h, id!).state).toBe('berthed')
  return id!
}

describe('cranes', () => {
  it('lifts one box per cycle of its mark', () => {
    const lifted = (tier: number) => {
      const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], craneTier: tier, workers: GANG, ships: [{ teu: 40 }] })
      alongside(h)
      const before = h.port(Stats).unloaded
      h.run(10 * CRANE_CYCLE[1])
      return h.port(Stats).unloaded - before
    }
    expect(lifted(1)).toBeGreaterThanOrEqual(9)
    expect(lifted(1)).toBeLessThanOrEqual(10)
    expect(lifted(2)).toBeGreaterThan(lifted(1))
    expect(lifted(3)).toBeGreaterThan(lifted(2))
  })

  it('two cranes share a ship without ever taking the same box', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [2], workers: 2 * GANG, ships: [{ teu: 31 }] })
    alongside(h)
    for (let i = 0; i < 50; i++) {
      h.run(MIN)
      expect(violations(h)).toEqual([])
    }
    expect(h.port(Stats).unloaded).toBe(31)
    expect(census(h).yard).toBe(31)
    for (const id of h.craneIds) expect(crane(h, id).moves).toBeGreaterThan(10)
  })

  it('takes the top tier of the deck first and stacks the yard evenly', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, ships: [{ teu: 12 }] })
    const id = alongside(h)
    h.run(3 * CRANE_CYCLE[1])
    // the hold is a stack: what is left is the lowest slots
    expect(ship(h, id).hold.length).toBeLessThan(12)
    expect(ship(h, id).hold.every((box, slot) => h.world.getComponent(box, Container)!.slot === slot)).toBe(true)
    const yard = berth(h, 0).yard
    // one layer across the columns before a second tier starts
    expect(yard[0]).not.toBe(0)
    expect(yard[1]).toBe(0)
  })

  it('stops when the yard is full and carries on once carriers clear it', () => {
    const h = createHarbor({
      scenario: 'bare', berths: [2], cranes: [1], craneTier: 3, workers: GANG, warehouses: 1, cash: 100_000,
      ships: [{ teu: 90, klass: 1 }],
    })
    const id = alongside(h)
    h.run(2 * HOUR)
    const [craneId] = h.craneIds
    expect(crane(h, craneId!).state).toBe('blocked')
    expect(yardCount(berth(h, 0).yard)).toBe(YARD_SLOTS[2])
    expect(ship(h, id).hold).toHaveLength(90 - YARD_SLOTS[2])
    expect(violations(h)).toEqual([])

    expect(h.act(Hire, { count: 12 }).accepted).toBe(true)
    h.run(HOUR)
    expect(h.port(Stats).unloaded).toBe(90)
    expect(h.shipIds).toHaveLength(0)
    expect(violations(h)).toEqual([])
  })

  it('will not lift without a full gang, and gives the gang back when the ship sails', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG - 1, cash: 10_000, ships: [{ teu: 6 }] })
    alongside(h)
    h.run(5 * MIN)
    const [craneId] = h.craneIds
    expect(crane(h, craneId!).state).toBe('unmanned')
    expect(h.port(Stats).unloaded).toBe(0)

    h.act(Hire, { count: 1 })
    h.run(2 * MIN)
    expect(crane(h, craneId!).state).toBe('cycling')
    expect(crane(h, craneId!).gang).toHaveLength(GANG)
    expect(h.port(Labor).gangs).toBe(GANG)
    expect(h.port(Labor).idle).toHaveLength(0)

    h.run(HOUR)
    expect(h.shipIds).toHaveLength(0)
    expect(crane(h, craneId!).state).toBe('idle')
    expect(crane(h, craneId!).gang).toHaveLength(0)
    expect(h.port(Labor).idle).toHaveLength(GANG)
    expect(violations(h)).toEqual([])
  })

  it('wears with every lift, and a worn crane breaks down', () => {
    const h = createHarbor({
      scenario: 'bare', sandbox: true, berths: [1], cranes: [1], craneTier: 3, workers: GANG + 20, warehouses: 4,
      ships: [{ teu: 44 }, { teu: 44 }, { teu: 44 }, { teu: 44 }],
    })
    const [craneId] = h.craneIds
    alongside(h)
    h.run(5 * CRANE_CYCLE[3])
    expect(crane(h, craneId!).condition).toBeLessThan(1)
    expect(crane(h, craneId!).condition).toBeGreaterThan(0.98)

    crane(h, craneId!).condition = 0.02 // on its last legs
    let broke = -1
    for (let i = 0; i < 600 && broke < 0; i++) {
      h.run(MIN)
      if (crane(h, craneId!).state === 'broken') broke = h.sim.now()
    }
    expect(broke).toBeGreaterThan(0)
    expect(crane(h, craneId!).gang).toHaveLength(0)
    const unloaded = h.port(Stats).unloaded
    h.run(HOUR)
    expect(h.port(Stats).unloaded).toBe(unloaded) // nothing moves on a broken crane
    expect(violations(h)).toEqual([])

    // left alone, the works crew gets to it eventually
    h.run(SLOW_REPAIR_STEPS)
    expect(crane(h, craneId!).state).not.toBe('broken')
    expect(crane(h, craneId!).condition).toBeGreaterThan(0.9)
  })

  it('a rush repair costs money and saves hours', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: 20_000 })
    const [craneId] = h.craneIds
    expect(h.act(RepairCrane, { crane: craneId! }).reason).toMatch(/not broken/)
    const k = crane(h, craneId!)
    k.state = 'broken'
    k.until = h.sim.now() + SLOW_REPAIR_STEPS
    const before = cash(h)
    expect(h.act(RepairCrane, { crane: craneId! }).accepted).toBe(true)
    expect(cash(h)).toBe(before - REPAIR_COST)
    expect(h.act(RepairCrane, { crane: craneId! }).reason).toMatch(/already on it/)
    h.run(REPAIR_STEPS + MIN)
    expect(crane(h, craneId!).state).toBe('idle')
    expect(crane(h, craneId!).condition).toBe(1)
  })

  it('services an idle crane back to new, but not one in mid-lift', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, cash: 10_000, ships: [{ teu: 30 }] })
    const [craneId] = h.craneIds
    expect(h.act(ServiceCrane, { crane: craneId! }).reason).toMatch(/needs no service/)
    alongside(h)
    h.run(2 * CRANE_CYCLE[1])
    expect(h.act(ServiceCrane, { crane: craneId! }).reason).toMatch(/busy/)

    h.run(2 * HOUR) // ship done, crane idle and a little worn
    expect(crane(h, craneId!).state).toBe('idle')
    const before = cash(h)
    expect(h.act(ServiceCrane, { crane: craneId! }).accepted).toBe(true)
    expect(cash(h)).toBe(before - SERVICE_COST)
    expect(crane(h, craneId!).state).toBe('service')
    h.run(SERVICE_STEPS + MIN)
    expect(crane(h, craneId!).state).toBe('idle')
    expect(crane(h, craneId!).condition).toBe(1)
  })

  it('stows for a storm and picks up where it left off', () => {
    const h = createHarbor({ scenario: 'bare', calm: false, berths: [1], cranes: [1], workers: GANG, ships: [{ teu: 30 }] })
    const id = alongside(h)
    h.run(3 * CRANE_CYCLE[1])
    const weather = h.port(Weather)
    weather.kind = 'storm'
    weather.until = h.sim.now() + HOUR
    weather.next = 'clear'
    h.run(10 * MIN)
    const [craneId] = h.craneIds
    expect(crane(h, craneId!).state).toBe('stowed')
    expect(crane(h, craneId!).load).toBeNull() // the lift in hand was finished first
    const left = ship(h, id).hold.length
    h.run(40 * MIN)
    expect(ship(h, id).hold).toHaveLength(left)
    h.run(30 * MIN)
    expect(ship(h, id).hold.length).toBeLessThan(left)
    expect(violations(h)).toEqual([])
  })

  it('overtime works a ship faster, for a price per box', () => {
    const run = (expedite: boolean) => {
      const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, cash: 50_000, ships: [{ teu: 30 }] })
      const id = alongside(h)
      const before = cash(h)
      if (expedite) {
        expect(h.act(Expedite, { ship: id }).accepted).toBe(true)
        expect(cash(h)).toBeCloseTo(before - (ship(h, id).hold.length + ship(h, id).inFlight) * EXPEDITE_COST_PER_TEU, 0)
        expect(h.act(Expedite, { ship: id }).reason).toMatch(/already on overtime/)
      }
      h.run(10 * CRANE_CYCLE[1])
      return h.port(Stats).unloaded
    }
    expect(run(true)).toBeGreaterThan(run(false) + 3)
  })

  it('buys a crane if there is cash and room on the rails', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: CRANE_COST * 2 + 10 })
    expect(h.act(BuyCrane, { berth: 0 }).accepted).toBe(true)
    expect(h.craneIds).toHaveLength(2)
    expect(cash(h)).toBe(CRANE_COST + 10)
    const r = h.act(BuyCrane, { berth: 0 }) // a level 1 berth carries two
    expect(r.accepted).toBe(false)
    expect(r.reason).toMatch(/room for 2/)
    expect(h.act(BuyCrane, { berth: 3 }).reason).toMatch(/not open/)
    expect(cash(h)).toBe(CRANE_COST + 10)

    const poor = createHarbor({ scenario: 'bare', berths: [1], cash: 10 })
    expect(poor.act(BuyCrane, { berth: 0 }).reason).toMatch(/Not enough cash/)
    expect(poor.craneIds).toHaveLength(0)
  })

  it('moves an idle crane along the quay, and it is out of action on the way', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1, 1, 1], cranes: [2, 0, 2] })
    const [first] = h.craneIds
    expect(h.act(MoveCrane, { crane: first!, berth: 2 }).reason).toMatch(/no room/)
    expect(h.act(MoveCrane, { crane: first!, berth: 0 }).reason).toMatch(/already there/)
    expect(h.act(MoveCrane, { crane: first!, berth: 1 }).accepted).toBe(true)
    expect(crane(h, first!).state).toBe('moving')
    expect(crane(h, first!).berth).toBe(berthId(h, 1))
    h.run(CRANE_MOVE_STEPS - MIN)
    expect(crane(h, first!).state).toBe('moving')
    h.run(2 * MIN)
    expect(crane(h, first!).state).toBe('idle')
    expect(violations(h)).toEqual([])
  })

  it('will not move the last crane away from a ship alongside', () => {
    const h = createHarbor({ scenario: 'bare', calm: false, berths: [1, 1], cranes: [1, 0], workers: GANG, ships: [{ teu: 20 }] })
    alongside(h)
    // a storm stows the crane between lifts: at rest, but the ship still needs it
    const weather = h.port(Weather)
    weather.kind = 'storm'
    weather.until = h.sim.now() + HOUR
    weather.next = 'clear'
    h.run(5 * MIN)
    const [only] = h.craneIds
    expect(crane(h, only!).state).toBe('stowed')
    expect(h.act(MoveCrane, { crane: only!, berth: 1 }).reason).toMatch(/no other crane/)
  })

  it('refits a crane to the next mark once the charter allows it', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], cash: 500_000 })
    const [craneId] = h.craneIds
    expect(h.act(UpgradeCrane, { crane: craneId! }).reason).toMatch(/next charter milestone/)

    const later = createHarbor({ scenario: 'bare', stage: 1, berths: [1], cranes: [1], cash: 500_000 })
    const [id] = later.craneIds
    expect(later.act(UpgradeCrane, { crane: id! }).accepted).toBe(true)
    expect(cash(later)).toBe(500_000 - craneUpgradeCost(1))
    expect(later.world.getComponent(id!, Crane)!.tier).toBe(2)
    expect(later.world.getComponent(id!, Crane)!.state).toBe('service')
    later.run(SERVICE_STEPS + MIN)
    expect(later.act(UpgradeCrane, { crane: id! }).reason).toMatch(/next charter milestone/)
  })
})

describe('berths', () => {
  it('opens a closed berth for a price that climbs with the quay', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1, 1], cash: 1_000_000 })
    const first = berthBuildCost(2)
    expect(h.act(BuildBerth, { berth: 2 }).accepted).toBe(true)
    expect(cash(h)).toBe(1_000_000 - first)
    expect(berth(h, 2).level).toBe(1)
    expect(berth(h, 2).state).toBe('free')
    expect(berth(h, 2).yard).toHaveLength(YARD_SLOTS[1])
    expect(berthBuildCost(3)).toBeGreaterThan(first)
    expect(h.act(BuildBerth, { berth: 2 }).reason).toMatch(/already open/)
    expect(violations(h)).toEqual([])
  })

  it('deepens an empty berth, keeping what stands in the yard', () => {
    const h = createHarbor({ scenario: 'bare', stage: 1, berths: [1], cranes: [1], workers: GANG, cash: 1_000_000, ships: [{ teu: 20 }] })
    alongside(h)
    expect(h.act(UpgradeBerth, { berth: 0 }).reason).toMatch(/berth empty/)
    h.run(2 * HOUR)
    expect(h.shipIds).toHaveLength(0)
    const stacked = yardCount(berth(h, 0).yard)
    expect(stacked).toBe(20)

    const before = cash(h)
    expect(h.act(UpgradeBerth, { berth: 0 }).accepted).toBe(true)
    expect(cash(h)).toBe(before - berthUpgradeCost(1))
    expect(berth(h, 0).level).toBe(2)
    expect(berth(h, 0).yard).toHaveLength(YARD_SLOTS[2])
    expect(yardCount(berth(h, 0).yard)).toBe(stacked)
    expect(violations(h)).toEqual([])
    // level 3 is a later milestone
    expect(h.act(UpgradeBerth, { berth: 0 }).reason).toMatch(/next charter milestone/)
  })

  it('a deeper berth takes the bigger ship', () => {
    const h = createHarbor({ scenario: 'bare', stage: 1, berths: [1], cranes: [1], cash: 1_000_000, ships: [{ teu: 60, klass: 1 }] })
    h.run(5 * MIN)
    expect(berth(h, 0).state).toBe('free')
    h.act(UpgradeBerth, { berth: 0 })
    h.run(2 * MIN)
    expect(berth(h, 0).state).toBe('reserved')
  })
})
