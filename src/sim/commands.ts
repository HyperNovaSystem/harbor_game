/**
 * Everything a player or an agent can do, as commands (`defineCommand`).
 *
 * Each command declares its payload schema, which `world.action` and
 * `bridge.act` enforce before any tick — a missing field, a fraction, a berth
 * past the quay, a crane id that names no crane — and carries itself out in
 * its handler, whose verdict is the command's: `refuse(reason)` with the
 * reason to show whoever issued it, or nothing when it is done.
 * `world.register(...COMMANDS)` (in `installHarbor`) installs each handler as
 * the event system `command:<Name>` in the commands band (priority -100), so
 * a command is applied before the next step's machinery runs. Event systems
 * run while the world is paused, so the harbour master can buy, hire and
 * plan with the clock stopped.
 *
 * Payloads arrive checked — Harbor issues every command through
 * `world.action` (`harbor.act`, the agent bridge, replay) — so a handler
 * checks only what a schema cannot know: whether a berth is open, a ship is
 * waiting, the port can pay.
 *
 * Ship and offer ids are integers rather than `kind: 'entity'` fields: a ship
 * can sail and an offer lapse between the click and the command, and "that
 * ship is not waiting" reads better to a player than the schema's "entity 312
 * is not alive". Cranes and warehouses are never removed, so their ids are
 * entity fields.
 */
import {
  defineCommand,
  entry,
  refuse,
  type CommandContext,
  type CommandType,
  type CommandVerdict,
  type ComponentSchema,
  type Entity,
  type FieldSchema,
} from '@domecs/core'
import {
  Berth,
  Charter,
  Container,
  Crane,
  Focus,
  Gate,
  Labor,
  Offer,
  Orders,
  Port,
  Ship,
  Stats,
  Warehouse,
  Worker,
  type MoneyKey,
  type OrdersData,
} from './components.js'
import {
  COLD_REFIT_COST,
  CRANES_PER_BERTH,
  CRANE_COST,
  CRANE_MOVE_STEPS,
  CRANE_TIER_NAME,
  DISPATCH_POLICIES,
  EXPEDITE_COST_PER_TEU,
  HIRE_COST,
  LANE_COST,
  LINES,
  MAX_BERTHS,
  MAX_BERTH_LEVEL,
  MAX_CRANES,
  MAX_CRANE_TIER,
  MAX_LANES,
  MAX_WAREHOUSES,
  MARK_TURNED_AWAY,
  MAX_WORKERS,
  NAME_HEADS,
  NAME_TAILS,
  NIGHT_GATE_COST,
  ORDERS,
  RAIL_COST,
  REEFER,
  SERVICE_STEPS,
  SEVERANCE,
  SHIP_CLASSES,
  STAGE_REEFER,
  TRAIN_EVERY,
  WAREHOUSE_CAPACITY,
  YARD_SLOTS,
  berthBuildCost,
  berthUpgradeCost,
  craneUpgradeCost,
  maxBerthLevelForStage,
  maxCraneTierForStage,
  shipClass,
  shipName,
  warehouseCost,
  type DispatchPolicy,
} from './data.js'
import { simOf, spoiled, type Sim } from './sim.js'
import { missCharter } from './systems.js'
import { MIN } from './time.js'
import { atRest, cannotAfford, releaseGang, rushRepair, serviceCrane } from './works.js'
import { emptyYard, resizeYard } from './yard.js'

interface HarborCommand<T> {
  readonly description: string
  readonly schema: ComponentSchema
  /** `own` for a handler that draws from the world's random stream. */
  readonly rng?: 'shared' | 'own'
  handle(sim: Sim, payload: T, ctx: CommandContext): CommandVerdict | void
}

/** A command whose handler is given the world's {@link Sim}. Every command handled is counted in {@link Stats}. */
function command<T>(name: string, def: HarborCommand<T>): CommandType<T> {
  return defineCommand<T>(name, {
    description: def.description,
    schema: def.schema,
    ...(def.rng !== undefined ? { rng: def.rng } : {}),
    handle(ctx, payload) {
      const sim = simOf(ctx.world)
      sim.port(Stats).commands += 1
      sim.touch(Stats)
      return def.handle(sim, payload, ctx)
    },
  })
}

