/**
 * The deputy harbour master.
 *
 * A plain heuristic that runs the port through the same commands a player or
 * an agent issues — it has no back door into the world. The game is balanced
 * against it headlessly (see test/balance.test.ts), and the browser shell
 * offers it as an autopilot, which makes it a small worked example of the
 * engine's observe → act loop.
 */
import type { EventType } from '@domecs/core'
import {
  AnswerOffer,
  BuildBerth,
  BuildWarehouse,
  BuyCrane,
  Hire,
  RepairCrane,
  SetOrder,
  UpgradeBerth,
  UpgradeCrane,
  UpgradeGate,
} from './commands.js'
import { Charter, Gate, Labor, Ledger, Orders, Stats } from './components.js'
import {
  BERTH_UPKEEP_PER_HOUR,
  COLD_REFIT_COST,
  CRANES_PER_BERTH,
  CRANE_COST,
  CRANE_CYCLE,
  CRANE_UPKEEP_PER_HOUR,
  GANG,
  HAUL_RETURN,
  HAUL_STEPS,
  HIRE_COST,
  LANE_COST,
  MAX_BERTHS,
  MAX_BERTH_LEVEL,
  MAX_CRANES,
  MAX_CRANE_TIER,
  MAX_LANES,
  MAX_WAREHOUSES,
  MAX_WORKERS,
  MILESTONES,
  NIGHT_GATE_COST,
  RAIL_COST,
  REPAIR_COST,
  STAGE_REEFER,
  WAGE_PER_HOUR,
  WAREHOUSE_UPKEEP_PER_HOUR,
  berthBuildCost,
  berthUpgradeCost,
  craneUpgradeCost,
  maxBerthLevelForStage,
  maxCraneTierForStage,
  shipClass,
  warehouseCost,
} from './data.js'
import type { Harbor } from './harbor.js'
import { yardCount } from './yard.js'

export interface PilotMove {
  readonly type: EventType<never>
  readonly payload: unknown
  /** One line for the log: why the deputy did it. */
  readonly why: string
}

const move = <T>(type: EventType<T>, payload: T, why: string): PilotMove => ({
  type: type as unknown as EventType<never>,
  payload,
  why,
})

/** Carriers one crane of a tier keeps busy: a round trip to the sheds, in lifts. */
const carriersFor = (tier: number): number =>
  Math.ceil(((HAUL_STEPS + 8) * (1 + HAUL_RETURN)) / (CRANE_CYCLE[tier] ?? CRANE_CYCLE[1]))

