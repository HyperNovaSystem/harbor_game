/**
 * Standing orders: the harbour master's automation, written as data.
 *
 * Each order is a `@domecs/rules` rule over the cranes: *when* its condition
 * holds, it writes what it wants into the crane's own `order` field. A rule
 * may only write its own entity — it cannot touch the ledger — so the works
 * system below picks the order up later in the same fixed step and carries
 * it out with exactly the code the `ServiceCrane` / `RepairCrane` commands
 * use (works.ts). Policy is data; the mechanism is shared.
 *
 * Why not have the rule emit the command? A rule's `emit` is delivered at the
 * next *tick*, and a tick holds however many fixed steps the frame happened
 * to need — one at 1×, seventeen at 64×. A command issued that way lands at a
 * different step depending on the frame rate, and the port would stop being
 * a pure function of (seed, commands). Writing a field and acting on it in
 * the fixed phase keeps it one.
 *
 * The rules are always installed and read their on/off switch from the port's
 * `Orders` component, so the set of systems never changes at run time and a
 * restored save needs no re-wiring.
 */
import type { ComponentType } from '@domecs/core'
import { installRules, type RuleDef } from '@domecs/rules'
import { COMPONENTS, Crane } from './components.js'
import { AUTO_SERVICE_BELOW, REPAIR_COST, SERVICE_COST } from './data.js'
import type { Sim } from './sim.js'
import { rushRepair, serviceCrane } from './works.js'

/** Rules run after the port's own machinery within a step, and the works crew after the rules. */
const ORDERS_PRIORITY = 70
const WORKS_PRIORITY = 75

export const ORDER_RULES: readonly RuleDef[] = [
  {
    name: 'order:preventive-maintenance',
    schedule: 'fixed',
    priority: ORDERS_PRIORITY,
    query: ['Crane'],
    // Cheap self-checks first: the cross-entity reads only run for a crane that is due.
    when:
      `Crane.state == "idle" && Crane.order == "" && Crane.condition < ${AUTO_SERVICE_BELOW}` +
      ` && first(Orders).Orders.autoService && first(Ledger).Ledger.cash >= ${SERVICE_COST}`,
    actions: [{ set: 'Crane.order', expr: '"service"' }],
  },
  {
    name: 'order:rush-repairs',
    schedule: 'fixed',
    priority: ORDERS_PRIORITY,
    query: ['Crane'],
    when:
      'Crane.state == "broken" && Crane.order == ""' +
      ` && first(Orders).Orders.autoRepair && first(Ledger).Ledger.cash >= ${REPAIR_COST}`,
    actions: [{ set: 'Crane.order', expr: '"repair"' }],
  },
]

export function registerOrders(sim: Sim): void {
  const { world } = sim
  const byName = new Map<string, ComponentType<unknown>>(COMPONENTS.map((type) => [type.name, type]))
  const rules = installRules(world, [], (name) => byName.get(name), { order: 'stable' })
  const errors = rules.update([...ORDER_RULES])
  if (errors.size > 0) {
    const first = [...errors.values()][0]![0]!
    throw new Error(`harbor: standing order "${first.rule}" does not compile: ${first.message}`)
  }

  world.system('harbor:works', { schedule: 'fixed', priority: WORKS_PRIORITY }, () => {
    for (const e of sim.cranes.entities) {
      const crane = e.Crane
      if (crane.order === '') continue
      // A refusal is not reported: the rule's condition already covers the usual
      // reasons, and a standing order that cannot be met simply waits.
      if (crane.order === 'service') serviceCrane(sim, e.id)
      else rushRepair(sim, e.id)
      crane.order = ''
      world.markChanged(e.id, Crane)
    }
  })
}