// ── Payload fields ──────────────────────────────────────────────────────────

const berthIndex = (description: string, min = 0): FieldSchema => ({
  kind: 'number',
  required: true,
  integer: true,
  min,
  max: MAX_BERTHS - 1,
  description,
})
const shipId = (description: string): FieldSchema => ({ kind: 'number', required: true, integer: true, min: 0, description })
const craneId = (description: string): FieldSchema => ({ kind: 'entity', required: true, with: ['Crane'], description })

// ── Shared steps ────────────────────────────────────────────────────────────

/** Pay for something up front, or the refusal saying why not. Purchases never dip into the overdraft. */
function pay(sim: Sim, cost: number, key: MoneyKey): CommandVerdict | undefined {
  const broke = cannotAfford(sim, cost)
  if (broke) return refuse(broke)
  sim.post(key, cost)
  return undefined
}

function cranesAt(sim: Sim, berth: Entity): number {
  let n = 0
  for (const e of sim.cranes.entities) if (e.Crane.berth === berth) n++
  return n
}

/** The ship `id` if it is still waiting for a berth (inbound or at anchor). */
function waitingShip(sim: Sim, id: number) {
  const ship = sim.world.getComponent(id, Ship)
  return ship && (ship.state === 'anchored' || ship.state === 'inbound') ? ship : undefined
}

// ── The clock and the eye ───────────────────────────────────────────────────

export const SetSpeed = command<{ scale: number }>('SetSpeed', {
  description: 'Set the time scale: 0 pauses, then 1, 4, 16 or 64.',
  schema: { fields: { scale: { kind: 'number', required: true, min: 0, max: 64 } } },
  handle(sim, { scale }) {
    sim.world.setScale(scale)
  },
})

export const FocusBerth = command<{ index: number }>('FocusBerth', {
  description: 'Put a berth on stage (0-based index). Only the focused berth is rendered.',
  schema: { fields: { index: berthIndex('The berth to look at.') } },
  handle(sim, { index }) {
    const focus = sim.world.getResource(Focus)!
    sim.world.setResource(Focus, { ...focus, berth: index })
  },
})

// ── Traffic ─────────────────────────────────────────────────────────────────

export const SetPolicy = command<{ policy: DispatchPolicy }>('SetPolicy', {
  description: 'Choose how the dispatcher picks the next ship for a free berth.',
  schema: { fields: { policy: { kind: 'enum', required: true, options: DISPATCH_POLICIES.map((p) => p.id) } } },
  handle(sim, { policy }) {
    sim.port(Port).policy = policy
    sim.touch(Port)
  },
})

export const AssignBerth = command<{ ship: Entity; berth: number }>('AssignBerth', {
  description: 'Promise a waiting ship to a berth (0-based index), or release the promise with berth -1.',
  schema: {
    fields: {
      ship: shipId('A ship that is inbound or at anchor.'),
      berth: berthIndex('The berth, or -1 to release the promise.', -1),
    },
  },
  handle(sim, { ship: id, berth: index }) {
    const ship = waitingShip(sim, id)
    if (!ship) return refuse('That ship is not waiting for a berth.')
    if (index === -1) {
      ship.pin = null
      sim.world.markChanged(id, Ship)
      return
    }
    const target = sim.berthAt(index)
    if (!target || target.berth.level === 0) return refuse('That berth is not open.')
    const klass = shipClass(ship.klass)
    if (klass.berthLevel > target.berth.level) {
      return refuse(`${ship.name} is a ${klass.name}: berth ${index + 1} is too shallow for her.`)
    }
    ship.pin = target.id
    sim.world.markChanged(id, Ship)
  },
})