/** The single most useful thing to do right now, or null when the port is in hand. */
export function advise(h: Harbor): PilotMove | null {
  const { sim } = h
  const ledger = sim.port(Ledger)
  const labor = sim.port(Labor)
  const gate = sim.port(Gate)
  const orders = sim.port(Orders)
  const charter = sim.port(Charter)
  const stage = charter.stage
  if (charter.lost !== '') return null

  const berths = sim.berths.entities.map((e) => ({ id: e.id, ...e.Berth }))
  const open = berths.filter((b) => b.level > 0)
  const cranes = sim.cranes.entities.map((e) => ({ id: e.id, ...e.Crane }))
  const sheds = sim.warehouses.entities.map((e) => ({ id: e.id, ...e.Warehouse }))
  const ships = sim.ships.entities.map((e) => ({ id: e.id, ...e.Ship }))
  const waiting = ships.filter((s) => s.state === 'anchored')

  // Never spend the float: a few hours of running costs stay in the bank.
  const hourly =
    labor.hired * WAGE_PER_HOUR + cranes.reduce((n, c) => n + (CRANE_UPKEEP_PER_HOUR[c.tier] ?? 0), 0) +
    open.reduce((n, b) => n + b.level * BERTH_UPKEEP_PER_HOUR, 0) + sheds.length * WAREHOUSE_UPKEEP_PER_HOUR
  const float = Math.max(12_000, hourly * 5)
  const spare = ledger.cash - float
  const can = (cost: number): boolean => spare >= cost

  if (!orders.autoService) return move(SetOrder, { order: 'autoService', enabled: true }, 'standing order: keep the cranes serviced')
  if (!orders.autoRepair && spare > 40_000) return move(SetOrder, { order: 'autoRepair', enabled: true }, 'standing order: rush repairs')

  for (const offer of sim.offers.entities) {
    const fits = open.some((b) => b.level >= shipClass(offer.Offer.klass).berthLevel)
    if (fits && waiting.length <= open.length) return move(AnswerOffer, { offer: offer.id, accept: true }, `take the ${offer.Offer.name} charter`)
  }

  const broken = cranes.find((c) => c.state === 'broken' && !orders.autoRepair)
  if (broken && can(REPAIR_COST)) return move(RepairCrane, { crane: broken.id }, `rush the repair of crane ${broken.index + 1}`)

  // Staff: a gang and its carriers per crane, a loader per lane, and a little slack.
  const wanted = Math.min(
    MAX_WORKERS,
    cranes.reduce((n, c) => n + GANG + carriersFor(c.tier), 0) + gate.lanes.length + 2,
  )
  if (labor.hired < wanted && labor.idle.length <= 2) {
    const n = Math.min(wanted - labor.hired, 8)
    if (can(n * HIRE_COST)) return move(Hire, { count: n }, `hire ${n}: ${labor.hired} on the books, ${wanted} needed`)
  }
  if (labor.hired > wanted + 10 && labor.idle.length > 10) return move(Hire, { count: -6 }, 'lay off idle hands')

  // Sheds and gate: keep the landside ahead of the cranes.
  const capacity = sheds.reduce((n, s) => n + s.capacity, 0)
  const stored = sheds.reduce((n, s) => n + s.stock.length + s.inbound, 0)
  const yards = open.reduce((n, b) => n + yardCount(b.yard), 0)
  const yardRoom = open.reduce((n, b) => n + b.yard.length, 0)
  const full = capacity === 0 ? 1 : stored / capacity
  const now = sim.now()
  const gateBusy = gate.lanes.length === 0 || gate.lanes.every((until) => until > now)
  if (full > 0.5 && gateBusy && gate.lanes.length < MAX_LANES && can(LANE_COST)) {
    return move(UpgradeGate, { what: 'lane' }, `add a truck lane: sheds ${Math.round(full * 100)}% full`)
  }
  if (stage >= STAGE_REEFER && full > 0.5 && !gate.night && can(NIGHT_GATE_COST)) {
    return move(UpgradeGate, { what: 'night' }, 'open the gate at night')
  }
  if (stage >= STAGE_REEFER && !gate.rail && can(RAIL_COST + 60_000)) return move(UpgradeGate, { what: 'rail' }, 'lay the rail spur')
  if (stage >= STAGE_REEFER && !sheds.some((s) => s.cold) && sheds.length < MAX_WAREHOUSES) {
    const cost = warehouseCost(sheds.length) + COLD_REFIT_COST
    if (can(cost)) return move(BuildWarehouse, { cold: true }, 'build a cold store for the reefers')
  }
  if ((full > 0.75 || capacity === 0) && sheds.length < MAX_WAREHOUSES && can(warehouseCost(sheds.length))) {
    const reefersAbout = stage >= STAGE_REEFER && sheds.filter((s) => s.cold).length * 4 < sheds.length
    return move(BuildWarehouse, reefersAbout ? { cold: true } : {}, `build a shed: ${Math.round(full * 100)}% full`)
  }

  // The quay: more cranes while there is room on the rails, then another berth.
  const queue = waiting.length
  const pressed = queue >= Math.max(2, open.length) || (yardRoom > 0 && yards / yardRoom < 0.5 && queue >= 2)
  if (pressed && cranes.length < MAX_CRANES) {
    const roomy = open
      .map((b) => ({ b, here: cranes.filter((c) => c.berth === b.id).length }))
      .filter((x) => x.here < (CRANES_PER_BERTH[x.b.level] ?? 0))
      .sort((x, y) => x.here - y.here || x.b.index - y.b.index)[0]
    if (roomy && can(CRANE_COST)) return move(BuyCrane, { berth: roomy.b.index }, `another crane for berth ${roomy.b.index + 1}: ${queue} ships waiting`)
    const closed = berths.find((b) => b.level === 0)
    if (!roomy && closed && open.length < MAX_BERTHS && can(berthBuildCost(open.length) + CRANE_COST)) {
      return move(BuildBerth, { berth: closed.index }, `open berth ${closed.index + 1}: ${queue} ships waiting`)
    }
  }
  const bare = open.find((b) => !cranes.some((c) => c.berth === b.id))
  if (bare && can(CRANE_COST)) return move(BuyCrane, { berth: bare.index }, `berth ${bare.index + 1} has no crane`)

  // With the last milestone's work done, what is left is to bank the money.
  const last = MILESTONES[MILESTONES.length - 1]!.goals
  if (
    stage === MILESTONES.length - 1 &&
    open.length >= (last.berths ?? 0) &&
    sim.port(Stats).delivered >= (last.delivered ?? 0)
  ) {
    return null
  }

  // Growth, once the day-to-day is comfortable.
  const deepen = open
    .filter((b) => b.level < Math.min(MAX_BERTH_LEVEL, maxBerthLevelForStage(stage)) && b.state === 'free')
    .sort((a, b) => a.level - b.level || a.index - b.index)[0]
  if (deepen && can(berthUpgradeCost(deepen.level) + 2 * float)) {
    return move(UpgradeBerth, { berth: deepen.index }, `deepen berth ${deepen.index + 1}`)
  }
  const refit = cranes.find((c) => c.state === 'idle' && c.tier < Math.min(MAX_CRANE_TIER, maxCraneTierForStage(stage)))
  if (refit && can(craneUpgradeCost(refit.tier) + 2 * float)) {
    return move(UpgradeCrane, { crane: refit.id }, `refit crane ${refit.index + 1}`)
  }
  // The charter's berth count is a goal in its own right.
  const closed = berths.find((b) => b.level === 0)
  if (closed && can(berthBuildCost(open.length) + CRANE_COST + float)) {
    return move(BuildBerth, { berth: closed.index }, `open berth ${closed.index + 1}`)
  }
  return null
}

/** Let the deputy act: up to `limit` moves, stopping at the first the port refuses. */
export function runDeputy(h: Harbor, limit = 4): PilotMove[] {
  const done: PilotMove[] = []
  for (let i = 0; i < limit; i++) {
    const next = advise(h)
    if (!next) break
    const result = h.act(next.type, next.payload as never)
    if (!result.accepted) break
    done.push(next)
  }
  return done
}
