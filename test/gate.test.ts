import { describe, expect, it } from 'vitest'
import {
  BuildWarehouse,
  CARGO,
  COLD_REFIT_COST,
  Container,
  DAY,
  EXPRESS,
  GANG,
  Gate,
  HAUL_STEPS,
  HIRE_COST,
  HOUR,
  Hire,
  LANE_COST,
  LOAD_STEPS,
  Labor,
  Ledger,
  MAX_LANES,
  MAX_WORKERS,
  MIN,
  Orders,
  Port,
  REEFER,
  RefitWarehouse,
  SEVERANCE,
  SetOrder,
  Stats,
  TRAIN_CAPACITY,
  TRAIN_EVERY,
  TRUCK_STEPS,
  UpgradeGate,
  WAREHOUSE_CAPACITY,
  Warehouse,
  Worker,
  createHarbor,
  warehouseCost,
  yardCount,
  type Harbor,
} from '../src/index.js'
import { berth, cash, census, shed, stockSheds, violations } from './helpers.js'

/** A berth with `n` boxes already in the yard and nothing else going on. */
function yardOf(n: number, extra: Parameters<typeof createHarbor>[0] = {}): Harbor {
  const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, ships: [{ teu: n }], ...extra })
  h.run(2 * HOUR)
  expect(yardCount(berth(h, 0).yard)).toBe(n)
  expect(h.shipIds).toHaveLength(0)
  return h
}
const setKind = (h: Harbor, kind: number, count = Infinity): number[] => {
  const out: number[] = []
  for (const id of h.containerIds) {
    if (out.length >= count) break
    h.world.getComponent(id, Container)!.kind = kind
    out.push(id)
  }
  return out
}

describe('carriers and sheds', () => {
  it('haul landed boxes to a shed and come back for more', () => {
    const h = yardOf(8)
    h.act(BuildWarehouse, {})
    expect(h.warehouseIds).toHaveLength(1)
    h.run(MIN)
    expect(h.port(Labor).hauling).toBe(GANG) // every idle hand took a box
    expect(census(h).hauled).toBe(GANG)
    expect(violations(h)).toEqual([])

    h.run(HAUL_STEPS + MIN)
    expect(h.port(Stats).stored).toBe(GANG)
    expect(census(h).stored).toBe(GANG)
    const working = h.workerIds.map((id) => h.world.getComponent(id, Worker)!.job)
    expect(working.every((job) => job === 'return')).toBe(true)

    h.run(HOUR)
    expect(h.port(Stats).stored).toBe(8)
    expect(h.port(Labor).idle).toHaveLength(GANG)
    expect(yardCount(berth(h, 0).yard)).toBe(0)
    expect(violations(h)).toEqual([])
  })

  it('never overfill a shed: carriers on the way hold their space', () => {
    const h = yardOf(20, { workers: 40 })
    h.act(BuildWarehouse, {})
    const [shedId] = h.warehouseIds
    shed(h, shedId!).capacity = 6
    h.run(MIN)
    expect(shed(h, shedId!).inbound).toBe(6)
    expect(h.port(Labor).hauling).toBe(6)
    h.run(HOUR)
    expect(shed(h, shedId!).stock).toHaveLength(6)
    expect(yardCount(berth(h, 0).yard)).toBe(14) // the rest waits in the yard
    expect(violations(h)).toEqual([])
  })

  it('take reefers to a cold store, where they stop spoiling', () => {
    const h = yardOf(6, { stage: 2, cash: 500_000 })
    const boxes = setKind(h, REEFER)
    for (const id of boxes) h.world.getComponent(id, Container)!.spoilAt = h.sim.now() + 5 * HOUR
    h.act(BuildWarehouse, {}) // nearer, but warm
    h.act(BuildWarehouse, { cold: true })
    h.run(HOUR)
    const [warm, cold] = h.warehouseIds
    expect(shed(h, warm!).stock).toHaveLength(0)
    expect(shed(h, cold!).stock).toHaveLength(6)
    for (const id of boxes) expect(h.world.getComponent(id, Container)!.spoilAt).toBe(0)
  })

  it('but a cold store cannot save a reefer that spoiled on the way to it', () => {
    const h = yardOf(3, { stage: 2, cash: 500_000 })
    const boxes = setKind(h, REEFER)
    const deadline = h.sim.now() + 1 // gone before any carrier reaches it
    for (const id of boxes) h.world.getComponent(id, Container)!.spoilAt = deadline
    h.act(BuildWarehouse, { cold: true })
    h.run(HOUR)
    expect(shed(h, h.warehouseIds[0]!).stock).toHaveLength(3)
    for (const id of boxes) expect(h.world.getComponent(id, Container)!.spoilAt).toBe(deadline)
    h.act(UpgradeGate, { what: 'lane' })
    h.run(HOUR)
    expect(h.port(Stats).delivered).toBe(3)
    expect(h.port(Stats).spoiled).toBe(3)
    expect(h.port(Ledger).total.fees).toBe(0)
  })

  it('a cold refit stops the clock for the reefers inside still fresh, not for those already spoiled', () => {
    const h = yardOf(4, { stage: 2, cash: 500_000 })
    const boxes = setKind(h, REEFER)
    const soon = h.sim.now() + MIN
    const later = h.sim.now() + 10 * HOUR
    boxes.forEach((id, i) => (h.world.getComponent(id, Container)!.spoilAt = i < 2 ? soon : later))
    h.act(BuildWarehouse, {}) // warm: the clocks keep running inside
    h.run(HOUR)
    const [warm] = h.warehouseIds
    expect(shed(h, warm!).stock).toHaveLength(4)
    expect(h.act(RefitWarehouse, { warehouse: warm! }).accepted).toBe(true)
    expect(boxes.map((id) => h.world.getComponent(id, Container)!.spoilAt)).toEqual([soon, soon, 0, 0])
  })

  it('clear urgent cargo first when the standing order says so', () => {
    const firstHauled = (reeferFirst: boolean) => {
      const h = yardOf(12, { workers: GANG + 1 })
      h.act(SetOrder, { order: 'reeferFirst', enabled: reeferFirst })
      expect(h.port(Orders).reeferFirst).toBe(reeferFirst)
      // the newest box (top of the last stack to be started) is the express one
      const express = h.containerIds[h.containerIds.length - 1]!
      h.world.getComponent(express, Container)!.kind = EXPRESS
      h.world.getComponent(express, Container)!.since = h.sim.now()
      h.act(BuildWarehouse, {})
      h.act(Hire, { count: -GANG }) // one carrier: one choice
      h.run(MIN)
      return h.world.getComponent(express, Container)!.state
    }
    expect(firstHauled(true)).toBe('hauled')
    expect(firstHauled(false)).toBe('yard')
  })
})