export const TurnAway = command<{ ship: Entity }>('TurnAway', {
  description:
    'Send a ship at anchor to another port. Costs a little reputation (a ship left to give up costs more); a charter ship also costs her penalty.',
  schema: { fields: { ship: shipId('A ship at anchor.') } },
  handle(sim, { ship: id }) {
    const ship = waitingShip(sim, id)
    if (!ship) return refuse('Only a ship still waiting can be turned away.')
    if (ship.charter) missCharter(sim, ship, 'was turned away')
    else sim.notice('warn', `${ship.name} was turned away.`)
    sim.removeShip(id)
    sim.rateService(MARK_TURNED_AWAY)
    sim.port(Stats).turnedAway += 1
  },
})

export const Expedite = command<{ ship: Entity }>('Expedite', {
  description: 'Pay overtime so the cranes work a berthed ship about a third faster.',
  schema: { fields: { ship: shipId('A berthed ship.') } },
  handle(sim, { ship: id }) {
    const ship = sim.world.getComponent(id, Ship)
    if (!ship || ship.state !== 'berthed') return refuse('Overtime needs a ship alongside.')
    if (ship.expedited) return refuse(`${ship.name} is already on overtime.`)
    const left = ship.hold.length + ship.inFlight
    if (left === 0) return refuse(`${ship.name} is already empty.`)
    const unpaid = pay(sim, left * EXPEDITE_COST_PER_TEU, 'wages')
    if (unpaid) return unpaid
    ship.expedited = true
    sim.world.markChanged(id, Ship)
    sim.notice('info', `Overtime on ${ship.name}: ${left} boxes at the double.`, id)
  },
})

// ── Cranes ──────────────────────────────────────────────────────────────────

export const BuyCrane = command<{ berth: number }>('BuyCrane', {
  description: 'Buy a Mk I crane for a berth (0-based index) that has room on its rails.',
  schema: { fields: { berth: berthIndex('An open berth.') } },
  handle(sim, { berth: index }) {
    const target = sim.berthAt(index)
    if (!target || target.berth.level === 0) return refuse('That berth is not open.')
    if (sim.cranes.size >= MAX_CRANES) return refuse('The quay cannot carry any more cranes.')
    const room = CRANES_PER_BERTH[target.berth.level] ?? 0
    if (cranesAt(sim, target.id) >= room) {
      return refuse(`Berth ${index + 1} has room for ${room} cranes. Deepen it for one more.`)
    }
    const unpaid = pay(sim, CRANE_COST, 'capital')
    if (unpaid) return unpaid
    let next = 0
    for (const e of sim.cranes.entities) next = Math.max(next, e.Crane.index + 1)
    const id = sim.world.spawn([entry(Crane, Crane.create({ index: next, berth: target.id }))])
    sim.notice('good', `Crane ${next + 1} erected at berth ${index + 1}.`, id)
  },
})

export const MoveCrane = command<{ crane: Entity; berth: number }>('MoveCrane', {
  description: 'Trundle an idle crane along the quay to another berth. It is out of action while it moves.',
  schema: { fields: { crane: craneId('The crane to move.'), berth: berthIndex('An open berth with room on its rails.') } },
  handle(sim, { crane: id, berth: index }) {
    const crane = sim.world.getComponent(id, Crane)
    if (!crane) return refuse('No such crane.')
    if (!atRest(crane.state)) return refuse(`Crane ${crane.index + 1} is busy.`)
    const target = sim.berthAt(index)
    if (!target || target.berth.level === 0) return refuse('That berth is not open.')
    if (target.id === crane.berth) return refuse('The crane is already there.')
    const room = CRANES_PER_BERTH[target.berth.level] ?? 0
    if (cranesAt(sim, target.id) >= room) return refuse(`Berth ${index + 1} has no room on its rails.`)
    const home = sim.world.getComponent(crane.berth, Berth)
    if (home && home.ship !== null && cranesAt(sim, crane.berth) === 1) {
      return refuse(`Berth ${home.index + 1} has a ship and no other crane to work her.`)
    }
    const from = home?.index ?? index
    releaseGang(sim, id)
    crane.berth = target.id
    crane.state = 'moving'
    crane.until = sim.now() + CRANE_MOVE_STEPS * Math.max(1, Math.abs(index - from))
    sim.world.markChanged(id, Crane)
  },
})

