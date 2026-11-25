/**
 * Command handlers: one `event` system per command, in the commands band
 * (priority -100) so a command is applied before the step's machinery runs.
 * Event systems run while the world is paused, so the harbour master can buy,
 * hire and plan with the clock stopped.
 *
 * A handler never trusts its payload beyond what the schema guarantees: the
 * schema checks kinds, not that an id names a live crane or that the port can
 * afford the bill. Anything it refuses is reported through {@link Rejected}.
 */
import { entry, type Entity, type EventType, type SystemContext } from '@domecs/core'
import {
  AnswerOffer,
  AssignBerth,
  Berth,
  BuildBerth,
  BuildWarehouse,
  BuyCrane,
  Charter,
  Container,
  Crane,
  Expedite,
  Focus,
  FocusBerth,
  Gate,
  Hire,
  Labor,
  Ledger,
  MoveCrane,
  Offer,
  Orders,
  Port,
  RefitWarehouse,
  RepairCrane,
  ServiceCrane,
  SetOrder,
  SetPolicy,
  SetSpeed,
  Ship,
  Stats,
  SummonShip,
  TurnAway,
  UpgradeBerth,
  UpgradeCrane,
  UpgradeGate,
  Warehouse,
  Worker,
  type MoneyKey,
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
  REPAIR_COST,
  REPAIR_STEPS,
  SERVICE_COST,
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
} from './data.js'
import type { Sim } from './sim.js'
import { MIN } from './time.js'
import { emptyYard, resizeYard } from './yard.js'

const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

