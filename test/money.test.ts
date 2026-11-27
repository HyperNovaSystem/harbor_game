import { describe, expect, it } from 'vitest'
import {
  AnswerOffer,
  BERTH_UPKEEP_PER_HOUR,
  CRANE_UPKEEP_PER_HOUR,
  Charter,
  DAY,
  DUES_PER_TEU,
  GANG,
  GameOver,
  HOUR,
  LICENCE_FLOOR,
  Ledger,
  MILESTONES,
  MIN,
  MilestoneReached,
  OFFER_EVERY,
  OFFER_TTL,
  ON_TIME_BONUS,
  OVERDRAFT_LIMIT,
  Offer,
  PATIENCE,
  Port,
  REP_MILESTONE,
  REP_SMOOTHING,
  SHIP_CLASSES,
  ShipDeparted,
  Stats,
  TurnAway,
  WAGE_PER_HOUR,
  WAREHOUSE_UPKEEP_PER_HOUR,
  anchorageLimit,
  createHarbor,
  duesFor,
  type Harbor,
} from '../src/index.js'
import { cash, ship, violations } from './helpers.js'

const FEEDER = SHIP_CLASSES[0]!

function departures(h: Harbor) {
  const out: Array<{ name: string; payout: number; onTime: boolean; lateSteps: number }> = []
  h.world.on(ShipDeparted, (e) => out.push(e))
  return out
}

describe('ship contracts', () => {
  it('pays dues plus a bonus for a ship cleared inside her laytime', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [2], workers: 2 * GANG, ships: [{ teu: 20 }] })
    const seen = departures(h)
    const rep = h.port(Port).reputation
    h.run(2 * HOUR)
    const dues = FEEDER.dues + 20 * DUES_PER_TEU
    expect(duesFor(0, 20)).toBe(dues)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.onTime).toBe(true)
    expect(seen[0]!.payout).toBe(dues + Math.round(dues * ON_TIME_BONUS))
    expect(h.port(Ledger).total.dues).toBe(seen[0]!.payout)
    expect(h.port(Ledger).total.penalties).toBe(0)
    expect(h.port(Port).reputation).toBeCloseTo(rep + (100 - rep) * REP_SMOOTHING, 9)
    expect(h.port(Stats).onTime).toBe(1)
  })

  it('charges demurrage by the hour for a late ship, and reputation suffers', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, ships: [{ teu: 20 }] })
    const seen = departures(h)
    const [id] = h.shipIds
    ship(h, id!).anchoredAt -= FEEDER.laytime + HOUR // she had already waited her laytime and an hour more
    const rep = h.port(Port).reputation
    h.run(2 * HOUR)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.onTime).toBe(false)
    expect(seen[0]!.lateSteps).toBeGreaterThan(HOUR)
    const dues = duesFor(0, 20)
    expect(h.port(Ledger).total.dues).toBe(dues) // no bonus
    const late = seen[0]!.lateSteps / HOUR
    expect(h.port(Ledger).total.penalties).toBe(Math.min(2 * dues, Math.ceil(late * FEEDER.demurrage)))
    expect(seen[0]!.payout).toBe(dues - h.port(Ledger).total.penalties)
    expect(h.port(Port).reputation).toBeLessThan(rep)
    expect(h.port(Stats).late).toBe(1)
  })
})

describe('running costs', () => {
  it('pays wages and upkeep by the minute', () => {
    const h = createHarbor({ scenario: 'bare', berths: [2, 1], cranes: [1, 1], workers: 30, warehouses: 3, coldWarehouses: 0 })
    const before = cash(h)
    h.run(HOUR)
    const wages = 30 * WAGE_PER_HOUR
    const upkeep = 2 * CRANE_UPKEEP_PER_HOUR[1] + 3 * BERTH_UPKEEP_PER_HOUR + 3 * WAREHOUSE_UPKEEP_PER_HOUR
    expect(h.port(Ledger).today.wages).toBeCloseTo(wages, 6)
    expect(h.port(Ledger).today.upkeep).toBeCloseTo(upkeep, 6)
    expect(cash(h)).toBeCloseTo(before - wages - upkeep, 6)
  })

  it('rules off the books each day and keeps an hourly cash history', () => {
    const h = createHarbor({ scenario: 'bare', workers: 10 })
    h.run(DAY)
    const ledger = h.port(Ledger)
    expect(ledger.yesterday.wages).toBeGreaterThan(0)
    expect(ledger.today.wages).toBeLessThan(ledger.yesterday.wages)
    expect(ledger.total.wages).toBeCloseTo(10 * WAGE_PER_HOUR * 24, 4)
    // The books run once a minute, on its seventh step: the new hour's entry
    // is written a few steps into it.
    h.run(MIN)
    expect(h.port(Ledger).history.length).toBe(25) // opening balance plus one per hour
    expect(h.port(Stats).throughput).toHaveLength(24)
    h.run(2 * DAY)
    expect(h.port(Ledger).history).toHaveLength(48)
  })

  it('charges interest on an overdraft, and the bank forecloses past the limit', () => {
    const h = createHarbor({ scenario: 'bare', workers: 100, cash: -(OVERDRAFT_LIMIT - 2_000) })
    const over: Array<{ won: boolean; reason: string }> = []
    h.world.on(GameOver, (e) => over.push(e))
    h.run(HOUR)
    expect(h.port(Ledger).today.interest).toBeGreaterThan(0)
    expect(h.port(Charter).lost).toBe('')
    h.run(4 * HOUR)
    expect(h.port(Charter).lost).toBe('bankrupt')
    expect(over).toHaveLength(1)
    expect(over[0]!.won).toBe(false)
    h.run(HOUR) // the verdict is given once
    expect(over).toHaveLength(1)
  })

  it('a port with no reputation left loses its licence, and its traffic', () => {
    const h = createHarbor({ seed: 4, calm: true, arrivalScale: 30 })
    h.port(Port).reputation = LICENCE_FLOOR - 1
    h.run(2 * MIN)
    expect(h.port(Charter).lost).toBe('licence')
    const ships = h.shipIds.length
    h.run(2 * HOUR)
    expect(h.shipIds.length).toBeLessThanOrEqual(ships)
  })

  it('a sandbox port has no bank manager', () => {
    const h = createHarbor({ scenario: 'bare', sandbox: true, workers: 100, cash: -1_000_000 })
    h.run(2 * HOUR)
    expect(h.port(Charter).lost).toBe('')
  })
})

