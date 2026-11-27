/**
 * The port's machinery: every system on the `fixed` schedule.
 *
 * Budget (exemplar #2): at 64× the world runs a thousand steps a second, so
 * one step has about a millisecond. Nothing here walks the containers — a step touches
 * the cranes, and a few times a second the ships, the workers and the sheds.
 * Timers are deadlines (`until`, `dropAt`) rather than countdowns, so a
 * waiting entity costs nothing and is never marked changed.
 */
import { dmath, entry, type Entity, type Rng } from '@domecs/core'
import {
  Berth,
  Charter,
  Container,
  Crane,
  GameOver,
  Gate,
  HISTORY_LIMIT,
  Labor,
  Ledger,
  MilestoneReached,
  Offer,
  Orders,
  Port,
  Ship,
  ShipDeparted,
  Stats,
  Warehouse,
  Weather,
  Worker,
  noMoney,
  type BerthData,
  type ContainerData,
  type CraneData,
  type ShipData,
  type WarehouseData,
} from './components.js'
import {
  ARRIVALS_PER_HOUR,
  BERTH_UPKEEP_PER_HOUR,
  COLD_UPKEEP_PER_HOUR,
  CRANE_CYCLE,
  CRANE_UPKEEP_PER_HOUR,
  CRANE_WEAR,
  DRY,
  DUES_PER_TEU,
  EXPEDITE_SPEEDUP,
  EXPRESS,
  FOG_SLOWDOWN,
  GANG,
  GATE_CLOSES,
  GATE_OPENS,
  HAUL_PER_ZONE,
  HAUL_RETURN,
  HAUL_STEPS,
  LICENCE_FLOOR,
  LINES,
  LOAD_STEPS,
  MARK_DIVERTED,
  MARK_LATE,
  MARK_LATE_PER_HOUR,
  MARK_ON_TIME,
  MILESTONES,
  NAME_HEADS,
  NAME_TAILS,
  OFFER_EVERY,
  OFFER_TTL,
  ON_TIME_BONUS,
  OVERDRAFT_LIMIT,
  OVERDRAFT_RATE,
  PATIENCE,
  RAIN_SLOWDOWN,
  REEFER,
  REP_MILESTONE,
  REP_SPOILED,
  SHIP_CLASSES,
  SLOW_REPAIR_STEPS,
  STAGE_PANAMAX,
  STAGE_REEFER,
  STORM_WARNING,
  TRAIN_CAPACITY,
  TRAIN_EVERY,
  TRUCK_STEPS,
  WAGE_PER_HOUR,
  WAREHOUSE_UPKEEP_PER_HOUR,
  WEAR_DANGER,
  YARD_TIERS,
  anchorageLimit,
  cargo,
  maxClassForStage,
  shipClass,
  shipName,
  type MilestoneGoals,
  type WeatherKind,
} from './data.js'
import { isOver, spoiled, type Sim } from './sim.js'
import { DAY, HOUR, MIN, STEP_HZ, hourOfDay, spanLabel } from './time.js'
import { placeSlot, topSlots } from './yard.js'

/** Run order inside a fixed step; lower runs first. Commands sit at -100, rules at 70. */
export const PRIORITY = {
  weather: -40,
  arrivals: -30,
  traffic: -20,
  dispatch: -10,
  cranes: 0,
  gate: 10,
  labor: 20,
  books: 30,
  offers: 40,
  charter: 50,
} as const

/**
 * A system that runs `times` a port minute, first on step `first` (1-based)
 * of each period. The sub-rate systems each take a step of their own (engine
 * H-14: `phase`), in priority order — the once-a-minute ones on steps 1, 3, 5,
 * 7, 9 and 11 of the minute, the five-a-minute ones on one step each — rather
 * than all landing on the minute's last step together.
 */
function perMinute(times: number, first: number): { rateHz: number; phase: number } {
  const period = STEP_HZ / times
  return { rateHz: times, phase: period - first }
}