export const UpgradeCrane = command<{ crane: Entity }>('UpgradeCrane', {
  description: 'Refit an idle crane to the next mark: faster lifts.',
  schema: { fields: { crane: craneId('The crane to refit.') } },
  handle(sim, { crane: id }) {
    const crane = sim.world.getComponent(id, Crane)
    if (!crane) return refuse('No such crane.')
    if (crane.tier >= MAX_CRANE_TIER) return refuse('That crane is already the latest mark.')
    if (crane.tier >= maxCraneTierForStage(sim.port(Charter).stage)) {
      return refuse(`${CRANE_TIER_NAME[crane.tier + 1]} cranes come with the next charter milestone.`)
    }
    if (!atRest(crane.state)) return refuse(`Crane ${crane.index + 1} is busy.`)
    const unpaid = pay(sim, craneUpgradeCost(crane.tier), 'capital')
    if (unpaid) return unpaid
    releaseGang(sim, id)
    crane.tier += 1
    crane.state = 'service'
    crane.until = sim.now() + SERVICE_STEPS
    sim.world.markChanged(id, Crane)
  },
})

export const ServiceCrane = command<{ crane: Entity }>('ServiceCrane', {
  description: 'Take an idle crane out for preventive maintenance; it comes back factory fresh.',
  schema: { fields: { crane: craneId('The crane to service.') } },
  handle(sim, { crane: id }) {
    const refused = serviceCrane(sim, id)
    if (refused) return refuse(refused)
  },
})

export const RepairCrane = command<{ crane: Entity }>('RepairCrane', {
  description: 'Pay the works crew to fix a broken crane now instead of when they get to it.',
  schema: { fields: { crane: craneId('The broken crane.') } },
  handle(sim, { crane: id }) {
    const refused = rushRepair(sim, id)
    if (refused) return refuse(refused)
  },
})

// ── Building ────────────────────────────────────────────────────────────────

export const BuildBerth = command<{ berth: number }>('BuildBerth', {
  description: 'Open a closed berth (0-based index) at level 1.',
  schema: { fields: { berth: berthIndex('A closed berth.') } },
  handle(sim, { berth: index }) {
    const target = sim.berthAt(index)
    if (!target) return refuse('No such berth.')
    if (target.berth.level > 0) return refuse(`Berth ${index + 1} is already open.`)
    const unpaid = pay(sim, berthBuildCost(sim.openBerths()), 'capital')
    if (unpaid) return unpaid
    target.berth.level = 1
    target.berth.state = 'free'
    target.berth.yard = emptyYard(YARD_SLOTS[1])
    sim.world.markChanged(target.id, Berth)
    sim.notice('good', `Berth ${index + 1} is open for business.`, target.id)
  },
})

export const UpgradeBerth = command<{ berth: number }>('UpgradeBerth', {
  description: 'Deepen a berth one level: bigger ships, a bigger yard and one more crane. The berth must be empty.',
  schema: { fields: { berth: berthIndex('An open, empty berth.') } },
  handle(sim, { berth: index }) {
    const target = sim.berthAt(index)
    if (!target || target.berth.level === 0) return refuse('That berth is not open.')
    const { berth } = target
    if (berth.level >= MAX_BERTH_LEVEL) return refuse(`Berth ${index + 1} is as deep as berths go.`)
    if (berth.level >= maxBerthLevelForStage(sim.port(Charter).stage)) {
      return refuse('Deeper berths come with the next charter milestone.')
    }
    if (berth.state !== 'free') return refuse('The dredgers need the berth empty.')
    const unpaid = pay(sim, berthUpgradeCost(berth.level), 'capital')
    if (unpaid) return unpaid
    berth.level += 1
    berth.yard = resizeYard(berth.yard, YARD_SLOTS[berth.level] ?? berth.yard.length)
    sim.world.markChanged(target.id, Berth)
    sim.notice('good', `Berth ${index + 1} deepened to level ${berth.level}.`, target.id)
  },
})