export function registerCommands(sim: Sim): void {
  const { world } = sim

  /** One event system per command; `handle` runs once per delivered payload, in order. */
  function command<T>(
    type: EventType<T>,
    handle: (payload: T, ctx: SystemContext) => void,
    rng: 'shared' | 'own' = 'shared',
  ): void {
    world.system(`harbor:cmd:${type.name}`, { schedule: 'event', triggers: [type], priority: -100, rng }, (ctx) => {
      const payloads = ctx.events.of(type)
      if (payloads.length === 0) return
      for (const payload of payloads) handle(payload, ctx)
      sim.port(Stats).commands += payloads.length
      sim.touch(Stats)
    })
  }

  /** Pay for something up front. Purchases never dip into the overdraft. */
  const spend = (name: string, cost: number, key: MoneyKey, quiet = false): boolean => {
    const cash = sim.port(Ledger).cash
    if (cash < cost) {
      sim.reject(name, `Not enough cash: ${money(cost)} needed, ${money(Math.max(0, cash))} in hand.`, quiet)
      return false
    }
    sim.post(key, cost)
    return true
  }
  const cranesAt = (berth: Entity): number => {
    let n = 0
    for (const e of sim.cranes.entities) if (e.Crane.berth === berth) n++
    return n
  }
  const releaseGang = (craneId: Entity): void => {
    const crane = world.getComponent(craneId, Crane)
    if (!crane || crane.gang.length === 0) return
    sim.port(Labor).gangs -= crane.gang.length
    for (const worker of crane.gang) sim.idleWorker(worker)
    crane.gang.length = 0
  }
  /** A crane that is not in the middle of anything. */
  const atRest = (state: string): boolean =>
    state === 'idle' || state === 'blocked' || state === 'unmanned' || state === 'stowed'

  command(SetSpeed, ({ scale }) => {
    if (typeof scale !== 'number' || !Number.isFinite(scale)) return sim.reject('SetSpeed', 'Speed must be a number.')
    world.setScale(Math.max(0, Math.min(64, scale)))
  })

  command(FocusBerth, ({ index }) => {
    if (!isIndex(index)) return sim.reject('FocusBerth', 'No such berth.')
    const focus = world.getResource(Focus)!
    world.setResource(Focus, { ...focus, berth: Math.min(MAX_BERTHS - 1, index) })
  })

  command(SetPolicy, ({ policy }) => {
    if (!DISPATCH_POLICIES.some((p) => p.id === policy)) return sim.reject('SetPolicy', 'Unknown policy.')
    sim.port(Port).policy = policy
    sim.touch(Port)
  })

  command(AssignBerth, ({ ship: shipId, berth: index }) => {
    const ship = isIndex(shipId) ? world.getComponent(shipId, Ship) : undefined
    if (!ship || (ship.state !== 'anchored' && ship.state !== 'inbound')) {
      return sim.reject('AssignBerth', 'That ship is not waiting for a berth.')
    }
    if (index === -1) {
      ship.pin = null
      world.markChanged(shipId, Ship)
      return
    }
    const target = isIndex(index) ? sim.berthAt(index) : undefined
    if (!target || target.berth.level === 0) return sim.reject('AssignBerth', 'That berth is not open.')
    if (shipClass(ship.klass).berthLevel > target.berth.level) {
      return sim.reject(
        'AssignBerth',
        `${ship.name} is a ${shipClass(ship.klass).name}: berth ${index + 1} is too shallow for her.`,
      )
    }
    ship.pin = target.id
    world.markChanged(shipId, Ship)
  })

  command(TurnAway, ({ ship: shipId }) => {
    const ship = isIndex(shipId) ? world.getComponent(shipId, Ship) : undefined
    if (!ship || (ship.state !== 'anchored' && ship.state !== 'inbound')) {
      return sim.reject('TurnAway', 'Only a ship still waiting can be turned away.')
    }
    const name = ship.name
    sim.removeShip(shipId)
    sim.rateService(MARK_TURNED_AWAY)
    sim.port(Stats).turnedAway += 1
    sim.notice('warn', `${name} was turned away.`)
  })

  command(Expedite, ({ ship: shipId }) => {
    const ship = isIndex(shipId) ? world.getComponent(shipId, Ship) : undefined
    if (!ship || ship.state !== 'berthed') return sim.reject('Expedite', 'Overtime needs a ship alongside.')
    if (ship.expedited) return sim.reject('Expedite', `${ship.name} is already on overtime.`)
    const left = ship.hold.length + ship.inFlight
    if (left === 0) return sim.reject('Expedite', `${ship.name} is already empty.`)
    if (!spend('Expedite', left * EXPEDITE_COST_PER_TEU, 'wages')) return
    ship.expedited = true
    world.markChanged(shipId, Ship)
    sim.notice('info', `Overtime on ${ship.name}: ${left} boxes at the double.`, shipId)
  })

  command(BuyCrane, ({ berth: index }) => {
    const target = isIndex(index) ? sim.berthAt(index) : undefined
    if (!target || target.berth.level === 0) return sim.reject('BuyCrane', 'That berth is not open.')
    if (sim.cranes.size >= MAX_CRANES) return sim.reject('BuyCrane', 'The quay cannot carry any more cranes.')
    const room = CRANES_PER_BERTH[target.berth.level] ?? 0
    if (cranesAt(target.id) >= room) {
      return sim.reject('BuyCrane', `Berth ${index + 1} has room for ${room} cranes. Deepen it for one more.`)
    }
    if (!spend('BuyCrane', CRANE_COST, 'capital')) return
    let next = 0
    for (const e of sim.cranes.entities) next = Math.max(next, e.Crane.index + 1)
    const id = world.spawn([entry(Crane, Crane.create({ index: next, berth: target.id }))])
    sim.notice('good', `Crane ${next + 1} erected at berth ${index + 1}.`, id)
  })

  command(MoveCrane, ({ crane: craneId, berth: index }) => {
    const crane = isIndex(craneId) ? world.getComponent(craneId, Crane) : undefined
    if (!crane) return sim.reject('MoveCrane', 'No such crane.')
    if (!atRest(crane.state)) return sim.reject('MoveCrane', `Crane ${crane.index + 1} is busy.`)
    const target = isIndex(index) ? sim.berthAt(index) : undefined
    if (!target || target.berth.level === 0) return sim.reject('MoveCrane', 'That berth is not open.')
    if (target.id === crane.berth) return sim.reject('MoveCrane', 'The crane is already there.')
    const room = CRANES_PER_BERTH[target.berth.level] ?? 0
    if (cranesAt(target.id) >= room) return sim.reject('MoveCrane', `Berth ${index + 1} has no room on its rails.`)
    const home = world.getComponent(crane.berth, Berth)
    if (home && home.ship !== null && cranesAt(crane.berth) === 1) {
      return sim.reject('MoveCrane', `Berth ${home.index + 1} has a ship and no other crane to work her.`)
    }
    const from = home?.index ?? index
    releaseGang(craneId)
    crane.berth = target.id
    crane.state = 'moving'
    crane.until = sim.now() + CRANE_MOVE_STEPS * Math.max(1, Math.abs(index - from))
    world.markChanged(craneId, Crane)
  })

  command(UpgradeCrane, ({ crane: craneId }) => {
    const crane = isIndex(craneId) ? world.getComponent(craneId, Crane) : undefined
    if (!crane) return sim.reject('UpgradeCrane', 'No such crane.')
    if (crane.tier >= MAX_CRANE_TIER) return sim.reject('UpgradeCrane', 'That crane is already the latest mark.')
    if (crane.tier >= maxCraneTierForStage(sim.port(Charter).stage)) {
      return sim.reject('UpgradeCrane', `${CRANE_TIER_NAME[crane.tier + 1]} cranes come with the next charter milestone.`)
    }
    if (!atRest(crane.state)) return sim.reject('UpgradeCrane', `Crane ${crane.index + 1} is busy.`)
    if (!spend('UpgradeCrane', craneUpgradeCost(crane.tier), 'capital')) return
    releaseGang(craneId)
    crane.tier += 1
    crane.state = 'service'
    crane.until = sim.now() + SERVICE_STEPS
    world.markChanged(craneId, Crane)
  })

  command(ServiceCrane, ({ crane: craneId, auto }) => {
    const quiet = auto === true
    const crane = isIndex(craneId) ? world.getComponent(craneId, Crane) : undefined
    if (!crane) return sim.reject('ServiceCrane', 'No such crane.', quiet)
    crane.ordered = false
    if (!atRest(crane.state)) return sim.reject('ServiceCrane', `Crane ${crane.index + 1} is busy.`, quiet)
    if (crane.condition >= 0.999) return sim.reject('ServiceCrane', `Crane ${crane.index + 1} needs no service.`, quiet)
    if (!spend('ServiceCrane', SERVICE_COST, 'repairs', quiet)) return
    releaseGang(craneId)
    crane.state = 'service'
    crane.until = sim.now() + SERVICE_STEPS
    world.markChanged(craneId, Crane)
  })

  command(RepairCrane, ({ crane: craneId, auto }) => {
    const quiet = auto === true
    const crane = isIndex(craneId) ? world.getComponent(craneId, Crane) : undefined
    if (!crane) return sim.reject('RepairCrane', 'No such crane.', quiet)
    crane.ordered = false
    if (crane.state !== 'broken') return sim.reject('RepairCrane', `Crane ${crane.index + 1} is not broken.`, quiet)
    const rushed = sim.now() + REPAIR_STEPS
    if (crane.until <= rushed) return sim.reject('RepairCrane', 'The works crew is already on it.', quiet)
    if (!spend('RepairCrane', REPAIR_COST, 'repairs', quiet)) return
    crane.until = rushed
    world.markChanged(craneId, Crane)
  })

  command(BuildBerth, ({ berth: index }) => {
    const target = isIndex(index) ? sim.berthAt(index) : undefined
    if (!target) return sim.reject('BuildBerth', 'No such berth.')
    if (target.berth.level > 0) return sim.reject('BuildBerth', `Berth ${index + 1} is already open.`)
    if (!spend('BuildBerth', berthBuildCost(sim.openBerths()), 'capital')) return
    target.berth.level = 1
    target.berth.state = 'free'
    target.berth.yard = emptyYard(YARD_SLOTS[1])
    world.markChanged(target.id, Berth)
    sim.notice('good', `Berth ${index + 1} is open for business.`, target.id)
  })

  command(UpgradeBerth, ({ berth: index }) => {
    const target = isIndex(index) ? sim.berthAt(index) : undefined
    if (!target || target.berth.level === 0) return sim.reject('UpgradeBerth', 'That berth is not open.')
    const { berth } = target
    if (berth.level >= MAX_BERTH_LEVEL) return sim.reject('UpgradeBerth', `Berth ${index + 1} is as deep as berths go.`)
    if (berth.level >= maxBerthLevelForStage(sim.port(Charter).stage)) {
      return sim.reject('UpgradeBerth', 'Deeper berths come with the next charter milestone.')
    }
    if (berth.state !== 'free') return sim.reject('UpgradeBerth', 'The dredgers need the berth empty.')
    if (!spend('UpgradeBerth', berthUpgradeCost(berth.level), 'capital')) return
    berth.level += 1
    berth.yard = resizeYard(berth.yard, YARD_SLOTS[berth.level] ?? berth.yard.length)
    world.markChanged(target.id, Berth)
    sim.notice('good', `Berth ${index + 1} deepened to level ${berth.level}.`, target.id)
  })

  command(BuildWarehouse, ({ cold }) => {
    const wantCold = cold === true
    const built = sim.warehouses.size
    if (built >= MAX_WAREHOUSES) return sim.reject('BuildWarehouse', 'There is no land left for another shed.')
    if (wantCold && sim.port(Charter).stage < STAGE_REEFER) {
      return sim.reject('BuildWarehouse', 'Cold stores come with the Regional terminal milestone.')
    }
    if (!spend('BuildWarehouse', warehouseCost(built) + (wantCold ? COLD_REFIT_COST : 0), 'capital')) return
    const id = world.spawn([
      entry(Warehouse, Warehouse.create({ index: built, cold: wantCold, capacity: WAREHOUSE_CAPACITY })),
    ])
    sim.notice('good', `${wantCold ? 'Cold store' : 'Warehouse'} ${built + 1} built.`, id)
  })

  command(RefitWarehouse, ({ warehouse: id }) => {
    const shed = isIndex(id) ? world.getComponent(id, Warehouse) : undefined
    if (!shed) return sim.reject('RefitWarehouse', 'No such warehouse.')
    if (shed.cold) return sim.reject('RefitWarehouse', 'That shed is already a cold store.')
    if (sim.port(Charter).stage < STAGE_REEFER) {
      return sim.reject('RefitWarehouse', 'Cold stores come with the Regional terminal milestone.')
    }
    if (!spend('RefitWarehouse', COLD_REFIT_COST, 'capital')) return
    shed.cold = true
    world.markChanged(id, Warehouse)
    // Whatever is already inside stops spoiling from now on.
    for (const boxId of shed.stock) {
      const box = world.getComponent(boxId, Container)
      if (box && box.kind === REEFER && box.spoilAt > 0) {
        box.spoilAt = 0
        world.markChanged(boxId, Container)
      }
    }
    sim.notice('good', `Warehouse ${shed.index + 1} refitted as a cold store.`, id)
  })

  command(Hire, ({ count }) => {
    if (typeof count !== 'number' || !Number.isInteger(count) || count === 0) {
      return sim.reject('Hire', 'Hire or lay off a whole number of workers.')
    }
    const labor = sim.port(Labor)
    if (count > 0) {
      const room = MAX_WORKERS - labor.hired
      if (room <= 0) return sim.reject('Hire', `The port employs its limit of ${MAX_WORKERS}.`)
      const n = Math.min(count, room)
      if (!spend('Hire', n * HIRE_COST, 'capital')) return
      for (let i = 0; i < n; i++) labor.idle.push(world.spawn([entry(Worker, Worker.create())]))
      labor.hired += n
    } else {
      const n = Math.min(-count, labor.idle.length)
      if (n === 0) return sim.reject('Hire', 'Nobody is idle: only idle workers can be laid off.')
      for (let i = 0; i < n; i++) world.despawn(labor.idle.pop()!)
      labor.hired -= n
      sim.post('wages', n * SEVERANCE)
    }
    sim.touch(Labor)
  })

  command(UpgradeGate, ({ what }) => {
    const gate = sim.port(Gate)
    const stage = sim.port(Charter).stage
    if (what === 'lane') {
      if (gate.lanes.length >= MAX_LANES) return sim.reject('UpgradeGate', 'The gate has every lane it can hold.')
      if (!spend('UpgradeGate', LANE_COST, 'capital')) return
      gate.lanes.push(0)
    } else if (what === 'night') {
      if (gate.night) return sim.reject('UpgradeGate', 'The gate already works nights.')
      if (stage < STAGE_REEFER) return sim.reject('UpgradeGate', 'The night gate comes with the Regional terminal milestone.')
      if (!spend('UpgradeGate', NIGHT_GATE_COST, 'capital')) return
      gate.night = true
      sim.notice('good', 'Floodlights up: the gate now runs round the clock.')
    } else if (what === 'rail') {
      if (gate.rail) return sim.reject('UpgradeGate', 'The rail spur is already laid.')
      if (stage < STAGE_REEFER) return sim.reject('UpgradeGate', 'The rail spur comes with the Regional terminal milestone.')
      if (!spend('UpgradeGate', RAIL_COST, 'capital')) return
      gate.rail = true
      gate.nextTrain = sim.now() + TRAIN_EVERY
      sim.notice('good', 'Rail spur laid: a freight train will call every two hours.')
    } else {
      return sim.reject('UpgradeGate', 'Unknown gate upgrade.')
    }
    sim.touch(Gate)
  })

  command(SetOrder, ({ order, enabled }) => {
    if (!ORDERS.some((o) => o.id === order)) return sim.reject('SetOrder', 'Unknown standing order.')
    sim.port(Orders)[order] = enabled === true
    sim.touch(Orders)
  })

  command(
    AnswerOffer,
    ({ offer: offerId, accept }, { rand }) => {
      const offer = isIndex(offerId) ? world.getComponent(offerId, Offer) : undefined
      if (!offer) return sim.reject('AnswerOffer', 'That charter is no longer on the table.')
      world.despawn(offerId)
      if (accept !== true) return
      const id = sim.spawnShip(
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
      sim.notice('info', `Charter accepted: ${offer.name} is on her way.`, id)
    },
    'own',
  )

  command(
    SummonShip,
    ({ teu, klass, charter }, { rand }) => {
      if (!sim.port(Port).sandbox) return sim.reject('SummonShip', 'Ships can only be summoned in a sandbox port.')
      const k = isIndex(klass) && klass < SHIP_CLASSES.length ? klass : 0
      const size = isIndex(teu) && teu > 0 ? Math.min(teu, 400) : (shipClass(k).teu[0] + shipClass(k).teu[1]) >> 1
      sim.spawnShip(
        {
          klass: k,
          teu: size,
          line: rand.uniformInt(LINES.length),
          name: shipName(rand.uniformInt(NAME_HEADS), rand.uniformInt(NAME_TAILS)),
          state: 'anchored',
          reefers: sim.port(Charter).stage >= STAGE_REEFER,
          ...(charter === true ? { charter: { bonus: 0, penalty: 0, window: shipClass(k).laytime } } : {}),
        },
        rand,
      )
    },
    'own',
  )
}
