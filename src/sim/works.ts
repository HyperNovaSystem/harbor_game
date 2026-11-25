/**
 * The works crew: servicing and repairing cranes.
 *
 * Two callers share this — the `ServiceCrane` / `RepairCrane` commands, and
 * the standing orders — so the rules for what the crew will do, and what it
 * costs, are written once. Each function returns `null` when the job was
 * taken on, or the reason it was not.
 */
import type { Entity } from '@domecs/core'
import { Crane, Labor, Ledger, type CraneData } from './components.js'
import { REPAIR_COST, REPAIR_STEPS, SERVICE_COST, SERVICE_STEPS } from './data.js'
import type { Sim } from './sim.js'

const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`

/** A crane that is not in the middle of anything. */
export const atRest = (state: CraneData['state']): boolean =>
  state === 'idle' || state === 'blocked' || state === 'unmanned' || state === 'stowed'

/** Send a crane's gang back to the idle pool. */
export function releaseGang(sim: Sim, craneId: Entity): void {
  const crane = sim.world.getComponent(craneId, Crane)
  if (!crane || crane.gang.length === 0) return
  sim.port(Labor).gangs -= crane.gang.length
  for (const worker of crane.gang) sim.idleWorker(worker)
  crane.gang.length = 0
}

/** Why the port cannot pay `cost` now, or null if it can. Purchases never dip into the overdraft. */
export function cannotAfford(sim: Sim, cost: number): string | null {
  const cash = sim.port(Ledger).cash
  return cash < cost ? `Not enough cash: ${money(cost)} needed, ${money(Math.max(0, cash))} in hand.` : null
}

/** Take a crane out for preventive maintenance. */
export function serviceCrane(sim: Sim, craneId: Entity): string | null {
  const crane = sim.world.getComponent(craneId, Crane)
  if (!crane) return 'No such crane.'
  if (!atRest(crane.state)) return `Crane ${crane.index + 1} is busy.`
  if (crane.condition >= 0.999) return `Crane ${crane.index + 1} needs no service.`
  const broke = cannotAfford(sim, SERVICE_COST)
  if (broke) return broke
  sim.post('repairs', SERVICE_COST)
  releaseGang(sim, craneId)
  crane.state = 'service'
  crane.until = sim.now() + SERVICE_STEPS
  sim.world.markChanged(craneId, Crane)
  return null
}

/** Pay to have a broken crane fixed now rather than when the crew gets to it. */
export function rushRepair(sim: Sim, craneId: Entity): string | null {
  const crane = sim.world.getComponent(craneId, Crane)
  if (!crane) return 'No such crane.'
  if (crane.state !== 'broken') return `Crane ${crane.index + 1} is not broken.`
  const rushed = sim.now() + REPAIR_STEPS
  if (crane.until <= rushed) return 'The works crew is already on it.'
  const broke = cannotAfford(sim, REPAIR_COST)
  if (broke) return broke
  sim.post('repairs', REPAIR_COST)
  crane.until = rushed
  sim.world.markChanged(craneId, Crane)
  return null
}
