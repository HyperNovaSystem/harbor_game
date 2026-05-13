import { describe, expect, it } from 'vitest'
import { Has } from '@domecs/core'
import {
  AutosaveRequestedEvent,
  Berth,
  Container,
  Crane,
  FocusBerthEvent,
  ManualShipArrivalEvent,
  SetSpeedEvent,
  Ship,
  Stats,
  Viewport,
  Visible,
  createHarbor,
} from '../src/index.js'

function countContainers(refs: ReturnType<typeof createHarbor>, state: 'aboard' | 'yard' | 'warehouse' | 'delivered'): number {
  let n = 0
  for (const id of refs.containerIds) {
    const c = refs.world.getComponent(id, Container)
    if (c?.state === state) n++
  }
  return n
}

describe('Harbor Authority exemplar', () => {
  it('builds the management-sim entity mix from exemplar #2', () => {
    const refs = createHarbor({
      seed: 1,
      berthCount: 3,
      warehouseCount: 4,
      craneCount: 5,
      workerCount: 7,
      shipCount: 11,
      containerCount: 101,
      headless: true,
    })

    expect(refs.berthIds).toHaveLength(3)
    expect(refs.warehouseIds).toHaveLength(4)
    expect(refs.craneIds).toHaveLength(5)
    expect(refs.workerIds).toHaveLength(7)
    expect(refs.shipIds).toHaveLength(11)
    expect(refs.containerIds).toHaveLength(101)
    expect(refs.world.query(Has(Ship)).size).toBe(11)
    expect(refs.world.query(Has(Container)).size).toBe(101)
  })

  it('uses scaledDelta, so 4x speed unloads faster than 1x', () => {
    const refs = createHarbor({
      seed: 2,
      berthCount: 1,
      warehouseCount: 1,
      craneCount: 1,
      workerCount: 0,
      shipCount: 1,
      containerCount: 20,
      shipArrivalRatePerMinute: 0,
      autosaveEverySec: 9999,
      headless: true,
    })
    const crane = refs.world.getComponent(refs.craneIds[0]!, Crane)
    expect(crane).toBeDefined()
    crane!.throughputPerSec = 2
    refs.world.markChanged(refs.craneIds[0]!, Crane)

    refs.world.step(1)
    const after1x = countContainers(refs, 'yard')

    refs.world.emit(SetSpeedEvent, { scale: 4 })
    refs.world.step(1 / 60) // apply speed event
    refs.world.step(1)
    const after4x = countContainers(refs, 'yard')

    expect(after1x).toBeGreaterThanOrEqual(2)
    expect(after4x - after1x).toBeGreaterThanOrEqual(7)
  })

  it('keeps rendering selective: only the focused berth gets Visible components', () => {
    const refs = createHarbor({
      seed: 3,
      berthCount: 4,
      warehouseCount: 10,
      craneCount: 8,
      workerCount: 50,
      shipCount: 40,
      containerCount: 800,
      visibleContainerLimit: 30,
      headless: true,
    })
    refs.world.step(1)
    const stats = refs.world.getComponent(refs.harborId, Stats)!

    expect(stats.totalEntities).toBeGreaterThan(850)
    expect(stats.renderedEntities).toBeLessThanOrEqual(1 + 1 + 2 + 30 + 6)

    refs.world.emit(FocusBerthEvent, { index: 2 })
    refs.world.step(1 / 60)
    const vp = refs.world.getComponent(refs.harborId, Viewport)!
    expect(vp.focusedBerth).toBe(2)
    expect(refs.world.query(Has(Visible)).size).toBeLessThan(80)
  })

  it('handles burst arrival events without dropping any', () => {
    const refs = createHarbor({
      seed: 4,
      berthCount: 1,
      warehouseCount: 1,
      craneCount: 1,
      workerCount: 0,
      shipCount: 0,
      containerCount: 0,
      containersPerShip: 3,
      shipArrivalRatePerMinute: 0,
      headless: true,
    })

    for (let i = 0; i < 25; i++) refs.world.emit(ManualShipArrivalEvent, { containers: 3 })
    refs.world.step(1 / 60)

    const stats = refs.world.getComponent(refs.harborId, Stats)!
    expect(stats.totalArrivals).toBe(25)
    expect(stats.eventsHandled).toBe(25)
    expect(refs.shipIds).toHaveLength(25)
    expect(refs.containerIds).toHaveLength(75)
  })

  it('autosaves with transient UI state omitted from the snapshot', () => {
    const refs = createHarbor({
      seed: 5,
      berthCount: 1,
      warehouseCount: 1,
      craneCount: 1,
      workerCount: 0,
      shipCount: 2,
      containerCount: 10,
      autosaveEverySec: 9999,
      headless: true,
    })

    refs.world.emit(AutosaveRequestedEvent, {})
    refs.world.step(1 / 60)
    refs.world.step(1 / 60)

    const stats = refs.world.getComponent(refs.harborId, Stats)!
    expect(stats.lastAutosaveBytes).toBeGreaterThan(1000)

    const snapshot = refs.world.snapshot()
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain('Visible')
    expect(serialized).not.toContain('Viewport')
    expect(serialized).toContain('Container')
    expect(serialized).toContain('Ship')
  })

  it('frees berths when ships finish unloading', () => {
    const refs = createHarbor({
      seed: 6,
      berthCount: 1,
      warehouseCount: 1,
      craneCount: 1,
      workerCount: 0,
      shipCount: 1,
      containerCount: 2,
      shipArrivalRatePerMinute: 0,
      headless: true,
    })
    const berthId = refs.berthIds[0]!
    const craneId = refs.craneIds[0]!
    const crane = refs.world.getComponent(craneId, Crane)!
    crane.throughputPerSec = 10
    refs.world.markChanged(craneId, Crane)

    refs.world.step(1)

    const berth = refs.world.getComponent(berthId, Berth)!
    const stats = refs.world.getComponent(refs.harborId, Stats)!
    expect(berth.state).toBe('open')
    expect(stats.departed).toBe(1)
    expect(countContainers(refs, 'yard')).toBe(2)
  })
})