describe('the charter', () => {
  it('rewards a milestone, raises the stage and opens the next goals', () => {
    const h = createHarbor({ scenario: 'bare' })
    const reached: Array<{ stage: number; title: string }> = []
    h.world.on(MilestoneReached, (e) => reached.push(e))
    h.run(5 * MIN)
    expect(h.port(Charter).stage).toBe(0)

    const before = cash(h)
    const rep = h.port(Port).reputation
    h.port(Stats).delivered = MILESTONES[0]!.goals.delivered!
    h.run(2 * MIN)
    expect(h.port(Charter).stage).toBe(1)
    expect(reached).toEqual([{ stage: 1, title: MILESTONES[0]!.title }])
    expect(h.port(Ledger).total.grants).toBe(MILESTONES[0]!.reward)
    expect(cash(h)).toBeGreaterThan(before)
    expect(h.port(Port).reputation).toBe(rep + REP_MILESTONE)
  })

  it('needs every goal of a milestone, not just one', () => {
    const h = createHarbor({ scenario: 'bare', stage: 1 })
    h.port(Stats).delivered = 10_000
    h.run(2 * MIN)
    expect(h.port(Charter).stage).toBe(1) // on-time ships and reputation still short
    h.port(Stats).onTime = 100
    h.port(Port).reputation = 90
    h.run(2 * MIN)
    expect(h.port(Charter).stage).toBe(2)
  })

  it('is won at the last milestone, after which the port plays on', () => {
    const h = createHarbor({ scenario: 'bare', stage: 3, cash: 2_000_000, reputation: 95, berths: [1, 1, 1, 1, 1, 1, 1] })
    const over: Array<{ won: boolean }> = []
    h.world.on(GameOver, (e) => over.push(e))
    h.port(Stats).delivered = 99_999
    h.run(2 * MIN)
    expect(h.port(Charter).won).toBe(true)
    expect(h.port(Charter).stage).toBe(MILESTONES.length)
    expect(over).toEqual([{ won: true, reason: 'The charter is complete.' }])
    h.port(Ledger).cash = -10_000_000
    h.run(HOUR)
    expect(h.port(Charter).lost).toBe('')
  })
})

