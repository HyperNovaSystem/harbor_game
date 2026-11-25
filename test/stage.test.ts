import { describe, expect, it } from 'vitest'
import { Has, createAgentBridge } from '@domecs/core'
import {
  Berth,
  COMMANDS,
  Container,
  Crane,
  FIXED_STEP,
  Focus,
  FocusBerth,
  GANG,
  HOUR,
  LISTED_SHIPS,
  Listed,
  MIN,
  OnStage,
  STAGE_CARRIERS,
  STEP_HZ,
  SetSpeed,
  Ship,
  Stats,
  SummonShip,
  Telemetry,
  Worker,
  createHarbor,
  type Harbor,
} from '../src/index.js'
import { berthId } from './helpers.js'

const staged = (h: Harbor) => h.world.listEntities([OnStage])
const stagedOf = (h: Harbor, type: Parameters<Harbor['world']['has']>[1]) => staged(h).filter((id) => h.world.has(id, type))

describe('selective rendering', () => {
  it('puts only the focused berth on stage', () => {
    const h = createHarbor({
      scenario: 'bare', sandbox: true, berths: [1, 1, 1], cranes: [2, 1, 2], workers: 60, warehouses: 3,
      ships: [{ teu: 30 }, { teu: 30 }, { teu: 30 }],
    })
    h.run(40 * MIN)
    // berth 1 is on stage by default
    const first = berthId(h, 0)
    expect(stagedOf(h, Berth)).toEqual([first])
    expect(stagedOf(h, Ship)).toEqual([h.world.getComponent(first, Berth)!.ship])
    for (const id of stagedOf(h, Crane)) expect(h.world.getComponent(id, Crane)!.berth).toBe(first)
    expect(stagedOf(h, Crane)).toHaveLength(2)
    for (const id of stagedOf(h, Container)) {
      const box = h.world.getComponent(id, Container)!
      const holderBerth =
        box.state === 'aboard' || box.state === 'claimed' ? h.world.getComponent(box.holder, Ship)!.berth
        : box.state === 'lifted' ? h.world.getComponent(box.holder, Crane)!.berth
        : box.state === 'hauled' ? h.world.getComponent(box.holder, Worker)!.berth
        : box.holder
      expect(holderBerth).toBe(first)
    }

    expect(h.act(FocusBerth, { index: 2 }).accepted).toBe(true)
    const third = berthId(h, 2)
    expect(h.world.getResource(Focus)!.berth).toBe(2)
    expect(stagedOf(h, Berth)).toEqual([third])
    expect(stagedOf(h, Crane)).toHaveLength(2)
    for (const id of stagedOf(h, Crane)) expect(h.world.getComponent(id, Crane)!.berth).toBe(third)
  })

  it('follows the focus even while the clock is stopped', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1, 1], cranes: [1, 1] })
    h.run(MIN)
    h.act(SetSpeed, { scale: 0 })
    expect(h.world.time.scale).toBe(0)
    h.act(FocusBerth, { index: 1 })
    expect(stagedOf(h, Berth)).toEqual([berthId(h, 1)])
    const now = h.sim.now()
    h.world.step(1) // a paused second: frames still render, the port does not move
    expect(h.sim.now()).toBe(now)
    h.act(SetSpeed, { scale: 1 })
    h.world.step(1)
    expect(h.sim.now()).toBe(now + STEP_HZ)
  })

  it('renders about 300 of the 20,000 entities of a hub port', () => {
    const h = createHarbor({ scenario: 'hub', seed: 2 })
    let peak = 0
    for (let i = 0; i < 90; i++) {
      h.run(MIN)
      peak = Math.max(peak, staged(h).length)
    }
    const telemetry = h.port(Telemetry)
    expect(telemetry.entities).toBeGreaterThan(18_000)
    expect(telemetry.staged).toBe(staged(h).length)
    expect(peak).toBeGreaterThan(60)
    expect(peak).toBeLessThanOrEqual(1 + 1 + 4 + 4 * GANG + 160 + 96 + 2 * STAGE_CARRIERS)
    // and the roadstead panel shows a couple of dozen of the two hundred ships
    expect(h.world.listEntities([Listed])).toHaveLength(LISTED_SHIPS)
    expect(h.world.query(Has(Ship)).size).toBeGreaterThan(150)
  })

  it('lists the head of the queue in order, anchored ships before those still sailing in', () => {
    const h = createHarbor({ scenario: 'bare', sandbox: true, berths: [0], ships: [{ teu: 5 }, { teu: 6 }, { teu: 7 }] })
    h.run(MIN)
    const ranked = h.world
      .listEntities([Listed])
      .map((id) => ({ rank: h.world.getComponent(id, Listed)!.rank, total: h.world.getComponent(id, Ship)!.total }))
      .sort((a, b) => a.rank - b.rank)
    expect(ranked.map((r) => r.total)).toEqual([5, 6, 7])
  })

  it('keeps presentation tags out of the save', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, ships: [{ teu: 9 }] })
    h.run(30 * MIN)
    expect(staged(h).length).toBeGreaterThan(5)
    const text = JSON.stringify(h.world.snapshot())
    expect(text).not.toContain('OnStage')
    expect(text).not.toContain('Listed')
    expect(text).not.toContain('Telemetry')
    expect(text).toContain('"Container"')
  })
})

describe('commands at the boundary', () => {
  it('rejects a malformed payload before it reaches the port', () => {
    const h = createHarbor({ seed: 1 })
    const tick = h.world.time.tick
    const r = h.world.action(FocusBerth, { indx: 2 } as never)
    expect(r.accepted).toBe(false)
    expect(r.reason).toMatch(/unknown field "indx"/)
    expect(h.world.time.tick).toBe(tick) // no tick was spent on it
    expect(h.world.action(SetSpeed, { scale: 'fast' } as never).accepted).toBe(false)
  })

  it('handles a burst of 2,000 commands in one tick without dropping one', () => {
    const h = createHarbor({ scenario: 'bare', sandbox: true, berths: [1] })
    for (let i = 0; i < 2_000; i++) h.world.emit(SummonShip, { teu: 2 })
    h.world.step(FIXED_STEP)
    expect(h.port(Stats).commands).toBe(2_000)
    expect(h.shipIds).toHaveLength(2_000)
    expect(h.containerIds).toHaveLength(4_000)
    expect(h.port(Stats).arrivals).toBe(2_000)
  })

  it('is operable by an agent through the bridge, by name', () => {
    const h = createHarbor({ seed: 1, cash: 500_000 })
    const bridge = createAgentBridge(h.world)
    const seen = bridge.observe().manifest
    const names = seen.events.map((e) => e.name)
    for (const cmd of COMMANDS) expect(names).toContain(cmd.name)
    const buy = seen.events.find((e) => e.name === 'BuyCrane')!
    expect(buy.description).toMatch(/Mk I crane/)
    expect(Object.keys(buy.fields)).toEqual(['berth'])
    expect(seen.components.map((c) => c.name)).toContain('Ship')

    const cranes = h.craneIds.length
    expect(bridge.act('BuyCrane', { berth: 1 }).accepted).toBe(true)
    expect(h.craneIds).toHaveLength(cranes + 1)
    expect(bridge.act('BuyCrane', { berth: '1' }).accepted).toBe(false)
    expect(bridge.act('BuyKrane', { berth: 1 }).accepted).toBe(false)
    bridge.step(HOUR / STEP_HZ)
    expect(h.sim.now()).toBeGreaterThan(6 * HOUR)
  })
})
