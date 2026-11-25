import { describe, expect, it } from 'vitest'
import {
  AssignBerth,
  BuyCrane,
  HOUR,
  INBOUND_STEPS,
  MARK_TURNED_AWAY,
  MIN,
  PATIENCE,
  Port,
  REP_SMOOTHING,
  SHIP_CLASSES,
  STEP_HZ,
  SetPolicy,
  SetSpeed,
  Ship,
  Stats,
  SummonShip,
  TurnAway,
  Weather,
  createHarbor,
} from '../src/index.js'
import { berth, berthId, ship, violations } from './helpers.js'

const FEEDER = SHIP_CLASSES[0]!

describe('traffic', () => {
  it('berths a waiting ship, and frees the berth when she sails', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: 12, warehouses: 1, lanes: 1, ships: [{ teu: 3 }] })
    const [id] = h.shipIds
    expect(ship(h, id!).state).toBe('anchored')

    h.run(MIN) // the dispatcher looks once a port minute
    expect(ship(h, id!).state).toBe('docking')
    expect(berth(h, 0).state).toBe('reserved')
    expect(berth(h, 0).ship).toBe(id)

    h.run(FEEDER.dockSteps)
    expect(ship(h, id!).state).toBe('berthed')
    expect(berth(h, 0).state).toBe('occupied')
    expect(h.port(Stats).berthed).toBe(1)

    h.run(HOUR)
    expect(h.shipIds).toHaveLength(0)
    expect(berth(h, 0).state).toBe('free')
    expect(berth(h, 0).ship).toBeNull()
    expect(h.port(Stats).departed).toBe(1)
    expect(violations(h)).toEqual([])
  })

  it('never puts a ship in a berth too shallow for her', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1, 2], cranes: [1, 1], ships: [{ teu: 60, klass: 1 }, { teu: 60, klass: 1 }] })
    h.run(5 * MIN)
    const states = h.shipIds.map((id) => ship(h, id))
    expect(states.filter((s) => s.state === 'docking')).toHaveLength(1)
    expect(berth(h, 0).state).toBe('free')
    expect(berth(h, 1).state).toBe('reserved')
  })

  it('fills the shallow berth first so the deep one stays free for a big ship', () => {
    const h = createHarbor({ scenario: 'bare', berths: [3, 1], cranes: [1, 1], ships: [{ teu: 30 }] })
    h.run(2 * MIN)
    expect(berth(h, 1).state).toBe('reserved')
    expect(berth(h, 0).state).toBe('free')
  })

  it('serves the queue by the chosen policy', () => {
    const order = (policy: 'fifo' | 'smallest' | 'largest' | 'express') => {
      const h = createHarbor({
        scenario: 'bare', sandbox: true, berths: [1], cranes: [1],
        ships: [{ teu: 30 }, { teu: 10 }, { teu: 40 }, { teu: 20, charter: true }],
      })
      expect(h.act(SetPolicy, { policy }).accepted).toBe(true)
      h.run(2 * MIN)
      return h.shipIds.map((id) => ship(h, id)).find((s) => s.state === 'docking')!.total
    }
    expect(order('fifo')).toBe(30)
    expect(order('smallest')).toBe(10)
    expect(order('largest')).toBe(40)
    expect(order('express')).toBe(20)
  })

  it('honours a berth promised to a ship over the queue order', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], ships: [{ teu: 30 }, { teu: 10 }] })
    const [, second] = h.shipIds
    expect(h.act(AssignBerth, { ship: second!, berth: 0 }).accepted).toBe(true)
    h.run(2 * MIN)
    expect(ship(h, second!).state).toBe('docking')
    // releasing a promise is a command too
    const [first] = h.shipIds
    expect(h.act(AssignBerth, { ship: first!, berth: 0 }).accepted).toBe(true)
    expect(ship(h, first!).pin).toBe(berthId(h, 0))
    expect(h.act(AssignBerth, { ship: first!, berth: -1 }).accepted).toBe(true)
    expect(ship(h, first!).pin).toBeNull()
  })

  it('refuses a promise the berth cannot keep, and says why', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], ships: [{ teu: 60, klass: 1 }] })
    const [id] = h.shipIds
    const r = h.act(AssignBerth, { ship: id!, berth: 0 })
    expect(r.accepted).toBe(false)
    expect(r.reason).toMatch(/too shallow/)
    expect(h.act(AssignBerth, { ship: id!, berth: 5 }).reason).toMatch(/not open/)
    expect(h.act(AssignBerth, { ship: 99_999, berth: 0 }).reason).toMatch(/not waiting/)
  })

  it('an inbound ship anchors after her passage and only then counts as an arrival', () => {
    const h = createHarbor({ seed: 5, arrivalScale: 40, calm: true })
    h.run(10 * MIN)
    const inbound = h.shipIds.map((id) => ship(h, id)).filter((s) => s.state === 'inbound')
    expect(inbound.length).toBeGreaterThan(0)
    const before = h.port(Stats).arrivals
    h.run(INBOUND_STEPS + MIN)
    expect(h.port(Stats).arrivals).toBeGreaterThan(before)
    expect(violations(h)).toEqual([])
  })

  it('a ship left at anchor too long gives up, and the port pays in reputation', () => {
    const h = createHarbor({ scenario: 'bare', berths: [0], ships: [{ teu: 12 }] })
    const rep = h.port(Port).reputation
    h.run(PATIENCE * FEEDER.laytime - MIN)
    expect(h.shipIds).toHaveLength(1)
    h.run(2 * MIN)
    expect(h.shipIds).toHaveLength(0)
    expect(h.containerIds).toHaveLength(0)
    expect(h.port(Stats).diverted).toBe(1)
    expect(h.port(Port).reputation).toBeLessThan(rep)
  })

  it('sandbox ships wait for ever', () => {
    const h = createHarbor({ scenario: 'bare', sandbox: true, berths: [0], ships: [{ teu: 4 }] })
    h.run(3 * PATIENCE * FEEDER.laytime)
    expect(h.shipIds).toHaveLength(1)
  })

  it('turning a ship away costs less than letting her give up', () => {
    const h = createHarbor({ scenario: 'bare', berths: [0], ships: [{ teu: 12 }] })
    const rep = h.port(Port).reputation
    const [id] = h.shipIds
    expect(h.act(TurnAway, { ship: id! }).accepted).toBe(true)
    expect(h.shipIds).toHaveLength(0)
    expect(h.containerIds).toHaveLength(0)
    expect(h.port(Port).reputation).toBeCloseTo(rep + (MARK_TURNED_AWAY - rep) * REP_SMOOTHING, 9)
    expect(h.port(Stats).turnedAway).toBe(1)
    expect(h.act(TurnAway, { ship: id! }).accepted).toBe(false)
  })

  it('nothing moves in a storm, and the laytime clock stops with it', () => {
    const h = createHarbor({ scenario: 'bare', calm: false, berths: [1], cranes: [1], ships: [{ teu: 5 }] })
    const weather = h.port(Weather)
    weather.kind = 'storm'
    weather.until = h.sim.now() + 3 * HOUR
    weather.next = 'clear'
    h.run(2 * HOUR)
    const [id] = h.shipIds
    expect(ship(h, id!).state).toBe('anchored')
    // two hours at anchor, none of them on the clock
    expect(h.sim.waited(ship(h, id!))).toBeLessThan(5 * MIN)
    h.run(HOUR + 5 * MIN)
    expect(h.port(Weather).kind).toBe('clear')
    expect(['docking', 'berthed']).toContain(ship(h, id!).state)
  })

  it('runs on scaled time: at 4× the port gets four times as far per second', () => {
    const steps = (scale: number) => {
      const h = createHarbor({ scenario: 'bare' })
      h.act(SetSpeed, { scale })
      const t0 = h.sim.now()
      for (let i = 0; i < 30; i++) h.world.step(1 / 30) // one wall second at 30 fps
      return h.sim.now() - t0
    }
    expect(steps(1)).toBe(STEP_HZ)
    expect(steps(4)).toBe(4 * STEP_HZ)
    expect(steps(64)).toBe(64 * STEP_HZ)
    expect(steps(0)).toBe(0)
  })

  it('sends no ship to a berth without a crane to work her', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1, 1], cranes: [0, 1], cash: 200_000, ships: [{ teu: 8 }, { teu: 8 }] })
    h.run(3 * MIN)
    expect(berth(h, 0).state).toBe('free')
    expect(berth(h, 1).state).toBe('reserved')
    expect(h.act(BuyCrane, { berth: 0 }).accepted).toBe(true)
    h.run(2 * MIN)
    expect(berth(h, 0).state).toBe('reserved')
  })

  it('summoning ships is a sandbox privilege', () => {
    const career = createHarbor({ seed: 1 })
    expect(career.act(SummonShip, { teu: 10 }).accepted).toBe(false)
    const sandbox = createHarbor({ scenario: 'bare', sandbox: true, berths: [1] })
    expect(sandbox.act(SummonShip, { teu: 10 }).accepted).toBe(true)
    expect(sandbox.shipIds).toHaveLength(1)
    expect(ship(sandbox, sandbox.shipIds[0]!).total).toBe(10)
    expect(sandbox.world.getComponent(sandbox.shipIds[0]!, Ship)!.state).toBe('anchored')
  })
})
