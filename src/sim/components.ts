/**
 * Every piece of authoritative state in Harbor Authority is a component on an
 * entity. Systems close over nothing but the world: there are no id arrays or
 * caches held outside it, so a snapshot restored into a fresh world carries on
 * exactly where the saved one stopped.
 *
 * Relationships are stored as data on the owning side — a ship's `hold`, a
 * berth's `yard`, a warehouse's `stock` — which keeps every hot-path lookup
 * O(1) without scanning the 20,000 containers of a busy port.
 */
import {
  defineComponent,
  defineEvent,
  defineResource,
  type ComponentOptions,
  type Entity,
} from '@domecs/core'
import {
  START_CASH,
  START_REPUTATION,
  type DispatchPolicy,
  type WeatherKind,
} from './data.js'
import { START_STEP } from './time.js'

/**
 * `defineComponent<T, 'Name'>('Name')` needs the name twice to keep it as a
 * literal type (which is what makes `view.Ship` typed in tuple queries). This
 * curried form states it once.
 */
const component =
  <T>() =>
  <const N extends string>(name: N, options?: ComponentOptions<T>) =>
    defineComponent<T, N>(name, options)

/** Bumped whenever a component changes shape; saves from another format are not loaded. */
export const SAVE_FORMAT = 2

// ── The port (one entity carries all of these) ──────────────────────────────

export interface PortData {
  name: string
  format: number
  /** Sandbox ports have no charter, no bankruptcy and infinitely patient ships. */
  sandbox: boolean
  /** Random traffic on/off, and its rate multiplier. */
  arrivals: boolean
  arrivalScale: number
  /** Fair weather for ever: no rain, fog or storms. */
  calm: boolean
  /** 0..100. Drives how many ships the lines send. */
  reputation: number
  policy: DispatchPolicy
  /** Ships are numbered in the order they appear; FIFO berthing reads this. */
  shipSeq: number
}
export const Port = component<PortData>()('Port', {
  defaults: {
    name: 'Port Meridian',
    format: SAVE_FORMAT,
    sandbox: false,
    arrivals: true,
    arrivalScale: 1,
    calm: false,
    reputation: START_REPUTATION,
    policy: 'fifo',
    shipSeq: 0,
  },
  schema: {
    fields: {
      name: { kind: 'string' },
      format: { kind: 'number', readonly: true },
      sandbox: { kind: 'boolean' },
      arrivals: { kind: 'boolean', description: 'Whether the shipping lines send random traffic.' },
      arrivalScale: { kind: 'number', min: 0, description: 'Multiplier on the arrival rate.' },
      calm: { kind: 'boolean', description: 'Disable weather.' },
      reputation: { kind: 'number', min: 0, max: 100, description: 'Standing with the shipping lines.' },
      policy: { kind: 'enum', options: ['fifo', 'express', 'smallest', 'largest'] },
      shipSeq: { kind: 'number', readonly: true },
    },
  },
})

export interface ClockData {
  /** Fixed steps since midnight of day 1 (15 per port minute). */
  step: number
}
export const Clock = component<ClockData>()('Clock', { defaults: { step: START_STEP } })

/** Ledger categories. Income first, then costs; all amounts are positive. */
export interface Money {
  fees: number
  dues: number
  charters: number
  grants: number
  wages: number
  upkeep: number
  repairs: number
  penalties: number
  capital: number
  interest: number
}
export type MoneyKey = keyof Money
export const INCOME_KEYS: readonly MoneyKey[] = ['fees', 'dues', 'charters', 'grants']
export const COST_KEYS: readonly MoneyKey[] = ['wages', 'upkeep', 'repairs', 'penalties', 'capital', 'interest']
export const noMoney = (): Money => ({
  fees: 0, dues: 0, charters: 0, grants: 0, wages: 0, upkeep: 0, repairs: 0, penalties: 0, capital: 0, interest: 0,
})

export interface LedgerData {
  cash: number
  today: Money
  yesterday: Money
  total: Money
  /** Cash at the top of each port hour; newest last, 48 kept. */
  history: number[]
  /** The port hour and day the books were last ruled off for. */
  hour: number
  day: number
}
export const Ledger = component<LedgerData>()('Ledger', {
  defaults: {
    cash: START_CASH, today: noMoney(), yesterday: noMoney(), total: noMoney(), history: [], hour: -1, day: -1,
  },
})
export const HISTORY_LIMIT = 48

