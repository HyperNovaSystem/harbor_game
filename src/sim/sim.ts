/**
 * The handful of lookups and bookkeeping helpers every system shares.
 *
 * A `Sim` holds live queries and nothing else. In particular it holds no
 * entity ids: the port singleton, the berths, the idle pool — all of it is
 * read back from the world each time, which is what lets a save restore into
 * a freshly built world and carry on (the fault the first Harbor had).
 */
import { entry, type ComponentType, type Entity, type QueryResult, type Rng, type World } from '@domecs/core'
import {
  Berth,
  Charter,
  Container,
  Crane,
  LOG_LIMIT,
  Labor,
  Ledger,
  Log,
  Notice,
  Offer,
  Port,
  Ship,
  Stats,
  Warehouse,
  Weather,
  Worker,
  INCOME_KEYS,
  type BerthData,
  type ContainerData,
  type CraneData,
  type MoneyKey,
  type OfferData,
  type ShipData,
  type Tone,
  type WarehouseData,
  type WorkerData,
} from './components.js'
import { DRY, DUES_PER_TEU, EXPRESS, INBOUND_STEPS, REEFER, REEFER_SHARE, REP_SMOOTHING, shipClass } from './data.js'
import { START_STEP } from './time.js'

export interface ShipSpec {
  klass: number
  teu: number
  line: number
  name: string
  /** `inbound` ships sail in over `eta` steps; `anchored` ones are already in the roadstead. */
  state: 'inbound' | 'anchored'
  eta?: number
  /** Whether the cargo may include reefers. */
  reefers?: boolean
  charter?: { bonus: number; penalty: number; window: number }
}

export interface Sim {
  readonly world: World
  readonly ships: QueryResult<{ Ship: ShipData }>
  readonly cranes: QueryResult<{ Crane: CraneData }>
  readonly workers: QueryResult<{ Worker: WorkerData }>
  readonly warehouses: QueryResult<{ Warehouse: WarehouseData }>
  readonly berths: QueryResult<{ Berth: BerthData }>
  readonly offers: QueryResult<{ Offer: OfferData }>
  readonly containers: QueryResult<{ Container: ContainerData }>

  /** The port singleton. Throws when the world has not been founded. */
  portId(): Entity
  /** A component of the port singleton. */
  port<T>(type: ComponentType<T>): T
  /** Mark a port component changed after writing to it. */
  touch<T>(type: ComponentType<T>): void
  /**
   * The port clock: steps since midnight of day 1. It is the engine's fixed
   * step count (`world.time.fixedTick`, snapshotted) from the 06:00 opening,
   * so inside a step it is that step's number, and between steps the last
   * one's.
   */
  now(): number

  /** Book money: income keys add to the cash, cost keys take from it. */
  post(key: MoneyKey, amount: number): void
  /** Nudge the reputation directly (milestones, spoiled cargo). */
  addReputation(delta: number): void
  /** Mark one ship's service out of 100; the reputation moves a step towards the mark. */
  rateService(mark: number): void
  /** Write the harbour master's log and raise a toast. */
  notice(tone: Tone, text: string, entity?: Entity): void

  berthAt(index: number): { id: Entity; berth: BerthData } | undefined
  openBerths(): number
  /** Laytime used so far: time since the anchor dropped, less any storm. */
  waited(ship: ShipData): number

  spawnShip(spec: ShipSpec, rand: Rng): Entity
  /** Despawn a ship and whatever is still in its hold. */
  removeShip(id: Entity): void

  /** Take a worker out of the idle pool. */
  takeWorker(): Entity | undefined
  /** Put a worker back in the idle pool. */
  idleWorker(id: Entity): void
}

const sims = new WeakMap<World, Sim>()

/**
 * The {@link Sim} of a world `installHarbor` set up: how a command handler,
 * defined once for every world, finds the one it is running in.
 */
export function simOf(world: World): Sim {
  const sim = sims.get(world)
  if (sim === undefined) throw new Error('harbor: this world has no harbor installed (installHarbor)')
  return sim
}