describe('the gate', () => {
  it('releases a box only after customs, pays its fee and sees it off the port', () => {
    const h = yardOf(4, { cash: 100_000 })
    h.act(BuildWarehouse, {})
    h.act(UpgradeGate, { what: 'lane' })
    expect(h.port(Gate).lanes).toHaveLength(1)
    h.run(HAUL_STEPS + 2 * MIN)
    expect(census(h).stored).toBe(4)
    const fees = () => h.port(Ledger).total.fees
    h.run(CARGO[0]!.customs - 5 * MIN)
    expect(h.port(Stats).delivered).toBe(0) // still with customs
    h.run(6 * MIN + LOAD_STEPS)
    expect(h.port(Stats).delivered).toBe(1)
    expect(fees()).toBe(CARGO[0]!.fee)
    h.run(HOUR)
    expect(h.port(Stats).delivered).toBe(4)
    expect(fees()).toBe(4 * CARGO[0]!.fee)
    expect(h.containerIds).toHaveLength(0)
    expect(violations(h)).toEqual([])
  })

  it('moves one truck per lane per turn-round, so lanes set the pace', () => {
    const delivered = (lanes: number) => {
      const h = createHarbor({ scenario: 'bare', workers: 30, warehouses: 2, lanes, stored: 200 })
      h.run(2 * HOUR)
      return h.port(Stats).delivered
    }
    const perLane = (2 * HOUR) / TRUCK_STEPS // trucks one lane turns round in two hours
    const one = delivered(1)
    expect(one).toBeGreaterThanOrEqual(perLane - 2)
    expect(one).toBeLessThanOrEqual(perLane)
    expect(delivered(3)).toBeGreaterThanOrEqual(3 * one - 3)
  })

  it('is shut overnight until the night gate is built', () => {
    const overnight = (night: boolean) => {
      const h = createHarbor({ scenario: 'bare', workers: 20, warehouses: 2, lanes: 2, nightGate: night })
      h.run(23 * HOUR - h.sim.now()) // to 23:00, with nothing in the sheds
      stockSheds(h, 200)
      h.run(4 * HOUR)
      return h.port(Stats).delivered
    }
    expect(overnight(false)).toBe(0)
    expect(overnight(true)).toBeGreaterThan(100)
  })

  it('a train clears a batch at once, on its timetable', () => {
    const h = createHarbor({ scenario: 'bare', warehouses: 4, stored: 300, rail: true })
    h.run(TRAIN_EVERY - MIN)
    expect(h.port(Stats).delivered).toBe(0)
    h.run(2 * MIN)
    expect(h.port(Stats).delivered).toBe(TRAIN_CAPACITY)
    h.run(TRAIN_EVERY)
    expect(h.port(Stats).delivered).toBe(2 * TRAIN_CAPACITY)
    expect(violations(h)).toEqual([])
  })

  it('a reefer that sat too long earns nothing and costs reputation', () => {
    const h = yardOf(3, { cash: 100_000 })
    setKind(h, REEFER)
    const deadline = h.sim.now() + HOUR
    for (const id of h.containerIds) h.world.getComponent(id, Container)!.spoilAt = deadline
    h.act(BuildWarehouse, {}) // a warm shed: the clock keeps running
    h.run(2 * HOUR)
    const rep = h.port(Port).reputation
    h.act(UpgradeGate, { what: 'lane' })
    h.run(HOUR)
    expect(h.port(Stats).delivered).toBe(3)
    expect(h.port(Stats).spoiled).toBe(3)
    expect(h.port(Ledger).total.fees).toBe(0)
    expect(h.port(Port).reputation).toBeLessThan(rep)
  })

  it('sells lanes, the night gate and the rail spur — the last two once the charter allows', () => {
    const h = createHarbor({ scenario: 'bare', cash: 1_000_000 })
    const before = cash(h)
    expect(h.act(UpgradeGate, { what: 'lane' }).accepted).toBe(true)
    expect(cash(h)).toBe(before - LANE_COST)
    expect(h.act(UpgradeGate, { what: 'night' }).reason).toMatch(/Regional terminal/)
    expect(h.act(UpgradeGate, { what: 'rail' }).reason).toMatch(/Regional terminal/)

    const later = createHarbor({ scenario: 'bare', stage: 2, cash: 1_000_000 })
    expect(later.act(UpgradeGate, { what: 'night' }).accepted).toBe(true)
    expect(later.act(UpgradeGate, { what: 'night' }).reason).toMatch(/already works nights/)
    expect(later.act(UpgradeGate, { what: 'rail' }).accepted).toBe(true)
    expect(later.port(Gate).rail).toBe(true)
    expect(later.port(Gate).nextTrain).toBe(later.sim.now() + TRAIN_EVERY)
    for (let i = 0; i < MAX_LANES; i++) later.act(UpgradeGate, { what: 'lane' })
    expect(later.act(UpgradeGate, { what: 'lane' }).reason).toMatch(/every lane/)
  })
})