export interface WeatherData {
  kind: WeatherKind
  since: number
  until: number
  /** What the current spell turns into; the forecast the HUD shows. */
  next: WeatherKind
  /** Storm steps so far. Laytime clocks do not run during a storm. */
  stormSteps: number
  /** The coming storm has been announced. */
  warned: boolean
}
export const Weather = component<WeatherData>()('Weather', {
  defaults: { kind: 'clear', since: 0, until: 0, next: 'clear', stormSteps: 0, warned: false },
})

export interface LaborData {
  /** Idle workers, as a stack of entity ids. */
  idle: number[]
  hired: number
  gangs: number
  hauling: number
  loading: number
}
export const Labor = component<LaborData>()('Labor', {
  defaults: { idle: [], hired: 0, gangs: 0, hauling: 0, loading: 0 },
})

export interface GateData {
  /** One entry per truck lane: the step at which it is free again. */
  lanes: number[]
  night: boolean
  rail: boolean
  nextTrain: number
  /** Round-robin position over the warehouses. */
  cursor: number
}
export const Gate = component<GateData>()('Gate', {
  defaults: { lanes: [], night: false, rail: false, nextTrain: 0, cursor: 0 },
})

export type Defeat = '' | 'bankrupt' | 'licence'
export interface CharterData {
  /** Index of the milestone being worked on; MILESTONES.length once all are done. */
  stage: number
  won: boolean
  lost: Defeat
  nextOfferAt: number
}
export const Charter = component<CharterData>()('Charter', {
  defaults: { stage: 0, won: false, lost: '', nextOfferAt: 0 },
})

export interface StatsData {
  arrivals: number
  berthed: number
  departed: number
  onTime: number
  late: number
  diverted: number
  turnedAway: number
  unloaded: number
  stored: number
  delivered: number
  spoiled: number
  commands: number
  /** Boxes through the gate, and reefers lost, in the current port hour. */
  hourDelivered: number
  hourSpoiled: number
  /** Boxes delivered per port hour; newest last, 48 kept. */
  throughput: number[]
  /** Ships at anchor at the top of each port hour; newest last, 48 kept. */
  queue: number[]
}
export const Stats = component<StatsData>()('Stats', {
  defaults: {
    arrivals: 0, berthed: 0, departed: 0, onTime: 0, late: 0, diverted: 0, turnedAway: 0,
    unloaded: 0, stored: 0, delivered: 0, spoiled: 0, commands: 0,
    hourDelivered: 0, hourSpoiled: 0, throughput: [], queue: [],
  },
})

export interface OrdersData {
  autoService: boolean
  autoRepair: boolean
  reeferFirst: boolean
  holdInStorm: boolean
}
export const Orders = component<OrdersData>()('Orders', {
  defaults: { autoService: false, autoRepair: false, reeferFirst: true, holdInStorm: true },
})

export type Tone = 'info' | 'good' | 'warn' | 'bad'
export interface LogEntry {
  step: number
  tone: Tone
  text: string
}
export interface LogData {
  entries: LogEntry[]
}
/** The harbour master's log. Events are transient; this is what survives a save. */
export const Log = component<LogData>()('Log', { defaults: { entries: [] } })
export const LOG_LIMIT = 80

// ── The quay ────────────────────────────────────────────────────────────────

export type BerthState = 'closed' | 'free' | 'reserved' | 'occupied'
export interface BerthData {
  index: number
  /** 0 = not built; 1..3 = deepest ship class it takes. */
  level: number
  state: BerthState
  ship: Entity | null
  /**
   * Yard stacks, flat: container id, or 0 when empty (see yard.ts). A slot is
   * taken from the moment a crane commits to it, so a lift always has
   * somewhere to land.
   */
  yard: number[]
}
export const Berth = component<BerthData>()('Berth', {
  defaults: { index: 0, level: 0, state: 'closed', ship: null, yard: [] },
})

