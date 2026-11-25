/**
 * Standing orders: the harbour master's automation, written as data.
 *
 * Each order is a `@domecs/rules` rule over the cranes. A rule cannot touch
 * the ledger or another entity — and should not: paying for a repair is the
 * `ServiceCrane` / `RepairCrane` command's business. So an order does exactly
 * what the player would: when its condition holds it issues the command, and
 * the ordinary handler decides. The `ordered` latch on the crane stops the
 * rule from issuing it again on every step until the handler has answered.
 *
 * The rules are always installed and read their on/off switch from the port's
 * `Orders` component, so the set of systems never changes at run time and a
 * restored save needs no re-wiring.
 */
import type { ComponentType } from '@domecs/core'
import { installRules, type RuleDef } from '@domecs/rules'
import { COMPONENTS } from './components.js'
import { AUTO_SERVICE_BELOW, REPAIR_COST, SERVICE_COST } from './data.js'
import type { Sim } from './sim.js'

/** Rules run after the port's own machinery within a step. */
const ORDERS_PRIORITY = 70

export const ORDER_RULES: readonly RuleDef[] = [
  {
    name: 'order:preventive-maintenance',
    schedule: 'fixed',
    priority: ORDERS_PRIORITY,
    query: ['Crane'],
    // Cheap self-checks first: the cross-entity reads only run for a crane that is due.
    when:
      `Crane.state == "idle" && !Crane.ordered && Crane.condition < ${AUTO_SERVICE_BELOW}` +
      ` && first(Orders).Orders.autoService && first(Ledger).Ledger.cash >= ${SERVICE_COST}`,
    actions: [{ set: 'Crane.ordered', expr: 'true' }],
    effects: [{ emit: 'ServiceCrane', payload: { crane: 'self.id', auto: 'true' } }],
  },
  {
    name: 'order:rush-repairs',
    schedule: 'fixed',
    priority: ORDERS_PRIORITY,
    query: ['Crane'],
    when:
      'Crane.state == "broken" && !Crane.ordered' +
      ` && first(Orders).Orders.autoRepair && first(Ledger).Ledger.cash >= ${REPAIR_COST}`,
    actions: [{ set: 'Crane.ordered', expr: 'true' }],
    effects: [{ emit: 'RepairCrane', payload: { crane: 'self.id', auto: 'true' } }],
  },
]

export function registerOrders(sim: Sim): void {
  const byName = new Map<string, ComponentType<unknown>>(COMPONENTS.map((type) => [type.name, type]))
  const rules = installRules(sim.world, [], (name) => byName.get(name), { order: 'stable' })
  const errors = rules.update([...ORDER_RULES])
  if (errors.size > 0) {
    const first = [...errors.values()][0]![0]!
    throw new Error(`harbor: standing order "${first.rule}" does not compile: ${first.message}`)
  }
}
