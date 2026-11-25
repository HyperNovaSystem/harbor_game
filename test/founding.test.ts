import { describe, expect, it } from 'vitest'
import {
  Berth,
  Charter,
  Clock,
  Gate,
  Labor,
  Ledger,
  Port,
  START_CASH,
  START_STEP,
  Ship,
  Warehouse,
  createHarbor,
} from '../src/index.js'
import { census, violations } from './helpers.js'

describe('founding a port', () => {
  it('career opens a small, sound port at 06:00 on day one', () => {
    const h = createHarbor({ seed: 1 })
    expect(h.berthIds).toHaveLength(8)
    expect(h.berthIds.map((id) => h.world.getComponent(id, Berth)!.level)).toEqual([1, 1, 0, 0, 0, 0, 0, 0])
    expect(h.craneIds).toHaveLength(3)
    expect(h.workerIds).toHaveLength(48)
    expect(h.warehouseIds).toHaveLength(4)
    expect(h.port(Gate).lanes).toHaveLength(2)
    expect(h.port(Ledger).cash).toBe(START_CASH)
    expect(h.port(Clock).step).toBe(START_STEP)
    expect(h.port(Labor).idle).toHaveLength(48)
    expect(h.port(Charter).stage).toBe(0)
    expect(h.port(Port).sandbox).toBe(false)
    expect(violations(h)).toEqual([])
  })

  it('hub lays out the entity mix of exemplar #2: about 20,000 entities', () => {
    const h = createHarbor({ scenario: 'hub', seed: 2 })
    expect(h.berthIds).toHaveLength(8)
    expect(h.craneIds).toHaveLength(12)
    expect(h.workerIds).toHaveLength(500)
    expect(h.warehouseIds).toHaveLength(40)
    expect(h.shipIds).toHaveLength(200)
    const boxes = census(h)
    expect(boxes.stored + boxes.yard).toBe(5_000)
    expect(boxes.aboard).toBeGreaterThan(12_000)
    const total = 1 + 8 + 12 + 500 + 40 + 200 + h.containerIds.length
    expect(total).toBeGreaterThan(18_000)
    expect(total).toBeLessThan(26_000)
    expect(h.warehouseIds.filter((id) => h.world.getComponent(id, Warehouse)!.cold)).toHaveLength(8)
    expect(h.port(Port).sandbox).toBe(true)
    expect(violations(h)).toEqual([])
  })

  it('bare gives a test exactly what it asks for', () => {
    const h = createHarbor({
      scenario: 'bare', berths: [2, 0, 1], cranes: [1, 0, 2], workers: 9, warehouses: 3,
      coldWarehouses: 1, lanes: 1, cash: 5, ships: [{ teu: 7 }, { teu: 60, klass: 1 }],
    })
    expect(h.craneIds).toHaveLength(3)
    expect(h.workerIds).toHaveLength(9)
    expect(h.shipIds).toHaveLength(2)
    expect(h.containerIds).toHaveLength(67)
    expect(h.port(Ledger).cash).toBe(5)
    expect(h.port(Port).arrivals).toBe(false)
    expect(violations(h)).toEqual([])
  })

  it('the same seed founds the same port', () => {
    const names = (seed: number) => {
      const h = createHarbor({ scenario: 'hub', seed })
      return h.shipIds.slice(0, 5).map((id) => h.world.getComponent(id, Ship)!.name)
    }
    expect(names(11)).toEqual(names(11))
    expect(names(11)).not.toEqual(names(12))
  })
})