export type ShipState = 'inbound' | 'anchored' | 'docking' | 'berthed' | 'undocking'
export interface ShipData {
  name: string
  line: number
  klass: number
  state: ShipState
  /** Arrival number; first come, first served reads this. */
  seq: number
  berth: Entity | null
  /** A berth the harbour master promised this ship; the dispatcher honours it. */
  pin: Entity | null
  since: number
  until: number
  /** Step the anchor dropped (laytime starts here) and the storm tally at that moment. */
  anchoredAt: number
  stormMark: number
  laytime: number
  dues: number
  /** Containers still aboard and unclaimed; the last one is lifted first. */
  hold: number[]
  total: number
  /** Claimed by a crane but not yet landed in the yard. */
  inFlight: number
  charter: boolean
  charterBonus: number
  charterPenalty: number
  /** A charter pays its bonus if the ship casts off within this many steps of anchoring. */
  charterWindow: number
  expedited: boolean
}
export const Ship = component<ShipData>()('Ship', {
  defaults: {
    name: '', line: 0, klass: 0, state: 'inbound', seq: 0, berth: null, pin: null,
    since: 0, until: 0, anchoredAt: 0, stormMark: 0, laytime: 0, dues: 0,
    hold: [], total: 0, inFlight: 0,
    charter: false, charterBonus: 0, charterPenalty: 0, charterWindow: 0, expedited: false,
  },
})

export type ContainerState = 'aboard' | 'claimed' | 'lifted' | 'yard' | 'hauled' | 'stored' | 'gate'
export interface ContainerData {
  kind: number
  line: number
  /** Which of the line's three liveries this box wears. */
  livery: number
  state: ContainerState
  /** The ship, crane, berth (yard), worker or warehouse holding it. */
  holder: Entity
  /** Deck slot aboard, yard slot ashore. */
  slot: number
  since: number
  /** Step at which a reefer spoils; 0 = no deadline (not perishable, or in a cold store). */
  spoilAt: number
}
export const Container = component<ContainerData>()('Container', {
  defaults: { kind: 0, line: 0, livery: 0, state: 'aboard', holder: 0, slot: 0, since: 0, spoilAt: 0 },
})

export type CraneState =
  | 'idle'
  | 'cycling'
  | 'blocked'
  | 'unmanned'
  | 'stowed'
  | 'moving'
  | 'service'
  | 'broken'
export interface CraneData {
  index: number
  berth: Entity
  state: CraneState
  tier: number
  /** 1 = factory fresh. Wears with every lift. */
  condition: number
  moves: number
  /** The workers alongside. A crane keeps its gang while its berth has a ship. */
  gang: number[]
  load: Entity | null
  fromSlot: number
  toSlot: number
  /** Cycle timing in steps: start, pick off the deck, land in the yard, ready again. */
  t0: number
  pickAt: number
  dropAt: number
  doneAt: number
  /** End of a move, service or repair. */
  until: number
  /** A standing order has already sent for the works crew; cleared when they act. */
  ordered: boolean
}
export const Crane = component<CraneData>()('Crane', {
  defaults: {
    index: 0, berth: 0, state: 'idle', tier: 1, condition: 1, moves: 0, gang: [],
    load: null, fromSlot: 0, toSlot: 0, t0: 0, pickAt: 0, dropAt: 0, doneAt: 0, until: 0, ordered: false,
  },
})

export type WorkerJob = 'idle' | 'gang' | 'haul' | 'return' | 'load'
export interface WorkerData {
  job: WorkerJob
  /** The crane (gang), container (haul, load) or nothing. */
  target: Entity | null
  /** Where a haul started, and the shed it is bound for. */
  berth: Entity | null
  dest: Entity | null
  since: number
  until: number
}
export const Worker = component<WorkerData>()('Worker', {
  defaults: { job: 'idle', target: null, berth: null, dest: null, since: 0, until: 0 },
})

export interface WarehouseData {
  index: number
  cold: boolean
  capacity: number
  /** Stored containers, oldest first: customs clears them in order. */
  stock: number[]
  /** Space promised to carriers already on their way. */
  inbound: number
}
export const Warehouse = component<WarehouseData>()('Warehouse', {
  defaults: { index: 0, cold: false, capacity: 0, stock: [], inbound: 0 },
})

/** A rush charter on the table. Accept it and an express ship is on its way. */
export interface OfferData {
  name: string
  line: number
  klass: number
  teu: number
  bonus: number
  penalty: number
  /** Steps allowed from anchoring to casting off. */
  window: number
  expires: number
}
export const Offer = component<OfferData>()('Offer', {
  defaults: { name: '', line: 0, klass: 0, teu: 0, bonus: 0, penalty: 0, window: 0, expires: 0 },
})

// ── Presentation state (never saved) ────────────────────────────────────────

/** On the focused berth's stage, so it gets a DOM node. Everything else simulates unseen. */
export const OnStage = component<Record<string, never>>()('OnStage', { defaults: {}, transient: true })

/** One of the ships listed in the roadstead panel, with its place in the queue. */
export const Listed = component<{ rank: number }>()('Listed', { defaults: { rank: 0 }, transient: true })

