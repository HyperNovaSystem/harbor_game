/**
 * Selective rendering.
 *
 * A busy port holds some 20,000 entities; the DOM shows about 300 of them.
 * The harbour master looks at one berth at a time, and only what is at that
 * berth carries the transient {@link OnStage} tag that the stage views query.
 * Everything else simulates with no DOM node at all — ever.
 *
 * The same pass ranks the ships waiting in the roadstead and tags the first
 * few as {@link Listed}, so a queue of two hundred ships is twenty-four cards
 * and a "+176 more".
 */
import { type Entity } from '@domecs/core'
import { Focus, Listed, OnStage, Ship, Telemetry, type ShipData } from './components.js'
import type { Sim } from './sim.js'

/** Carriers shown on stage at once; the rest of a rush is implied. */
export const STAGE_CARRIERS = 28
/** Ship cards in the roadstead panel. */
export const LISTED_SHIPS = 24

export interface StageSync {
  /** Bring the tags in line with the focus. Cheap when nothing moved. */
  sync(): void
}

export function createStageSync(sim: Sim): StageSync {
  const { world } = sim
  const staged = world.query([OnStage] as const)
  const listed = world.query([Listed] as const)
  const want = new Set<Entity>()

  const waitingOrder = (a: { Ship: ShipData }, b: { Ship: ShipData }): number => {
    // At anchor before still sailing in; then promised ships, then by arrival.
    const x = a.Ship
    const y = b.Ship
    if (x.state !== y.state) return x.state === 'anchored' ? -1 : 1
    return x.seq - y.seq
  }

  function sync(): void {
    const focus = world.getResource(Focus)!
    const target = sim.berthAt(focus.berth)

    want.clear()
    if (target) {
      const { id: berthId, berth } = target
      want.add(berthId)
      if (berth.ship !== null) {
        want.add(berth.ship)
        const ship = world.getComponent(berth.ship, Ship)
        if (ship) for (const box of ship.hold) want.add(box)
      }
      // Landed boxes and the ones a crane has in the air both hold a yard slot.
      for (const box of berth.yard) if (box !== 0) want.add(box)
      for (const e of sim.cranes.entities) {
        if (e.Crane.berth !== berthId) continue
        want.add(e.id)
        for (const worker of e.Crane.gang) want.add(worker)
      }
      let carriers = 0
      for (const e of sim.workers.entities) {
        const w = e.Worker
        if (w.berth !== berthId || (w.job !== 'haul' && w.job !== 'return')) continue
        if (carriers >= STAGE_CARRIERS) break
        carriers += 1
        want.add(e.id)
        if (w.job === 'haul' && w.target !== null) want.add(w.target)
      }
    }
    for (const e of staged.entities) {
      if (want.has(e.id)) want.delete(e.id)
      else world.removeComponent(e.id, OnStage)
    }
    // What is left in `want` is newly on stage.
    for (const id of want) if (world.isAlive(id)) world.addComponent(id, OnStage, {})

    const waiting = sim.ships.entities.filter((s) => s.Ship.state === 'anchored' || s.Ship.state === 'inbound')
    waiting.sort(waitingOrder)
    const shown = new Map<Entity, number>()
    for (let i = 0; i < Math.min(waiting.length, LISTED_SHIPS); i++) shown.set(waiting[i]!.id, i)
    for (const e of listed.entities) {
      const rank = shown.get(e.id)
      if (rank === undefined) {
        world.removeComponent(e.id, Listed)
      } else {
        if (e.Listed.rank !== rank) {
          e.Listed.rank = rank
          world.markChanged(e.id, Listed)
        }
        shown.delete(e.id)
      }
    }
    for (const [id, rank] of shown) world.addComponent(id, Listed, { rank })

    const portId = sim.portId()
    const entities =
      1 + sim.berths.size + sim.ships.size + sim.containers.size + sim.cranes.size +
      sim.workers.size + sim.warehouses.size + sim.offers.size
    const telemetry = world.getComponent(portId, Telemetry)
    if (!telemetry) {
      world.addComponent(portId, Telemetry, Telemetry.create({ entities, staged: staged.size }))
    } else if (telemetry.entities !== entities || telemetry.staged !== staged.size) {
      telemetry.entities = entities
      telemetry.staged = staged.size
      world.markChanged(portId, Telemetry)
    }
  }

  return { sync }
}