export const BuildWarehouse = command<{ cold?: boolean }>('BuildWarehouse', {
  description: 'Build a warehouse; cold: true builds a cold store that stops reefers spoiling.',
  schema: { fields: { cold: { kind: 'boolean' } } },
  handle(sim, { cold }) {
    const wantCold = cold === true
    const built = sim.warehouses.size
    if (built >= MAX_WAREHOUSES) return refuse('There is no land left for another shed.')
    if (wantCold && sim.port(Charter).stage < STAGE_REEFER) {
      return refuse('Cold stores come with the Regional terminal milestone.')
    }
    const unpaid = pay(sim, warehouseCost(built) + (wantCold ? COLD_REFIT_COST : 0), 'capital')
    if (unpaid) return unpaid
    const id = sim.world.spawn([
      entry(Warehouse, Warehouse.create({ index: built, cold: wantCold, capacity: WAREHOUSE_CAPACITY })),
    ])
    sim.notice('good', `${wantCold ? 'Cold store' : 'Warehouse'} ${built + 1} built.`, id)
  },
})

export const RefitWarehouse = command<{ warehouse: Entity }>('RefitWarehouse', {
  description: 'Convert a warehouse into a cold store.',
  schema: { fields: { warehouse: { kind: 'entity', required: true, with: ['Warehouse'], description: 'The warehouse to refit.' } } },
  handle(sim, { warehouse: id }) {
    const shed = sim.world.getComponent(id, Warehouse)
    if (!shed) return refuse('No such warehouse.')
    if (shed.cold) return refuse('That shed is already a cold store.')
    if (sim.port(Charter).stage < STAGE_REEFER) return refuse('Cold stores come with the Regional terminal milestone.')
    const unpaid = pay(sim, COLD_REFIT_COST, 'capital')
    if (unpaid) return unpaid
    shed.cold = true
    sim.world.markChanged(id, Warehouse)
    // Whatever inside is still fresh stops spoiling from now on; what has spoiled stays spoiled.
    const now = sim.now()
    for (const boxId of shed.stock) {
      const box = sim.world.getComponent(boxId, Container)
      if (box && box.kind === REEFER && box.spoilAt > 0 && !spoiled(box, now)) {
        box.spoilAt = 0
        sim.world.markChanged(boxId, Container)
      }
    }
    sim.notice('good', `Warehouse ${shed.index + 1} refitted as a cold store.`, id)
  },
})

// ── People and the gate ─────────────────────────────────────────────────────

export const Hire = command<{ count: number }>('Hire', {
  description: 'Hire workers (positive count) or lay off idle ones (negative count).',
  schema: { fields: { count: { kind: 'number', required: true, integer: true, min: -500, max: 500 } } },
  handle(sim, { count }) {
    if (count === 0) return refuse('Hire or lay off at least one worker.')
    const labor = sim.port(Labor)
    if (count > 0) {
      const room = MAX_WORKERS - labor.hired
      if (room <= 0) return refuse(`The port employs its limit of ${MAX_WORKERS}.`)
      const n = Math.min(count, room)
      const unpaid = pay(sim, n * HIRE_COST, 'capital')
      if (unpaid) return unpaid
      for (let i = 0; i < n; i++) labor.idle.push(sim.world.spawn([entry(Worker, Worker.create())]))
      labor.hired += n
    } else {
      const n = Math.min(-count, labor.idle.length)
      if (n === 0) return refuse('Nobody is idle: only idle workers can be laid off.')
      for (let i = 0; i < n; i++) sim.world.despawn(labor.idle.pop()!)
      labor.hired -= n
      sim.post('wages', n * SEVERANCE)
    }
    sim.touch(Labor)
  },
})