export interface TelemetryData {
  entities: number
  staged: number
  saveBytes: number
  saveStep: number
}
/** Counters for the status bar; derived every frame, so not part of a save. */
export const Telemetry = component<TelemetryData>()('Telemetry', {
  defaults: { entities: 0, staged: 0, saveBytes: 0, saveStep: 0 },
  transient: true,
})

export interface FocusData {
  /** Index of the berth on stage. */
  berth: number
  /** The entity the inspector panel shows, if any. */
  selected: Entity | null
}
/** The harbour master's eye. It is the user's camera, not world state: a load keeps it where it was. */
export const Focus = defineResource<FocusData, 'Focus'>('Focus', {
  default: () => ({ berth: 0, selected: null }),
  transient: true,
})

// ── Commands ────────────────────────────────────────────────────────────────
// Everything a player or an agent can do. Each declares a schema, so
// `world.action` / `bridge.act` reject a malformed payload before it runs.

const entity = (description: string) => ({ kind: 'number' as const, min: 0, step: 1, description })

export const SetSpeed = defineEvent<{ scale: number }>('SetSpeed', {
  description: 'Set the time scale: 0 pauses, then 1, 4, 16 or 64.',
  schema: { fields: { scale: { kind: 'number', min: 0, max: 64 } } },
})
export const FocusBerth = defineEvent<{ index: number }>('FocusBerth', {
  description: 'Put a berth on stage (0-based index). Only the focused berth is rendered.',
  schema: { fields: { index: { kind: 'number', min: 0, step: 1 } } },
})
export const AssignBerth = defineEvent<{ ship: Entity; berth: number }>('AssignBerth', {
  description: 'Promise a waiting ship to a berth (0-based index), or release the promise with berth -1.',
  schema: { fields: { ship: entity('A ship that is inbound or at anchor.'), berth: { kind: 'number', min: -1, step: 1 } } },
})
export const SetPolicy = defineEvent<{ policy: DispatchPolicy }>('SetPolicy', {
  description: 'Choose how the dispatcher picks the next ship for a free berth.',
  schema: { fields: { policy: { kind: 'enum', options: ['fifo', 'express', 'smallest', 'largest'] } } },
})
export const TurnAway = defineEvent<{ ship: Entity }>('TurnAway', {
  description: 'Send a ship at anchor to another port. Costs a little reputation; a ship left to give up costs more.',
  schema: { fields: { ship: entity('A ship at anchor.') } },
})
export const Expedite = defineEvent<{ ship: Entity }>('Expedite', {
  description: 'Pay overtime so the cranes work a berthed ship about a third faster.',
  schema: { fields: { ship: entity('A berthed ship.') } },
})
export const BuyCrane = defineEvent<{ berth: number }>('BuyCrane', {
  description: 'Buy a Mk I crane for a berth (0-based index) that has room on its rails.',
  schema: { fields: { berth: { kind: 'number', min: 0, step: 1 } } },
})
export const MoveCrane = defineEvent<{ crane: Entity; berth: number }>('MoveCrane', {
  description: 'Trundle an idle crane along the quay to another berth. It is out of action while it moves.',
  schema: { fields: { crane: entity('The crane to move.'), berth: { kind: 'number', min: 0, step: 1 } } },
})
export const UpgradeCrane = defineEvent<{ crane: Entity }>('UpgradeCrane', {
  description: 'Refit an idle crane to the next mark: faster lifts.',
  schema: { fields: { crane: entity('The crane to refit.') } },
})
const auto = { kind: 'boolean' as const, description: 'Set by standing orders; a refusal is then not reported.' }
export const ServiceCrane = defineEvent<{ crane: Entity; auto?: boolean }>('ServiceCrane', {
  description: 'Take an idle crane out for preventive maintenance; it comes back factory fresh.',
  schema: { fields: { crane: entity('The crane to service.'), auto } },
})
export const RepairCrane = defineEvent<{ crane: Entity; auto?: boolean }>('RepairCrane', {
  description: 'Pay the works crew to fix a broken crane now instead of when they get to it.',
  schema: { fields: { crane: entity('The broken crane.'), auto } },
})
export const BuildBerth = defineEvent<{ berth: number }>('BuildBerth', {
  description: 'Open a closed berth (0-based index) at level 1.',
  schema: { fields: { berth: { kind: 'number', min: 0, step: 1 } } },
})
export const UpgradeBerth = defineEvent<{ berth: number }>('UpgradeBerth', {
  description: 'Deepen a berth one level: bigger ships, a bigger yard and one more crane. The berth must be empty.',
  schema: { fields: { berth: { kind: 'number', min: 0, step: 1 } } },
})
export const BuildWarehouse = defineEvent<{ cold?: boolean }>('BuildWarehouse', {
  description: 'Build a warehouse; cold: true builds a cold store that stops reefers spoiling.',
  schema: { fields: { cold: { kind: 'boolean' } } },
})
export const RefitWarehouse = defineEvent<{ warehouse: Entity }>('RefitWarehouse', {
  description: 'Convert a warehouse into a cold store.',
  schema: { fields: { warehouse: entity('The warehouse to refit.') } },
})
export const Hire = defineEvent<{ count: number }>('Hire', {
  description: 'Hire workers (positive count) or lay off idle ones (negative count).',
  schema: { fields: { count: { kind: 'number', min: -500, max: 500, step: 1 } } },
})
export const UpgradeGate = defineEvent<{ what: 'lane' | 'night' | 'rail' }>('UpgradeGate', {
  description: 'Add a truck lane, open the gate at night, or lay the rail spur.',
  schema: { fields: { what: { kind: 'enum', options: ['lane', 'night', 'rail'] } } },
})
export const SetOrder = defineEvent<{ order: keyof OrdersData; enabled: boolean }>('SetOrder', {
  description: 'Switch a standing order on or off.',
  schema: {
    fields: {
      order: { kind: 'enum', options: ['autoService', 'autoRepair', 'reeferFirst', 'holdInStorm'] },
      enabled: { kind: 'boolean' },
    },
  },
})
export const AnswerOffer = defineEvent<{ offer: Entity; accept: boolean }>('AnswerOffer', {
  description: 'Accept or decline a rush charter.',
  schema: { fields: { offer: entity('The offer.'), accept: { kind: 'boolean' } } },
})
export const SummonShip = defineEvent<{ teu?: number; klass?: number; charter?: boolean }>('SummonShip', {
  description: 'Sandbox and test control: put a ship straight into the roadstead.',
  schema: {
    fields: {
      teu: { kind: 'number', min: 1, max: 400, step: 1 },
      klass: { kind: 'number', min: 0, max: 2, step: 1 },
      charter: { kind: 'boolean' },
    },
  },
})

