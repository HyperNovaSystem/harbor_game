/**
 * Founding a port: the only place entities are created outside a system.
 *
 * `career` is the game. `hub` is exemplar #2's entity mix laid out as a
 * sandbox — 8 deep berths, 12 cranes, 500 workers, 40 warehouses holding
 * 5,000 boxes and 200 loaded ships in the roadstead, about 20,000 entities —
 * which is what the performance budget is measured against. `bare` is an
 * empty quay for tests to build on.
 */
import { entry, type Entity } from '@domecs/core'
import {
  Berth,
  Charter,
  Clock,
  Container,
  Crane,
  Gate,
  Labor,
  Ledger,
  Log,
  Orders,
  Port,
  Stats,
  Warehouse,
  Weather,
  Worker,
} from './components.js'
import {
  DRY,
  LINES,
  MAX_BERTHS,
  NAME_HEADS,
  NAME_TAILS,
  REEFER,
  SHIP_CLASSES,
  START_CASH,
  START_REPUTATION,
  TRAIN_EVERY,
  WAREHOUSE_CAPACITY,
  YARD_SLOTS,
  shipClass,
  shipName,
} from './data.js'
import type { Sim } from './sim.js'
import { HOUR, START_STEP } from './time.js'
import { emptyYard, placeSlot } from './yard.js'

export type Scenario = 'career' | 'hub' | 'bare'

export interface FoundOptions {
  scenario?: Scenario
  name?: string
  /** Berth level by index, 0 = closed; berths not listed stay closed. */
  berths?: readonly number[]
  /** Cranes by berth index. */
  cranes?: readonly number[]
  craneTier?: number
  workers?: number
  warehouses?: number
  /** How many of the warehouses are cold stores (the last ones built). */
  coldWarehouses?: number
  lanes?: number
  nightGate?: boolean
  rail?: boolean
  cash?: number
  reputation?: number
  /** Charter stage to start at; see MILESTONES. */
  stage?: number
  sandbox?: boolean
  arrivals?: boolean
  arrivalScale?: number
  calm?: boolean
  /** Ships already at anchor, in queue order. */
  ships?: ReadonlyArray<{ teu: number; klass?: number; charter?: boolean }>
  /** Random loaded ships already at anchor (in addition to `ships`). */
  fleet?: number
  /** Boxes already ashore: in the sheds, spilling into the yards. */
  stored?: number
}

const PRESETS: Record<Scenario, FoundOptions> = {
  // Two feeders are already in the roads, so the first minute of a new port has work in it.
  career: { berths: [1, 1], cranes: [2, 1], workers: 48, warehouses: 4, lanes: 2, ships: [{ teu: 26 }, { teu: 34 }] },
  hub: {
    name: 'Meridian Hub',
    berths: [3, 3, 3, 3, 3, 3, 3, 3],
    cranes: [2, 2, 2, 2, 1, 1, 1, 1],
    craneTier: 2,
    workers: 500,
    warehouses: 40,
    coldWarehouses: 8,
    lanes: 8,
    nightGate: true,
    rail: true,
    cash: 2_000_000,
    reputation: 80,
    stage: 3,
    sandbox: true,
    fleet: 200,
    stored: 5_000,
  },
  bare: { arrivals: false, calm: true },
}