const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`

/**
 * A charter ship has missed her charter: she sailed late, gave up waiting,
 * or was turned away. The offer said "−penalty if not", whichever way she
 * goes; `how` finishes the notice's sentence. A ship still in the world
 * passes `id`, so the toast can point at her.
 */
export function missCharter(sim: Sim, ship: ShipData, how: string, id?: Entity): void {
  sim.post('penalties', ship.charterPenalty)
  sim.rateService(MARK_DIVERTED)
  sim.notice('bad', `Charter missed: ${ship.name} ${how}. Penalty ${money(ship.charterPenalty)}.`, id)
}

export function registerSystems(sim: Sim): void {
  const { world } = sim

  // ── Weather ──────────────────────────────────────────────────────────────
  const spell = (kind: WeatherKind, rand: Rng): number => {
    const [lo, hi] = kind === 'clear' ? [5, 13] : kind === 'rain' ? [1, 4] : kind === 'fog' ? [1, 3] : [1, 2.5]
    return Math.round(rand.uniformRange(lo, hi) * 60) * MIN
  }
  const afterClear = (rand: Rng): WeatherKind => {
    const r = rand.uniform()
    return r < 0.52 ? 'rain' : r < 0.85 ? 'fog' : 'storm'
  }

  world.system(
    'harbor:weather',
    { schedule: 'fixed', ...perMinute(1, 1), rng: 'own', priority: PRIORITY.weather },
    ({ rand }) => {
      const weather = sim.port(Weather)
      const now = sim.now()
      if (sim.port(Port).calm) {
        if (weather.kind !== 'clear' || weather.next !== 'clear') {
          weather.kind = 'clear'
          weather.next = 'clear'
          weather.since = now
          sim.touch(Weather)
        }
        return
      }
      if (weather.until === 0) {
        // A new port opens on a fair day, and its first change is never a storm.
        weather.since = now
        weather.until = now + spell('clear', rand)
        weather.next = rand.uniform() < 0.6 ? 'rain' : 'fog'
        sim.touch(Weather)
        return
      }
      if (weather.kind === 'storm') {
        weather.stormSteps += MIN
        sim.touch(Weather)
      }
      if (weather.next === 'storm' && !weather.warned && weather.until - now <= STORM_WARNING) {
        weather.warned = true
        sim.touch(Weather)
        sim.notice('warn', `Storm front due in ${spanLabel(weather.until - now)}. Cranes will be stowed.`)
      }
      if (now < weather.until) return

      const was = weather.kind
      weather.kind = weather.next
      weather.since = now
      weather.until = now + spell(weather.kind, rand)
      weather.warned = false
      weather.next = weather.kind === 'clear' ? afterClear(rand) : weather.kind === 'storm' ? 'rain' : 'clear'
      sim.touch(Weather)
      if (weather.kind === 'storm') sim.notice('bad', 'Storm! Cranes are stowed and the roadstead is closed.')
      else if (was === 'storm') sim.notice('good', 'The storm has blown through. Back to work.')
      else if (weather.kind === 'fog') sim.notice('info', 'Fog rolling in: ships will be slow to berth.')
      else if (weather.kind === 'rain') sim.notice('info', 'Rain on the quay: lifts and hauls run a little slower.')
    },
  )

  // ── Arrivals ─────────────────────────────────────────────────────────────
  /** Busier by day: 0.7 overnight rising to 1.2 early afternoon. */
  const dayCurve = (hour: number): number =>
    hour < 5 || hour > 20 ? 0.7 : 0.7 + 0.5 * dmath.sin((Math.PI * (hour - 5)) / 15)

  /** The classes the lines will send: unlocked by the charter, and with a berth deep enough. */
  const openClasses = (): number[] => {
    const stage = sim.port(Charter).stage
    let deepest = 0
    for (const e of sim.berths.entities) deepest = Math.max(deepest, e.Berth.level)
    const top = Math.min(maxClassForStage(stage), deepest - 1)
    const out: number[] = []
    for (let k = 0; k <= top; k++) out.push(k)
    return out
  }
  const CLASS_WEIGHT = [5, 3.5, 2.5]
  const pickClass = (classes: readonly number[], rand: Rng): number => {
    let total = 0
    for (const k of classes) total += CLASS_WEIGHT[k] ?? 1
    let r = rand.uniform() * total
    for (const k of classes) {
      r -= CLASS_WEIGHT[k] ?? 1
      if (r < 0) return k
    }
    return classes[classes.length - 1] ?? 0
  }
  const waitingShips = (): number => {
    let n = 0
    for (const e of sim.ships.entities) if (e.Ship.state === 'inbound' || e.Ship.state === 'anchored') n++
    return n
  }

  world.system(
    'harbor:arrivals',
    { schedule: 'fixed', ...perMinute(1, 3), rng: 'own', priority: PRIORITY.arrivals },
    ({ rand }) => {
      const port = sim.port(Port)
      // One draw per port minute whatever happens, so the stream does not
      // depend on anything the player did.
      const roll = rand.uniform()
      if (!port.arrivals || isOver(sim)) return
      const classes = openClasses()
      if (classes.length === 0) return
      if (waitingShips() >= anchorageLimit(sim.openBerths())) return
      const stage = Math.min(sim.port(Charter).stage, ARRIVALS_PER_HOUR.length - 1)
      let perHour = (ARRIVALS_PER_HOUR[stage] ?? 1) * port.arrivalScale
      perHour *= 0.4 + (port.reputation / 100) * 1.2
      perHour *= dayCurve(hourOfDay(sim.now()))
      if (sim.port(Weather).kind === 'storm') perHour *= 0.25
      if (roll >= perHour / 60) return

      const klass = pickClass(classes, rand)
      const [lo, hi] = shipClass(klass).teu
      sim.spawnShip(
        {
          klass,
          teu: lo + rand.uniformInt(hi - lo + 1),
          line: rand.uniformInt(LINES.length),
          name: shipName(rand.uniformInt(NAME_HEADS), rand.uniformInt(NAME_TAILS)),
          state: 'inbound',
          reefers: sim.port(Charter).stage >= STAGE_REEFER,
        },
        rand,
      )
    },
  )

  // ── Traffic: ships moving through their states ───────────────────────────
  const settle = (id: Entity, ship: ShipData): void => {
    const klass = shipClass(ship.klass)
    const stats = sim.port(Stats)
    const used = sim.waited(ship)
    const late = Math.max(0, used - ship.laytime)
    let payout = ship.dues
    if (late === 0) {
      const bonus = Math.round(ship.dues * ON_TIME_BONUS)
      sim.post('dues', ship.dues + bonus)
      payout += bonus
      sim.rateService(MARK_ON_TIME)
      stats.onTime += 1
    } else {
      const penalty = Math.min(2 * ship.dues, Math.ceil((late / HOUR) * klass.demurrage))
      sim.post('dues', ship.dues)
      sim.post('penalties', penalty)
      payout -= penalty
      sim.rateService(MARK_LATE - MARK_LATE_PER_HOUR * (late / HOUR))
      stats.late += 1
    }
    if (ship.charter) {
      if (used <= ship.charterWindow) {
        sim.post('charters', ship.charterBonus)
        payout += ship.charterBonus
        sim.rateService(MARK_ON_TIME)
        sim.notice('good', `Charter met: ${ship.name} cleared in time. Bonus ${money(ship.charterBonus)}.`, id)
      } else {
        payout -= ship.charterPenalty
        missCharter(sim, ship, 'sailed late', id)
      }
    } else if (late > 0) {
      sim.notice('warn', `${ship.name} sailed ${spanLabel(late)} late. Demurrage ${money(ship.dues - payout)}.`, id)
    }
    stats.departed += 1
    sim.touch(Stats)
    world.emit(ShipDeparted, { ship: id, name: ship.name, payout, onTime: late === 0, lateSteps: late })
  }

  world.system('harbor:traffic', { schedule: 'fixed', ...perMinute(5, 1), priority: PRIORITY.traffic }, () => {
    const now = sim.now()
    const port = sim.port(Port)
    const weather = sim.port(Weather)
    // A storm closes the roadstead to ships starting to move: dispatch waits for it and nobody
    // casts off. One already docking or undocking finishes, as a ship mid-manoeuvre would.
    const storm = weather.kind === 'storm'
    for (const e of sim.ships.entities) {
      const ship = e.Ship
      switch (ship.state) {
        case 'inbound':
          if (now < ship.until) break
          ship.state = 'anchored'
          ship.since = now
          ship.anchoredAt = now
          ship.stormMark = weather.stormSteps
          world.markChanged(e.id, Ship)
          sim.port(Stats).arrivals += 1
          sim.touch(Stats)
          if (ship.charter) sim.notice('info', `Charter ship ${ship.name} has dropped anchor.`, e.id)
          break
        case 'anchored': {
          if (port.sandbox || sim.waited(ship) <= PATIENCE * ship.laytime) break
          const how = 'gave up waiting and sailed for a rival port'
          if (ship.charter) missCharter(sim, ship, how)
          else sim.notice('bad', `${ship.name} ${how}.`)
          sim.removeShip(e.id)
          sim.rateService(MARK_DIVERTED)
          sim.port(Stats).diverted += 1
          sim.touch(Stats)
          break
        }
        case 'docking':
          if (now < ship.until) break
          ship.state = 'berthed'
          ship.since = now
          world.markChanged(e.id, Ship)
          if (ship.berth !== null) {
            const berth = world.getComponent(ship.berth, Berth)
            if (berth) {
              berth.state = 'occupied'
              world.markChanged(ship.berth, Berth)
            }
          }
          sim.port(Stats).berthed += 1
          sim.touch(Stats)
          break
        case 'berthed':
          // Nobody casts off into a storm; the laytime clock is stopped anyway.
          if (storm || ship.hold.length > 0 || ship.inFlight > 0) break
          settle(e.id, ship)
          ship.state = 'undocking'
          ship.since = now
          ship.until = now + Math.round(shipClass(ship.klass).undockSteps * (weather.kind === 'fog' ? FOG_SLOWDOWN : 1))
          world.markChanged(e.id, Ship)
          break
        case 'undocking':
          if (now < ship.until) break
          if (ship.berth !== null) {
            const berth = world.getComponent(ship.berth, Berth)
            if (berth) {
              berth.state = 'free'
              berth.ship = null
              world.markChanged(ship.berth, Berth)
            }
          }
          world.despawn(e.id)
          break
      }
    }
  })

  // ── Dispatch: which ship gets the free berth ─────────────────────────────
  const fits = (ship: ShipData, berth: BerthData): boolean => shipClass(ship.klass).berthLevel <= berth.level

  world.system('harbor:dispatch', { schedule: 'fixed', ...perMinute(1, 5), priority: PRIORITY.dispatch }, () => {
    const weather = sim.port(Weather)
    if (weather.kind === 'storm') return
    // A berth nobody can unload at is no use to a ship: it needs a crane on its rails.
    const cranesAt = new Set<Entity>()
    for (const e of sim.cranes.entities) cranesAt.add(e.Crane.berth)
    const free = sim.berths.entities.filter((b) => b.Berth.state === 'free' && cranesAt.has(b.id))
    if (free.length === 0) return
    const waiting = sim.ships.entities.filter((s) => s.Ship.state === 'anchored')
    if (waiting.length === 0) return

    const policy = sim.port(Port).policy
    waiting.sort((a, b) => {
      const x = a.Ship
      const y = b.Ship
      if (policy === 'express' && x.charter !== y.charter) return x.charter ? -1 : 1
      if (policy === 'smallest' && x.total !== y.total) return x.total - y.total
      if (policy === 'largest' && x.total !== y.total) return y.total - x.total
      return x.seq - y.seq
    })
    // Shallow berths first, so a feeder does not take the deep berth while a small one stands empty.
    free.sort((a, b) => a.Berth.level - b.Berth.level || a.Berth.index - b.Berth.index)

    const now = sim.now()
    const taken = new Set<Entity>()
    for (const b of free) {
      const promised = waiting.find((s) => !taken.has(s.id) && s.Ship.pin === b.id && fits(s.Ship, b.Berth))
      const pick = promised ?? waiting.find((s) => !taken.has(s.id) && s.Ship.pin === null && fits(s.Ship, b.Berth))
      if (!pick) continue
      taken.add(pick.id)
      const ship = pick.Ship
      ship.state = 'docking'
      ship.berth = b.id
      ship.pin = null
      ship.since = now
      ship.until = now + Math.round(shipClass(ship.klass).dockSteps * (weather.kind === 'fog' ? FOG_SLOWDOWN : 1))
      world.markChanged(pick.id, Ship)
      b.Berth.state = 'reserved'
      b.Berth.ship = pick.id
      world.markChanged(b.id, Berth)
    }
  })

  // ── Cranes ───────────────────────────────────────────────────────────────
  const releaseGang = (crane: CraneData): void => {
    if (crane.gang.length === 0) return
    const labor = sim.port(Labor)
    labor.gangs -= crane.gang.length
    for (const worker of crane.gang) sim.idleWorker(worker)
    crane.gang.length = 0
  }
  const claimGang = (craneId: Entity, crane: CraneData, now: number): boolean => {
    const labor = sim.port(Labor)
    const need = GANG - crane.gang.length
    if (need <= 0) return true
    if (labor.idle.length < need) return false
    for (let i = 0; i < need; i++) {
      const id = labor.idle.pop()!
      const worker = world.getComponent(id, Worker)!
      worker.job = 'gang'
      worker.target = craneId
      worker.since = now
      world.markChanged(id, Worker)
      crane.gang.push(id)
    }
    labor.gangs += need
    sim.touch(Labor)
    return true
  }

  /** Start the next lift if the crane can; returns the state it ends up in. */
  const startLift = (craneId: Entity, crane: CraneData, now: number): CraneData['state'] => {
    const berth = world.getComponent(crane.berth, Berth)
    const shipId = berth && berth.state === 'occupied' ? berth.ship : null
    const ship = shipId !== null ? world.getComponent(shipId, Ship) : undefined
    if (!berth || shipId === null || !ship || ship.state !== 'berthed' || ship.hold.length === 0) {
      releaseGang(crane)
      return 'idle'
    }
    const weather = sim.port(Weather)
    if (weather.kind === 'storm') {
      if (sim.port(Orders).holdInStorm) releaseGang(crane)
      return 'stowed'
    }
    if (!claimGang(craneId, crane, now)) return 'unmanned'
    const slot = placeSlot(berth.yard)
    if (slot < 0) return 'blocked'

    const boxId = ship.hold.pop()!
    const box = world.getComponent(boxId, Container)!
    box.state = 'claimed'
    world.markChanged(boxId, Container)
    berth.yard[slot] = boxId
    world.markChanged(crane.berth, Berth)
    ship.inFlight += 1
    world.markChanged(shipId, Ship)

    let cycle: number = CRANE_CYCLE[crane.tier] ?? CRANE_CYCLE[1]
    if (weather.kind === 'rain') cycle *= RAIN_SLOWDOWN
    if (ship.expedited) cycle *= EXPEDITE_SPEEDUP
    cycle = Math.max(4, Math.round(cycle))
    crane.load = boxId
    crane.fromSlot = box.slot
    crane.toSlot = slot
    crane.t0 = now
    crane.pickAt = now + Math.round(cycle * 0.3)
    crane.dropAt = now + Math.round(cycle * 0.85)
    crane.doneAt = now + cycle
    return 'cycling'
  }

  world.system('harbor:cranes', { schedule: 'fixed', rng: 'own', priority: PRIORITY.cranes }, ({ rand }) => {
    const now = sim.now()
    for (const e of sim.cranes.entities) {
      const crane = e.Crane
      const before = crane.state
      const gangBefore = crane.gang.length
      let dirty = false

      if (crane.state === 'moving' || crane.state === 'service' || crane.state === 'broken') {
        if (now < crane.until) continue
        if (crane.state !== 'moving') {
          crane.condition = 1
          sim.notice('info', `Crane ${crane.index + 1} is back in service.`, e.id)
        }
        crane.state = 'idle'
      }

      if (crane.state === 'cycling') {
        const boxId = crane.load
        const box = boxId !== null ? world.getComponent(boxId, Container) : undefined
        if (boxId !== null && box) {
          if (box.state === 'claimed' && now >= crane.pickAt) {
            box.state = 'lifted'
            box.holder = e.id
            box.since = now
            world.markChanged(boxId, Container)
          }
          if (box.state === 'lifted' && now >= crane.dropAt) land(boxId, box, crane, now)
        }
        if (now < crane.doneAt) continue
        crane.load = null
        crane.moves += 1
        crane.condition = Math.max(0, crane.condition - CRANE_WEAR)
        dirty = true
        const risk = crane.condition < WEAR_DANGER ? (WEAR_DANGER - crane.condition) ** 2 * 0.4 : 0
        // Always draw, so a crane's luck does not depend on its condition history.
        if (rand.uniform() < risk) {
          releaseGang(crane)
          crane.state = 'broken'
          crane.until = now + SLOW_REPAIR_STEPS
          world.markChanged(e.id, Crane)
          sim.notice('bad', `Crane ${crane.index + 1} has broken down.`, e.id)
          continue
        }
      }

      crane.state = startLift(e.id, crane, now)
      if (dirty || crane.state !== before || crane.state === 'cycling' || crane.gang.length !== gangBefore) {
        world.markChanged(e.id, Crane)
      }
    }
  })

  /** Set a lifted box down in the slot the crane reserved for it. */
  function land(boxId: Entity, box: ContainerData, crane: CraneData, now: number): void {
    // The ship stays alongside until its last box in flight is down.
    const shipId = world.getComponent(crane.berth, Berth)?.ship ?? null
    box.state = 'yard'
    box.holder = crane.berth
    box.slot = crane.toSlot
    box.since = now
    const life = cargo(box.kind).life
    box.spoilAt = life > 0 ? now + life : 0
    world.markChanged(boxId, Container)
    world.markChanged(crane.berth, Berth)
    if (shipId !== null) {
      const ship = world.getComponent(shipId, Ship)
      if (ship) {
        ship.inFlight -= 1
        world.markChanged(shipId, Ship)
      }
    }
    sim.port(Stats).unloaded += 1
    sim.touch(Stats)
  }

  // ── The gate ─────────────────────────────────────────────────────────────
  /** A box leaves the port: fee in (unless it spoiled), entity gone. */
  const deliver = (boxId: Entity, box: ContainerData, now: number): void => {
    const stats = sim.port(Stats)
    if (spoiled(box, now)) {
      stats.spoiled += 1
      stats.hourSpoiled += 1
      sim.addReputation(REP_SPOILED)
    } else {
      sim.post('fees', cargo(box.kind).fee)
    }
    stats.delivered += 1
    stats.hourDelivered += 1
    sim.touch(Stats)
    world.despawn(boxId)
  }

  /** How deep into a shed's stock the gate looks for a box customs has cleared. */
  const GATE_REACH = 8
  /** Index in `stock` of the next releasable box (express first), or -1. */
  const releasable = (stock: readonly number[], now: number): number => {
    let found = -1
    const reach = Math.min(stock.length, GATE_REACH)
    for (let i = 0; i < reach; i++) {
      const box = world.getComponent(stock[i]!, Container)
      if (!box || now - box.since < cargo(box.kind).customs) continue
      if (box.kind === EXPRESS) return i
      if (found < 0) found = i
    }
    return found
  }

  world.system('harbor:gate', { schedule: 'fixed', ...perMinute(5, 2), priority: PRIORITY.gate }, () => {
    const gate = sim.port(Gate)
    const now = sim.now()
    const sheds = sim.warehouses.entities
    if (sheds.length === 0) return
    const hour = hourOfDay(now)
    const open = gate.night || (hour >= GATE_OPENS && hour < GATE_CLOSES)
    let dirty = false

    if (open) {
      const labor = sim.port(Labor)
      for (let lane = 0; lane < gate.lanes.length; lane++) {
        if (now < (gate.lanes[lane] ?? 0)) continue
        if (labor.idle.length === 0) break
        let picked = false
        for (let k = 0; k < sheds.length; k++) {
          const shed = sheds[(gate.cursor + k) % sheds.length]!
          const at = releasable(shed.Warehouse.stock, now)
          if (at < 0) continue
          const boxId = shed.Warehouse.stock.splice(at, 1)[0]!
          world.markChanged(shed.id, Warehouse)
          const workerId = labor.idle.pop()!
          const worker = world.getComponent(workerId, Worker)!
          worker.job = 'load'
          worker.target = boxId
          worker.since = now
          worker.until = now + LOAD_STEPS
          world.markChanged(workerId, Worker)
          labor.loading += 1
          sim.touch(Labor)
          const box = world.getComponent(boxId, Container)!
          box.state = 'gate'
          box.holder = workerId
          world.markChanged(boxId, Container)
          gate.lanes[lane] = now + TRUCK_STEPS
          gate.cursor = (gate.cursor + k + 1) % sheds.length
          picked = true
          dirty = true
          break
        }
        if (!picked) break
      }
    }

    if (gate.rail && now >= gate.nextTrain) {
      let taken = 0
      for (const shed of sheds) {
        const stock = shed.Warehouse.stock
        let moved = false
        while (taken < TRAIN_CAPACITY && stock.length > 0) {
          const boxId = stock[0]!
          const box = world.getComponent(boxId, Container)
          if (!box || now - box.since < cargo(box.kind).customs) break
          stock.shift()
          deliver(boxId, box, now)
          taken += 1
          moved = true
        }
        if (moved) world.markChanged(shed.id, Warehouse)
        if (taken >= TRAIN_CAPACITY) break
      }
      gate.nextTrain = now + TRAIN_EVERY
      dirty = true
      if (taken > 0) sim.notice('info', `Freight train away with ${taken} boxes.`)
    }
    if (dirty) sim.touch(Gate)
  })

  // ── Labor: carriers between the yards and the sheds ──────────────────────
  const zoneDistance = (berthIndex: number, shedIndex: number): number =>
    Math.abs(berthIndex - (shedIndex % 8)) + 2 * Math.floor(shedIndex / 8)

  /** The nearest shed with room; reefers go to a cold store if any has room. */
  const chooseShed = (
    sheds: ReadonlyArray<{ id: Entity; Warehouse: WarehouseData }>,
    berthIndex: number,
    kind: number,
  ): { id: Entity; shed: WarehouseData; distance: number } | null => {
    let best: { id: Entity; shed: WarehouseData; distance: number } | null = null
    let bestScore = Infinity
    for (const e of sheds) {
      const shed = e.Warehouse
      if (shed.stock.length + shed.inbound >= shed.capacity) continue
      const distance = zoneDistance(berthIndex, shed.index)
      // A reefer treats any cold store as closer than any ordinary shed.
      const score = distance + (kind === REEFER && !shed.cold ? 1000 : 0)
      if (score < bestScore) {
        bestScore = score
        best = { id: e.id, shed, distance }
      }
    }
    return best
  }

  world.system('harbor:labor', { schedule: 'fixed', ...perMinute(5, 3), priority: PRIORITY.labor }, () => {
    const now = sim.now()
    const labor = sim.port(Labor)
    const stats = sim.port(Stats)

    // Finish what is due.
    if (labor.hauling > 0 || labor.loading > 0) {
      for (const e of sim.workers.entities) {
        const worker = e.Worker
        if (worker.job === 'idle' || worker.job === 'gang' || now < worker.until) continue
        if (worker.job === 'haul') {
          const boxId = worker.target
          const box = boxId !== null ? world.getComponent(boxId, Container) : undefined
          const shed = worker.dest !== null ? world.getComponent(worker.dest, Warehouse) : undefined
          if (boxId !== null && box && worker.dest !== null && shed) {
            shed.inbound -= 1
            shed.stock.push(boxId)
            world.markChanged(worker.dest, Warehouse)
            box.state = 'stored'
            box.holder = worker.dest
            box.since = now
            // Cold keeps a reefer fresh from here on; one that spoiled on the way stays spoiled.
            if (shed.cold && !spoiled(box, now)) box.spoilAt = 0
            world.markChanged(boxId, Container)
            stats.stored += 1
            sim.touch(Stats)
          }
          const out = worker.until - worker.since
          worker.job = 'return'
          worker.target = null
          worker.since = now
          worker.until = now + Math.round(out * HAUL_RETURN)
          world.markChanged(e.id, Worker)
        } else if (worker.job === 'return') {
          labor.hauling -= 1
          sim.idleWorker(e.id)
        } else {
          const boxId = worker.target
          const box = boxId !== null ? world.getComponent(boxId, Container) : undefined
          if (boxId !== null && box) deliver(boxId, box, now)
          labor.loading -= 1
          sim.idleWorker(e.id)
        }
      }
    }

    // Send idle hands to the yards. Only the top box of a stack can be taken,
    // so the candidates are the tops; taking one exposes the box beneath it.
    if (labor.idle.length === 0) return
    const sheds = sim.warehouses.entities
    if (sheds.length === 0) return
    const urgentFirst = sim.port(Orders).reeferFirst
    interface Candidate { berth: Entity; data: BerthData; slot: number; id: Entity; box: ContainerData; urgent: boolean }
    const candidates: Candidate[] = []
    const offer = (berth: Entity, data: BerthData, slot: number): void => {
      const id = data.yard[slot] ?? 0
      if (id === 0) return
      const box = world.getComponent(id, Container)
      // A slot a crane has reserved but not yet filled blocks its stack.
      if (!box || box.state !== 'yard') return
      candidates.push({ berth, data, slot, id, box, urgent: urgentFirst && box.kind !== DRY })
    }
    for (const b of sim.berths.entities) {
      if (b.Berth.level === 0) continue
      for (const slot of topSlots(b.Berth.yard)) offer(b.id, b.Berth, slot)
    }
    if (candidates.length === 0) return

    const slow = sim.port(Weather).kind === 'rain' ? RAIN_SLOWDOWN : 1
    let sent = 0
    while (labor.idle.length > 0 && candidates.length > 0) {
      // The most pressing box: urgent cargo first, then the longest wait.
      let at = 0
      for (let i = 1; i < candidates.length; i++) {
        const c = candidates[i]!
        const best = candidates[at]!
        if (c.urgent !== best.urgent ? c.urgent : c.box.since < best.box.since) at = i
      }
      const pick = candidates[at]!
      const dest = chooseShed(sheds, pick.data.index, pick.box.kind)
      if (!dest) break
      candidates[at] = candidates[candidates.length - 1]!
      candidates.pop()

      const workerId = labor.idle.pop()!
      const worker = world.getComponent(workerId, Worker)!
      worker.job = 'haul'
      worker.target = pick.id
      worker.berth = pick.berth
      worker.dest = dest.id
      worker.since = now
      worker.until = now + Math.round((HAUL_STEPS + HAUL_PER_ZONE * dest.distance) * slow)
      world.markChanged(workerId, Worker)
      labor.hauling += 1
      dest.shed.inbound += 1
      world.markChanged(dest.id, Warehouse)
      pick.data.yard[pick.slot] = 0
      world.markChanged(pick.berth, Berth)
      pick.box.state = 'hauled'
      pick.box.holder = workerId
      pick.box.since = now
      world.markChanged(pick.id, Container)
      sent += 1
      if (pick.slot % YARD_TIERS > 0) offer(pick.berth, pick.data, pick.slot - 1)
    }
    if (sent > 0) sim.touch(Labor)
  })

  // ── The books ────────────────────────────────────────────────────────────
  world.system('harbor:books', { schedule: 'fixed', ...perMinute(1, 7), priority: PRIORITY.books }, () => {
    const now = sim.now()
    const ledger = sim.port(Ledger)
    const stats = sim.port(Stats)

    sim.post('wages', (sim.port(Labor).hired * WAGE_PER_HOUR) / 60)
    let upkeep = 0
    for (const e of sim.cranes.entities) upkeep += CRANE_UPKEEP_PER_HOUR[e.Crane.tier] ?? CRANE_UPKEEP_PER_HOUR[1]
    for (const e of sim.berths.entities) upkeep += e.Berth.level * BERTH_UPKEEP_PER_HOUR
    for (const e of sim.warehouses.entities) upkeep += e.Warehouse.cold ? COLD_UPKEEP_PER_HOUR : WAREHOUSE_UPKEEP_PER_HOUR
    sim.post('upkeep', upkeep / 60)
    if (ledger.cash < 0) sim.post('interest', (-ledger.cash * OVERDRAFT_RATE) / 1440)

    const hour = Math.floor(now / HOUR)
    if (hour !== ledger.hour) {
      const first = ledger.hour < 0
      ledger.hour = hour
      ledger.history.push(Math.round(ledger.cash))
      if (ledger.history.length > HISTORY_LIMIT) ledger.history.shift()
      if (!first) {
        stats.throughput.push(stats.hourDelivered)
        if (stats.throughput.length > HISTORY_LIMIT) stats.throughput.shift()
        let anchored = 0
        for (const e of sim.ships.entities) if (e.Ship.state === 'anchored') anchored++
        stats.queue.push(anchored)
        if (stats.queue.length > HISTORY_LIMIT) stats.queue.shift()
        if (stats.hourSpoiled > 0) {
          sim.notice('warn', `${stats.hourSpoiled} reefer${stats.hourSpoiled === 1 ? '' : 's'} spoiled before reaching the gate.`)
        }
      }
      stats.hourDelivered = 0
      stats.hourSpoiled = 0
      sim.touch(Stats)
    }
    const day = Math.floor(now / DAY)
    if (day !== ledger.day) {
      const first = ledger.day < 0
      ledger.day = day
      if (!first) {
        const t = ledger.today
        const net = t.fees + t.dues + t.charters + t.grants - t.wages - t.upkeep - t.repairs - t.penalties - t.capital - t.interest
        ledger.yesterday = t
        ledger.today = noMoney()
        sim.notice(net >= 0 ? 'good' : 'warn', `Day ${day} closed ${net >= 0 ? 'up' : 'down'} ${money(Math.abs(net))}.`)
      }
    }
    sim.touch(Ledger)
  })

  // ── Rush charters ────────────────────────────────────────────────────────
  world.system(
    'harbor:offers',
    { schedule: 'fixed', ...perMinute(1, 9), rng: 'own', priority: PRIORITY.offers },
    ({ rand }) => {
      const now = sim.now()
      const charter = sim.port(Charter)
      for (const e of sim.offers.entities) {
        if (now < e.Offer.expires) continue
        world.despawn(e.id)
        sim.notice('info', `The charter for ${e.Offer.name} went to another port.`)
      }
      if (sim.port(Port).sandbox || charter.stage < STAGE_PANAMAX || isOver(sim)) return
      if (charter.nextOfferAt === 0) {
        charter.nextOfferAt = now + Math.round(rand.uniformRange(OFFER_EVERY[0], OFFER_EVERY[1]) / MIN) * MIN
        sim.touch(Charter)
        return
      }
      if (now < charter.nextOfferAt) return
      charter.nextOfferAt = now + Math.round(rand.uniformRange(OFFER_EVERY[0], OFFER_EVERY[1]) / MIN) * MIN
      sim.touch(Charter)
      const classes = openClasses()
      if (classes.length === 0 || sim.offers.size > 0) return
      const klass = classes[rand.uniformInt(classes.length)] ?? 0
      const spec = SHIP_CLASSES[klass]!
      const teu = spec.teu[0] + rand.uniformInt(Math.floor((spec.teu[1] - spec.teu[0]) / 2) + 1)
      const bonus = Math.round((teu * 90 + spec.dues * 1.5) / 100) * 100
      const name = shipName(rand.uniformInt(NAME_HEADS), rand.uniformInt(NAME_TAILS))
      const id = world.spawn([
        entry(
          Offer,
          Offer.create({
            name,
            line: rand.uniformInt(LINES.length),
            klass,
            teu,
            bonus,
            penalty: Math.round((bonus * 0.4) / 100) * 100,
            window: Math.round(spec.laytime * 0.6),
            expires: now + OFFER_TTL,
          }),
        ),
      ])
      sim.notice('info', `Rush charter on offer: ${name}, ${teu} express boxes, ${money(bonus)} bonus.`, id)
    },
  )

  // ── The charter: milestones, victory and ruin ────────────────────────────
  const goalsMet = (goals: MilestoneGoals): boolean => {
    const stats = sim.port(Stats)
    if (goals.delivered !== undefined && stats.delivered < goals.delivered) return false
    if (goals.onTime !== undefined && stats.onTime < goals.onTime) return false
    if (goals.reputation !== undefined && sim.port(Port).reputation < goals.reputation) return false
    if (goals.berths !== undefined && sim.openBerths() < goals.berths) return false
    if (goals.cash !== undefined && sim.port(Ledger).cash < goals.cash) return false
    return true
  }

  world.system('harbor:charter', { schedule: 'fixed', ...perMinute(1, 11), priority: PRIORITY.charter }, () => {
    const charter = sim.port(Charter)
    const port = sim.port(Port)
    // A port that has won its charter plays on without a verdict hanging over it.
    if (port.sandbox || charter.lost !== '' || charter.won) return
    if (sim.port(Ledger).cash < -OVERDRAFT_LIMIT) {
      charter.lost = 'bankrupt'
      sim.touch(Charter)
      sim.notice('bad', 'The bank has called the loan. The port is bankrupt.')
      world.emit(GameOver, { won: false, reason: 'The bank called the loan.' })
      return
    }
    if (port.reputation < LICENCE_FLOOR) {
      charter.lost = 'licence'
      sim.touch(Charter)
      sim.notice('bad', 'No line will call here any more. The harbour licence is revoked.')
      world.emit(GameOver, { won: false, reason: 'The shipping lines struck the port off.' })
      return
    }
    const milestone = MILESTONES[charter.stage]
    if (!milestone || !goalsMet(milestone.goals)) return
    charter.stage += 1
    sim.post('grants', milestone.reward)
    sim.addReputation(REP_MILESTONE)
    world.emit(MilestoneReached, { stage: charter.stage, title: milestone.title })
    if (charter.stage >= MILESTONES.length) {
      charter.won = true
      sim.notice('good', `${milestone.title}: the charter is complete. ${port.name} is the hub of the coast.`)
      world.emit(GameOver, { won: true, reason: 'The charter is complete.' })
    } else {
      const grant = milestone.reward > 0 ? ` Grant ${money(milestone.reward)}.` : ''
      sim.notice('good', `Milestone reached: ${milestone.title}.${grant}`)
    }
    sim.touch(Charter)
  })
}

/** Dues a ship of this class and size owes; exported for the UI's contract read-out. */
export const duesFor = (klass: number, teu: number): number => shipClass(klass).dues + DUES_PER_TEU * teu