export const COMMANDS = [
  SetSpeed, FocusBerth, AssignBerth, SetPolicy, TurnAway, Expedite, BuyCrane, MoveCrane, UpgradeCrane,
  ServiceCrane, RepairCrane, BuildBerth, UpgradeBerth, BuildWarehouse, RefitWarehouse, Hire, UpgradeGate,
  SetOrder, AnswerOffer, SummonShip,
] as const

// ── What the port tells you back ────────────────────────────────────────────

/** A command that could not be carried out, with the reason to show the player. */
export const Rejected = defineEvent<{ command: string; reason: string }>('Rejected', {
  schema: { fields: { command: { kind: 'string' }, reason: { kind: 'string' } } },
})
/** Something worth a toast. The same text goes into the durable {@link Log}. */
export const Notice = defineEvent<{ tone: Tone; text: string; entity?: Entity }>('Notice', {
  schema: {
    fields: {
      tone: { kind: 'enum', options: ['info', 'good', 'warn', 'bad'] },
      text: { kind: 'string' },
      entity: { kind: 'number' },
    },
  },
})
export const ShipDeparted = defineEvent<{
  ship: Entity
  name: string
  payout: number
  onTime: boolean
  lateSteps: number
}>('ShipDeparted', {
  schema: {
    fields: {
      ship: { kind: 'number' }, name: { kind: 'string' }, payout: { kind: 'number' },
      onTime: { kind: 'boolean' }, lateSteps: { kind: 'number' },
    },
  },
})
export const MilestoneReached = defineEvent<{ stage: number; title: string }>('MilestoneReached', {
  schema: { fields: { stage: { kind: 'number' }, title: { kind: 'string' } } },
})
export const GameOver = defineEvent<{ won: boolean; reason: string }>('GameOver', {
  schema: { fields: { won: { kind: 'boolean' }, reason: { kind: 'string' } } },
})

export const REPORTS = [Rejected, Notice, ShipDeparted, MilestoneReached, GameOver] as const

export const COMPONENTS = [
  Port, Clock, Ledger, Weather, Labor, Gate, Charter, Stats, Orders, Log,
  Berth, Ship, Container, Crane, Worker, Warehouse, Offer,
  OnStage, Listed, Telemetry,
] as const