/** Build the port in `sim`'s world and return the port entity. */
export function foundPort(sim: Sim, options: FoundOptions = {}): Entity {
  const { world } = sim
  const o: FoundOptions = { ...PRESETS[options.scenario ?? 'career'], ...options }
  const rand = world.rand

  const portId = world.spawn([
    entry(
      Port,
      Port.create({
        name: o.name ?? 'Port Meridian',
        sandbox: o.sandbox ?? false,
        arrivals: o.arrivals ?? true,
        arrivalScale: o.arrivalScale ?? 1,
        calm: o.calm ?? false,
        reputation: o.reputation ?? START_REPUTATION,
      }),
    ),
    entry(Clock, Clock.create()),
    entry(Ledger, Ledger.create({ cash: o.cash ?? START_CASH })),
    entry(Weather, Weather.create()),
    entry(Labor, Labor.create()),
    entry(
      Gate,
      Gate.create({
        lanes: new Array<number>(o.lanes ?? 0).fill(0),
        night: o.nightGate ?? false,
        rail: o.rail ?? false,
        nextTrain: o.rail ? START_STEP + TRAIN_EVERY : 0,
      }),
    ),
    entry(Charter, Charter.create({ stage: o.stage ?? 0 })),
    entry(Stats, Stats.create()),
    entry(Orders, Orders.create()),
    entry(Log, Log.create()),
  ])

  const berthIds: Entity[] = []
  for (let index = 0; index < MAX_BERTHS; index++) {
    const level = Math.max(0, Math.min(3, o.berths?.[index] ?? 0))
    berthIds.push(
      world.spawn([
        entry(
          Berth,
          Berth.create({ index, level, state: level > 0 ? 'free' : 'closed', yard: emptyYard(YARD_SLOTS[level] ?? 0) }),
        ),
      ]),
    )
  }

  const sheds = o.warehouses ?? 0
  const cold = Math.min(sheds, o.coldWarehouses ?? 0)
  const shedIds: Entity[] = []
  for (let index = 0; index < sheds; index++) {
    shedIds.push(
      world.spawn([
        entry(Warehouse, Warehouse.create({ index, cold: index >= sheds - cold, capacity: WAREHOUSE_CAPACITY })),
      ]),
    )
  }

  let craneIndex = 0
  for (let b = 0; b < MAX_BERTHS; b++) {
    for (let n = 0; n < (o.cranes?.[b] ?? 0); n++) {
      world.spawn([entry(Crane, Crane.create({ index: craneIndex++, berth: berthIds[b]!, tier: o.craneTier ?? 1 }))])
    }
  }

  const labor = world.getComponent(portId, Labor)!
  for (let i = 0; i < (o.workers ?? 0); i++) labor.idle.push(world.spawn([entry(Worker, Worker.create())]))
  labor.hired = labor.idle.length

  const reefers = (o.stage ?? 0) >= 2
  for (const spec of o.ships ?? []) {
    const klass = spec.klass ?? 0
    sim.spawnShip(
      {
        klass,
        teu: spec.teu,
        line: rand.uniformInt(LINES.length),
        name: shipName(rand.uniformInt(NAME_HEADS), rand.uniformInt(NAME_TAILS)),
        state: 'anchored',
        reefers,
        ...(spec.charter ? { charter: { bonus: 0, penalty: 0, window: shipClass(klass).laytime } } : {}),
      },
      rand,
    )
  }
  let deepest = 0
  for (const level of o.berths ?? []) deepest = Math.max(deepest, level)
  for (let i = 0; i < (o.fleet ?? 0) && deepest > 0; i++) {
    const klass = rand.uniformInt(Math.min(SHIP_CLASSES.length, deepest))
    const [lo, hi] = shipClass(klass).teu
    sim.spawnShip(
      {
        klass,
        teu: lo + rand.uniformInt(hi - lo + 1),
        line: rand.uniformInt(LINES.length),
        name: shipName(rand.uniformInt(NAME_HEADS), rand.uniformInt(NAME_TAILS)),
        state: 'anchored',
        reefers,
      },
      rand,
    )
  }

  // Cargo already ashore: cleared customs an hour ago, so the gate can start at once.
  let left = o.stored ?? 0
  const since = START_STEP - HOUR
  const box = (kind: number, state: 'stored' | 'yard', holder: Entity, slot: number): Entity =>
    world.spawn([
      entry(
        Container,
        Container.create({
          kind, line: rand.uniformInt(LINES.length), livery: rand.uniformInt(3), state, holder, slot, since,
        }),
      ),
    ])
  for (let round = 0; left > 0 && shedIds.length > 0 && round < WAREHOUSE_CAPACITY; round++) {
    for (const shedId of shedIds) {
      if (left === 0) break
      const shed = world.getComponent(shedId, Warehouse)!
      if (shed.stock.length >= shed.capacity - 5) continue
      shed.stock.push(box(shed.cold ? REEFER : DRY, 'stored', shedId, 0))
      left -= 1
    }
  }
  for (const berthId of berthIds) {
    const berth = world.getComponent(berthId, Berth)!
    // Leave a good third of every yard free so the cranes can start.
    for (let n = 0; left > 0 && n < berth.yard.length * 0.6; n++) {
      const slot = placeSlot(berth.yard)
      if (slot < 0) break
      berth.yard[slot] = box(DRY, 'yard', berthId, slot)
      left -= 1
    }
  }

  sim.notice('info', `${world.getComponent(portId, Port)!.name} is open for business.`)
  return portId
}