export function createSim(world: World): Sim {
  const ports = world.query([Port] as const)
  let portCache = -1

  const sim: Sim = {
    world,
    ships: world.query([Ship] as const),
    cranes: world.query([Crane] as const),
    workers: world.query([Worker] as const),
    warehouses: world.query([Warehouse] as const),
    berths: world.query([Berth] as const),
    offers: world.query([Offer] as const),
    containers: world.query([Container] as const),

    portId() {
      if (portCache >= 0 && world.has(portCache, Port)) return portCache
      const first = ports.entities[0]
      if (!first) throw new Error('harbor: no port in this world — call foundPort() or restore a save')
      portCache = first.id
      return portCache
    },
    port(type) {
      const value = world.getComponent(sim.portId(), type)
      if (value === undefined) throw new Error(`harbor: the port has no ${type.name}`)
      return value
    },
    touch(type) {
      world.markChanged(sim.portId(), type)
    },
    now() {
      return START_STEP + world.time.fixedTick
    },

    post(key, amount) {
      if (amount === 0) return
      const ledger = sim.port(Ledger)
      ledger.cash += INCOME_KEYS.includes(key) ? amount : -amount
      ledger.today[key] += amount
      ledger.total[key] += amount
      sim.touch(Ledger)
    },
    addReputation(delta) {
      const port = sim.port(Port)
      const next = Math.max(0, Math.min(100, port.reputation + delta))
      if (next === port.reputation) return
      port.reputation = next
      sim.touch(Port)
    },
    rateService(mark) {
      const port = sim.port(Port)
      sim.addReputation((Math.max(0, Math.min(100, mark)) - port.reputation) * REP_SMOOTHING)
    },
    notice(tone, text, entity) {
      const log = sim.port(Log)
      log.entries.push({ step: sim.now(), tone, text })
      if (log.entries.length > LOG_LIMIT) log.entries.splice(0, log.entries.length - LOG_LIMIT)
      sim.touch(Log)
      world.emit(Notice, entity === undefined ? { tone, text } : { tone, text, entity })
    },

    berthAt(index) {
      for (const e of sim.berths.entities) {
        if (e.Berth.index === index) return { id: e.id, berth: e.Berth }
      }
      return undefined
    },
    openBerths() {
      let n = 0
      for (const e of sim.berths.entities) if (e.Berth.level > 0) n++
      return n
    },
    waited(ship) {
      const weather = sim.port(Weather)
      return sim.now() - ship.anchoredAt - (weather.stormSteps - ship.stormMark)
    },

    spawnShip(spec, rand) {
      const port = sim.port(Port)
      const now = sim.now()
      const klass = shipClass(spec.klass)
      const anchored = spec.state === 'anchored'
      const id = world.spawn([
        entry(
          Ship,
          Ship.create({
            name: spec.name,
            line: spec.line,
            klass: klass.id,
            state: spec.state,
            seq: port.shipSeq,
            since: now,
            until: anchored ? 0 : now + (spec.eta ?? INBOUND_STEPS),
            anchoredAt: anchored ? now : 0,
            stormMark: sim.port(Weather).stormSteps,
            laytime: klass.laytime,
            dues: klass.dues + DUES_PER_TEU * spec.teu,
            total: spec.teu,
            charter: spec.charter !== undefined,
            charterBonus: spec.charter?.bonus ?? 0,
            charterPenalty: spec.charter?.penalty ?? 0,
            charterWindow: spec.charter?.window ?? 0,
          }),
        ),
      ])
      port.shipSeq += 1
      sim.touch(Port)
      // spawn() stores a shallow copy; write the hold through the live component.
      const ship = world.getComponent(id, Ship)!
      for (let slot = 0; slot < spec.teu; slot++) {
        const kind = spec.charter ? EXPRESS : spec.reefers && rand.uniform() < REEFER_SHARE ? REEFER : DRY
        ship.hold.push(
          world.spawn([
            entry(
              Container,
              Container.create({
                kind,
                line: spec.line,
                livery: rand.uniformInt(3),
                state: 'aboard',
                holder: id,
                slot,
                since: now,
              }),
            ),
          ]),
        )
      }
      if (anchored) {
        sim.port(Stats).arrivals += 1
        sim.touch(Stats)
      }
      return id
    },
    removeShip(id) {
      const ship = world.getComponent(id, Ship)
      if (!ship) return
      for (const box of ship.hold) world.despawn(box)
      world.despawn(id)
    },

    takeWorker() {
      const labor = sim.port(Labor)
      const id = labor.idle.pop()
      if (id !== undefined) sim.touch(Labor)
      return id
    },
    idleWorker(id) {
      const worker = world.getComponent(id, Worker)
      if (!worker) return
      worker.job = 'idle'
      worker.target = null
      worker.berth = null
      worker.dest = null
      worker.until = 0
      world.markChanged(id, Worker)
      sim.port(Labor).idle.push(id)
      sim.touch(Labor)
    },
  }
  sims.set(world, sim)
  return sim
}

/** Whether the port has reached a verdict; a lost port takes no more traffic. */
export function isOver(sim: Sim): boolean {
  const charter = sim.port(Charter)
  return charter.lost !== ''
}

/**
 * Whether a box has spoiled by `now`: a reefer past its deadline. Cold
 * keeps a fresh reefer from spoiling, but cannot undo it, so a spoiled box
 * keeps its deadline wherever it goes and the gate still knows.
 */
export function spoiled(box: ContainerData, now: number): boolean {
  return box.spoilAt > 0 && now > box.spoilAt
}