export const UpgradeGate = command<{ what: 'lane' | 'night' | 'rail' }>('UpgradeGate', {
  description: 'Add a truck lane, open the gate at night, or lay the rail spur.',
  schema: { fields: { what: { kind: 'enum', required: true, options: ['lane', 'night', 'rail'] } } },
  handle(sim, { what }) {
    const gate = sim.port(Gate)
    const stage = sim.port(Charter).stage
    if (what === 'lane') {
      if (gate.lanes.length >= MAX_LANES) return refuse('The gate has every lane it can hold.')
      const unpaid = pay(sim, LANE_COST, 'capital')
      if (unpaid) return unpaid
      gate.lanes.push(0)
    } else if (what === 'night') {
      if (gate.night) return refuse('The gate already works nights.')
      if (stage < STAGE_REEFER) return refuse('The night gate comes with the Regional terminal milestone.')
      const unpaid = pay(sim, NIGHT_GATE_COST, 'capital')
      if (unpaid) return unpaid
      gate.night = true
      sim.notice('good', 'Floodlights up: the gate now runs round the clock.')
    } else {
      if (gate.rail) return refuse('The rail spur is already laid.')
      if (stage < STAGE_REEFER) return refuse('The rail spur comes with the Regional terminal milestone.')
      const unpaid = pay(sim, RAIL_COST, 'capital')
      if (unpaid) return unpaid
      gate.rail = true
      gate.nextTrain = sim.now() + TRAIN_EVERY
      sim.notice('good', 'Rail spur laid: a freight train will call every two hours.')
    }
    sim.touch(Gate)
  },
})

export const SetOrder = command<{ order: keyof OrdersData; enabled: boolean }>('SetOrder', {
  description: 'Switch a standing order on or off.',
  schema: {
    fields: {
      order: { kind: 'enum', required: true, options: ORDERS.map((o) => o.id) },
      enabled: { kind: 'boolean', required: true },
    },
  },
  handle(sim, { order, enabled }) {
    sim.port(Orders)[order] = enabled
    sim.touch(Orders)
  },
})

// ── Charters and the sandbox ────────────────────────────────────────────────

export const AnswerOffer = command<{ offer: Entity; accept: boolean }>('AnswerOffer', {
  description: 'Accept or decline a rush charter.',
  schema: {
    fields: {
      offer: { kind: 'number', required: true, integer: true, min: 0, description: 'The offer.' },
      accept: { kind: 'boolean', required: true },
    },
  },
  rng: 'own',
  handle(sim, { offer: id, accept }, { rand }) {
    const offer = sim.world.getComponent(id, Offer)
    if (!offer) return refuse('That charter is no longer on the table.')
    sim.world.despawn(id)
    if (!accept) return
    const ship = sim.spawnShip(
      {
        klass: offer.klass,
        teu: offer.teu,
        line: offer.line,
        name: offer.name,
        state: 'inbound',
        eta: 20 * MIN,
        charter: { bonus: offer.bonus, penalty: offer.penalty, window: offer.window },
      },
      rand,
    )
    sim.notice('info', `Charter accepted: ${offer.name} is on her way.`, ship)
  },
})

export const SummonShip = command<{ teu?: number; klass?: number; charter?: boolean }>('SummonShip', {
  description: 'Sandbox and test control: put a ship straight into the roadstead.',
  schema: {
    fields: {
      teu: { kind: 'number', integer: true, min: 1, max: 400 },
      klass: { kind: 'number', integer: true, min: 0, max: SHIP_CLASSES.length - 1 },
      charter: { kind: 'boolean' },
    },
  },
  rng: 'own',
  handle(sim, { teu, klass = 0, charter }, { rand }) {
    if (!sim.port(Port).sandbox) return refuse('Ships can only be summoned in a sandbox port.')
    const k = shipClass(klass)
    sim.spawnShip(
      {
        klass,
        teu: teu ?? (k.teu[0] + k.teu[1]) >> 1,
        line: rand.uniformInt(LINES.length),
        name: shipName(rand.uniformInt(NAME_HEADS), rand.uniformInt(NAME_TAILS)),
        state: 'anchored',
        reefers: sim.port(Charter).stage >= STAGE_REEFER,
        ...(charter === true ? { charter: { bonus: 0, penalty: 0, window: k.laytime } } : {}),
      },
      rand,
    )
  },
})

/** Every command, in the order `installHarbor` registers them. */
export const COMMANDS = [
  SetSpeed, FocusBerth, SetPolicy, AssignBerth, TurnAway, Expedite, BuyCrane, MoveCrane, UpgradeCrane,
  ServiceCrane, RepairCrane, BuildBerth, UpgradeBerth, BuildWarehouse, RefitWarehouse, Hire, UpgradeGate,
  SetOrder, AnswerOffer, SummonShip,
] as const