describe('rush charters', () => {
  const offerOf = (h: Harbor) => h.world.listEntities([Offer])

  it('are offered once the licence is won, and lapse if ignored', () => {
    const early = createHarbor({ scenario: 'bare', berths: [1], cranes: [1] })
    early.run(OFFER_EVERY[1] + HOUR, HOUR)
    expect(offerOf(early)).toHaveLength(0)

    const h = createHarbor({ scenario: 'bare', stage: 1, berths: [1], cranes: [1] })
    for (let i = 0; i < 40 && offerOf(h).length === 0; i++) h.run(30 * MIN)
    expect(offerOf(h)).toHaveLength(1)
    h.run(OFFER_TTL + MIN)
    expect(offerOf(h)).toHaveLength(0)
  })

  it('accepted, send an express ship that pays a bonus if cleared in time', () => {
    const h = createHarbor({ scenario: 'bare', stage: 1, berths: [2], cranes: [3], craneTier: 2, workers: 40, warehouses: 2, lanes: 2 })
    for (let i = 0; i < 60 && offerOf(h).length === 0; i++) h.run(30 * MIN)
    const [offerId] = offerOf(h)
    const offer = { ...h.world.getComponent(offerId!, Offer)! }
    expect(offer.bonus).toBeGreaterThan(0)
    expect(h.act(AnswerOffer, { offer: offerId!, accept: true }).accepted).toBe(true)
    expect(offerOf(h)).toHaveLength(0)
    expect(h.shipIds).toHaveLength(1)
    const s = ship(h, h.shipIds[0]!)
    expect(s.charter).toBe(true)
    expect(s.name).toBe(offer.name)
    expect(s.total).toBe(offer.teu)
    expect(s.state).toBe('inbound')
    expect(h.act(AnswerOffer, { offer: offerId!, accept: true }).reason).toMatch(/no longer on the table/)

    h.run(4 * HOUR)
    expect(h.shipIds).toHaveLength(0)
    expect(h.port(Ledger).total.charters).toBe(offer.bonus)
    expect(violations(h)).toEqual([])
  })

  it('cost a penalty when the ship is not cleared in time', () => {
    const h = createHarbor({ scenario: 'bare', stage: 1, berths: [2], cranes: [1], workers: GANG })
    for (let i = 0; i < 60 && offerOf(h).length === 0; i++) h.run(30 * MIN)
    const [offerId] = offerOf(h)
    const offer = { ...h.world.getComponent(offerId!, Offer)! }
    h.act(AnswerOffer, { offer: offerId!, accept: true })
    const id = h.shipIds[0]!
    h.run(HOUR)
    ship(h, id).anchoredAt -= offer.window // she has already used her window
    h.run(5 * HOUR)
    expect(h.shipIds).toHaveLength(0)
    expect(h.port(Ledger).total.charters).toBe(0)
    expect(h.port(Ledger).total.penalties).toBeGreaterThanOrEqual(offer.penalty)
  })

  // The offer reads "+bonus if met · −penalty if not": a charter ship that leaves unserved has
  // not been met, whichever way she goes.
  const anchoredCharter = () => {
    // No crane on the quay, so nobody sends her to the berth: she waits at anchor.
    const h = createHarbor({ scenario: 'bare', stage: 1, berths: [1], cranes: [0] })
    for (let i = 0; i < 60 && offerOf(h).length === 0; i++) h.run(30 * MIN)
    const [offerId] = offerOf(h)
    const offer = { ...h.world.getComponent(offerId!, Offer)! }
    expect(offer.penalty).toBeGreaterThan(0)
    h.act(AnswerOffer, { offer: offerId!, accept: true })
    const id = h.shipIds[0]!
    h.run(HOUR)
    expect(ship(h, id).state).toBe('anchored')
    return { h, id, offer }
  }

  it('cost the penalty when the ship is turned away', () => {
    const { h, id, offer } = anchoredCharter()
    const before = cash(h)
    expect(h.act(TurnAway, { ship: id }).accepted).toBe(true)
    expect(h.shipIds).toHaveLength(0)
    expect(h.port(Ledger).total.penalties).toBe(offer.penalty)
    expect(cash(h)).toBe(before - offer.penalty)
  })

  it('cost the penalty when the ship gives up waiting', () => {
    const { h, id, offer } = anchoredCharter()
    const s = ship(h, id)
    s.anchoredAt -= PATIENCE * s.laytime // she has waited as long as she ever will
    h.run(MIN)
    expect(h.shipIds).toHaveLength(0)
    expect(h.port(Stats).diverted).toBe(1)
    expect(h.port(Ledger).total.penalties).toBe(offer.penalty)
  })

  it('declined, simply go away', () => {
    const h = createHarbor({ scenario: 'bare', stage: 1, berths: [1], cranes: [1] })
    for (let i = 0; i < 60 && offerOf(h).length === 0; i++) h.run(30 * MIN)
    const [offerId] = offerOf(h)
    expect(h.act(AnswerOffer, { offer: offerId!, accept: false }).accepted).toBe(true)
    expect(offerOf(h)).toHaveLength(0)
    expect(h.shipIds).toHaveLength(0)
  })
})

describe('demand', () => {
  const arrivalsIn = (hoursRun: number, options: Parameters<typeof createHarbor>[0]) => {
    const h = createHarbor({ calm: true, berths: [0], ships: [], ...options }) // only the traffic the lines send
    h.run(hoursRun * HOUR, HOUR)
    return h.port(Stats).arrivals + h.shipIds.filter((id) => ship(h, id).state === 'inbound').length
  }

  it('follows reputation: a trusted port sees more ships', () => {
    const poor = arrivalsIn(6, { seed: 21, reputation: 10, berths: [1], cranes: [0] })
    const good = arrivalsIn(6, { seed: 21, reputation: 95, berths: [1], cranes: [0] })
    expect(good).toBeGreaterThan(poor)
  })

  it('stops at the anchorage limit', () => {
    const h = createHarbor({ seed: 9, calm: true, sandbox: true, arrivalScale: 50, berths: [1], cranes: [0] })
    h.run(6 * HOUR, HOUR)
    expect(h.shipIds.length).toBeLessThanOrEqual(anchorageLimit(1) + 1)
    expect(h.shipIds.length).toBeGreaterThanOrEqual(anchorageLimit(1) - 1)
  })

  it('sends no ships a closed quay could not take', () => {
    expect(arrivalsIn(6, { seed: 3, arrivalScale: 20 })).toBe(0)
  })
})
