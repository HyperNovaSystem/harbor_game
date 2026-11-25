import { describe, expect, it } from 'vitest'
import { createRng, hashSnapshot, type Rng } from '@domecs/core'
import {
  AnswerOffer,
  AssignBerth,
  BuildBerth,
  BuildWarehouse,
  BuyCrane,
  Charter,
  Expedite,
  FocusBerth,
  HOUR,
  Hire,
  MIN,
  MoveCrane,
  Offer,
  RefitWarehouse,
  RepairCrane,
  ServiceCrane,
  SetOrder,
  SetPolicy,
  Stats,
  TurnAway,
  UpgradeBerth,
  UpgradeCrane,
  UpgradeGate,
  createHarbor,
  type Harbor,
} from '../src/index.js'
import { violations } from './helpers.js'

/** A harbour master who presses buttons at random, sensible or not. */
function meddle(h: Harbor, rand: Rng): void {
  const pick = <T>(list: readonly T[]): T | undefined => (list.length > 0 ? list[rand.uniformInt(list.length)] : undefined)
  const berth = rand.uniformInt(9) // 8 is off the end of the quay
  const crane = pick(h.craneIds) ?? 0
  const ship = pick(h.shipIds) ?? 0
  const offer = pick(h.world.listEntities([Offer])) ?? 0
  switch (rand.uniformInt(20)) {
    case 0: h.act(Hire, { count: rand.uniformInt(30) - 10 }); break
    case 1: h.act(BuyCrane, { berth }); break
    case 2: h.act(BuildBerth, { berth }); break
    case 3: h.act(UpgradeBerth, { berth }); break
    case 4: h.act(BuildWarehouse, { cold: rand.uniform() < 0.3 }); break
    case 5: h.act(RefitWarehouse, { warehouse: pick(h.warehouseIds) ?? 0 }); break
    case 6: h.act(UpgradeGate, { what: pick(['lane', 'night', 'rail'] as const)! }); break
    case 7: h.act(ServiceCrane, { crane }); break
    case 8: h.act(RepairCrane, { crane }); break
    case 9: h.act(UpgradeCrane, { crane }); break
    case 10: h.act(MoveCrane, { crane, berth }); break
    case 11: h.act(AssignBerth, { ship, berth: berth - 1 }); break
    case 12: if (rand.uniform() < 0.15) h.act(TurnAway, { ship }); break
    case 13: h.act(Expedite, { ship }); break
    case 14: h.act(SetPolicy, { policy: pick(['fifo', 'express', 'smallest', 'largest'] as const)! }); break
    case 15: h.act(SetOrder, { order: pick(['autoService', 'autoRepair', 'reeferFirst', 'holdInStorm'] as const)!, enabled: rand.uniform() < 0.5 }); break
    case 16: h.act(AnswerOffer, { offer, accept: rand.uniform() < 0.7 }); break
    case 17: h.act(FocusBerth, { index: berth }); break
    // commands aimed at the wrong kind of entity must be refused, not obeyed
    case 18: h.act(ServiceCrane, { crane: ship }); break
    case 19: h.act(TurnAway, { ship: crane }); break
  }
}

function soak(options: Parameters<typeof createHarbor>[0], hoursRun: number, seed: number): Harbor {
  const h = createHarbor(options)
  const rand = createRng(seed)
  for (let hour = 0; hour < hoursRun; hour++) {
    for (let quarter = 0; quarter < 4; quarter++) {
      meddle(h, rand)
      h.run(15 * MIN, 5 * MIN)
    }
    const found = violations(h)
    if (found.length > 0) throw new Error(`hour ${hour}: ${found.slice(0, 5).join(' | ')}`)
  }
  return h
}

describe('soak', () => {
  it('a rich sandbox port survives five days of random orders with its books straight', () => {
    // A sandbox keeps the ships coming whatever the meddling does to the port's name.
    const h = soak(
      {
        seed: 17, sandbox: true, stage: 3, cash: 50_000_000, reputation: 70,
        berths: [2, 2, 1, 1], cranes: [2, 2, 1, 1], workers: 140, warehouses: 10, lanes: 4,
      },
      5 * 24,
      1,
    )
    const stats = h.port(Stats)
    expect(stats.arrivals).toBeGreaterThan(200)
    expect(stats.departed).toBeGreaterThan(150)
    expect(stats.delivered).toBeGreaterThan(5_000)
    expect(stats.commands).toBeGreaterThan(300)
    expect(h.craneIds.length).toBeGreaterThan(6)
  })

  it('a poor port refuses what it cannot afford and stays sound', () => {
    const h = soak({ seed: 23 }, 3 * 24, 2)
    expect(h.port(Stats).arrivals).toBeGreaterThan(20)
    expect(['', 'bankrupt', 'licence']).toContain(h.port(Charter).lost)
  })

  it('the same random harbour master twice gives the same port', () => {
    const hash = () =>
      hashSnapshot(soak({ seed: 31, stage: 2, cash: 800_000 }, 36, 9).world.snapshot({ pendingEvents: true }), {
        includeChanges: true,
      })
    expect(hash()).toBe(hash())
  })

  it('a hub port under random orders stays sound at 64× batching', () => {
    const h = createHarbor({ scenario: 'hub', seed: 4 })
    const rand = createRng(5)
    for (let i = 0; i < 24; i++) {
      meddle(h, rand)
      h.run(15 * MIN, 16)
      if (i % 6 === 5) expect(violations(h)).toEqual([])
    }
    expect(h.port(Stats).delivered).toBeGreaterThan(300)
  })
})