describe('sheds and staff', () => {
  it('builds warehouses at a rising price, cold stores once unlocked', () => {
    const h = createHarbor({ scenario: 'bare', cash: 1_000_000 })
    expect(h.act(BuildWarehouse, {}).accepted).toBe(true)
    expect(cash(h)).toBe(1_000_000 - warehouseCost(0))
    expect(shed(h, h.warehouseIds[0]!).capacity).toBe(WAREHOUSE_CAPACITY)
    expect(warehouseCost(1)).toBeGreaterThan(warehouseCost(0))
    expect(h.act(BuildWarehouse, { cold: true }).reason).toMatch(/Regional terminal/)
    expect(h.act(RefitWarehouse, { warehouse: h.warehouseIds[0]! }).reason).toMatch(/Regional terminal/)

    const later = createHarbor({ scenario: 'bare', stage: 2, warehouses: 1, cash: 1_000_000 })
    const [id] = later.warehouseIds
    expect(later.act(RefitWarehouse, { warehouse: id! }).accepted).toBe(true)
    expect(cash(later)).toBe(1_000_000 - COLD_REFIT_COST)
    expect(later.world.getComponent(id!, Warehouse)!.cold).toBe(true)
    expect(later.act(RefitWarehouse, { warehouse: id! }).reason).toMatch(/already a cold store/)
  })

  it('hires up to the limit and lays off only idle hands', () => {
    const h = createHarbor({ scenario: 'bare', workers: 10, cash: 1_000_000 })
    expect(h.act(Hire, { count: 5 }).accepted).toBe(true)
    expect(h.workerIds).toHaveLength(15)
    expect(cash(h)).toBe(1_000_000 - 5 * HIRE_COST)
    expect(h.act(Hire, { count: MAX_WORKERS }).accepted).toBe(true) // clamped to the limit
    expect(h.workerIds).toHaveLength(MAX_WORKERS)
    expect(h.act(Hire, { count: 1 }).reason).toMatch(/limit/)

    const before = cash(h)
    expect(h.act(Hire, { count: -20 }).accepted).toBe(true)
    expect(h.workerIds).toHaveLength(MAX_WORKERS - 20)
    expect(cash(h)).toBe(before - 20 * SEVERANCE)
    expect(violations(h)).toEqual([])

    const busy = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, ships: [{ teu: 30 }] })
    busy.run(30 * MIN)
    expect(busy.act(Hire, { count: -1 }).reason).toMatch(/Nobody is idle/)
    expect(busy.act(Hire, { count: 0 }).accepted).toBe(false)
    expect(busy.act(Hire, { count: 1.5 }).accepted).toBe(false)
  })

  it('the whole chain keeps its books straight for a day', () => {
    const h = createHarbor({ seed: 3, calm: true })
    for (let i = 0; i < 24; i++) {
      h.run(HOUR, 5 * MIN)
      expect(violations(h)).toEqual([])
    }
    const stats = h.port(Stats)
    expect(stats.arrivals).toBeGreaterThan(10)
    expect(stats.delivered).toBeGreaterThan(100)
    expect(h.sim.now()).toBe(6 * HOUR + DAY)
  })
})
