/**
 * Static game data: everything a designer tunes without touching a system.
 * Nothing in here is world state — the world stores indices into these tables.
 */
import { HOUR, MIN } from './time.js'

// ── Ships ───────────────────────────────────────────────────────────────────

export interface ShipClass {
  readonly id: number
  readonly name: string
  /** Minimum berth level that can take this class. */
  readonly berthLevel: number
  readonly teu: readonly [min: number, max: number]
  /** Flat berth dues paid at departure, before bonus or demurrage. */
  readonly dues: number
  /** Contract time from dropping anchor to casting off, in steps. */
  readonly laytime: number
  readonly dockSteps: number
  readonly undockSteps: number
  /** Deck layout used by the stage: slot i sits at bay i % bays, tier ⌊i / bays⌋. */
  readonly bays: number
  readonly tiers: number
  /** Demurrage per port hour late. */
  readonly demurrage: number
}

export const SHIP_CLASSES: readonly ShipClass[] = [
  {
    id: 0, name: 'Feeder', berthLevel: 1, teu: [24, 44], dues: 450,
    laytime: 4 * HOUR, dockSteps: 16 * MIN, undockSteps: 12 * MIN, bays: 11, tiers: 4, demurrage: 250,
  },
  {
    id: 1, name: 'Panamax', berthLevel: 2, teu: [56, 92], dues: 1050,
    laytime: 6 * HOUR, dockSteps: 20 * MIN, undockSteps: 15 * MIN, bays: 16, tiers: 6, demurrage: 450,
  },
  {
    id: 2, name: 'Neo-Panamax', berthLevel: 3, teu: [112, 160], dues: 2000,
    laytime: 8 * HOUR, dockSteps: 26 * MIN, undockSteps: 18 * MIN, bays: 23, tiers: 7, demurrage: 750,
  },
]

export const shipClass = (id: number): ShipClass => SHIP_CLASSES[id] ?? SHIP_CLASSES[0]!

/** Dues per container on top of the flat class dues. */
export const DUES_PER_TEU = 6
/** Share of the dues added when a ship casts off inside its laytime. */
export const ON_TIME_BONUS = 0.25
/** A ship left at anchor this many laytimes gives up and sails for a rival port. */
export const PATIENCE = 2
/** Sailing time from the horizon to the anchorage. */
export const INBOUND_STEPS = 30 * MIN

export interface ShippingLine {
  readonly name: string
  readonly hull: string
  readonly trim: string
  /** Container liveries; a container keeps one for life. */
  readonly boxes: readonly [string, string, string]
}

export const LINES: readonly ShippingLine[] = [
  { name: 'Aurora Line', hull: '#1f3a5f', trim: '#f2b134', boxes: ['#e2574c', '#f2b134', '#3d7ea6'] },
  { name: 'Borealis', hull: '#14463c', trim: '#e9e4d4', boxes: ['#2f9e77', '#e9e4d4', '#1d6f8a'] },
  { name: 'Cobalt Star', hull: '#23316b', trim: '#6fc3ff', boxes: ['#3b63c4', '#6fc3ff', '#f0f0f0'] },
  { name: 'Meridian', hull: '#5a1f2e', trim: '#ffd9a0', boxes: ['#b3394a', '#ffd9a0', '#6b4c93'] },
  { name: 'Kestrel Marine', hull: '#3a3a3a', trim: '#ff7a3d', boxes: ['#ff7a3d', '#4a4a4a', '#d8c7a0'] },
  { name: 'Sable & Co', hull: '#101820', trim: '#c9a227', boxes: ['#c9a227', '#2b3a4a', '#8c9aa8'] },
  { name: 'Tidewater', hull: '#0e5a6b', trim: '#f4f1de', boxes: ['#18a3a8', '#f4f1de', '#e07a5f'] },
  { name: 'Zephyr Pacific', hull: '#4b2e83', trim: '#b7e3ff', boxes: ['#7c5cc4', '#b7e3ff', '#f28ca0'] },
]

const NAME_HEAD = [
  'Amber', 'Arctic', 'Astral', 'Atlas', 'Blue', 'Bright', 'Calm', 'Cedar', 'Coral', 'Crimson',
  'Dawn', 'Ebony', 'Ember', 'Fair', 'Golden', 'Grand', 'Harbor', 'Ivory', 'Jade', 'Lunar',
  'Midnight', 'Noble', 'North', 'Ocean', 'Pearl', 'Polar', 'Royal', 'Silver', 'Solar', 'Swift',
]
const NAME_TAIL = [
  'Albatross', 'Anchor', 'Breeze', 'Compass', 'Crest', 'Current', 'Dolphin', 'Drift', 'Falcon', 'Gale',
  'Heron', 'Horizon', 'Kestrel', 'Lantern', 'Mariner', 'Meridian', 'Osprey', 'Pilot', 'Reef', 'Sail',
  'Spray', 'Star', 'Swell', 'Tern', 'Tide', 'Trader', 'Venture', 'Voyager', 'Wake', 'Wind',
]

/** A ship name from two table indices, so the caller's RNG draws stay explicit. */
export function shipName(head: number, tail: number): string {
  return `${NAME_HEAD[head % NAME_HEAD.length]} ${NAME_TAIL[tail % NAME_TAIL.length]}`
}
export const NAME_HEADS = NAME_HEAD.length
export const NAME_TAILS = NAME_TAIL.length

// ── Cargo ───────────────────────────────────────────────────────────────────

export const DRY = 0
export const REEFER = 1
export const EXPRESS = 2

export interface CargoKind {
  readonly id: number
  readonly name: string
  /** Handling fee paid when the box leaves through the gate. */
  readonly fee: number
  /** Customs dwell in a warehouse before the gate may release it. */
  readonly customs: number
  /** Steps a box survives outside a cold store once landed; 0 = does not spoil. */
  readonly life: number
}

export const CARGO: readonly CargoKind[] = [
  { id: DRY, name: 'Dry', fee: 45, customs: 30 * MIN, life: 0 },
  { id: REEFER, name: 'Reefer', fee: 85, customs: 20 * MIN, life: 5 * HOUR },
  { id: EXPRESS, name: 'Express', fee: 130, customs: 10 * MIN, life: 0 },
]

export const cargo = (kind: number): CargoKind => CARGO[kind] ?? CARGO[0]!

// ── Berths ──────────────────────────────────────────────────────────────────

export const MAX_BERTHS = 8
export const MAX_BERTH_LEVEL = 3
/** Yard slots (and thus cranes it can feed) grow with the berth level. */
export const YARD_SLOTS = [0, 48, 72, 96] as const
export const YARD_TIERS = 4
export const CRANES_PER_BERTH = [0, 2, 3, 4] as const
export const BERTH_UPKEEP_PER_HOUR = 40

/** Opening the n-th berth (n = berths already open). */
export const berthBuildCost = (open: number): number => 80_000 + 25_000 * Math.max(0, open - 2)
/** Deepening a berth from `level` to `level + 1`. */
export const berthUpgradeCost = (level: number): number => (level === 1 ? 120_000 : 240_000)

// ── Cranes ──────────────────────────────────────────────────────────────────

export const MAX_CRANES = 24
export const MAX_CRANE_TIER = 3
/** Steps per container, by tier (index 0 unused): 2.5, 1.9 and 1.45 port minutes a lift. */
export const CRANE_CYCLE = [0, Math.round(2.5 * MIN), Math.round(1.9 * MIN), Math.round(1.45 * MIN)] as const
export const CRANE_TIER_NAME = ['', 'Mk I', 'Mk II', 'Mk III'] as const
/** Workers a crane needs alongside before it will lift. */
export const GANG = 4
export const CRANE_COST = 60_000
export const craneUpgradeCost = (tier: number): number => (tier === 1 ? 50_000 : 90_000)
/** By tier (index 0 unused): a faster crane costs more to keep. */
export const CRANE_UPKEEP_PER_HOUR = [0, 45, 70, 100] as const
/** Condition lost per lift; a crane goes from new to shaky in roughly 450 lifts. */
export const CRANE_WEAR = 0.0015
/** Below this condition every lift risks a breakdown. */
export const WEAR_DANGER = 0.5
export const SERVICE_COST = 3_000
export const SERVICE_STEPS = 45 * MIN
export const REPAIR_COST = 9_000
export const REPAIR_STEPS = 60 * MIN
/** A breakdown nobody pays to rush: the works crew gets to it eventually. */
export const SLOW_REPAIR_STEPS = 5 * HOUR
export const CRANE_MOVE_STEPS = 30 * MIN
/** Lifts are this much slower in rain. */
export const RAIN_SLOWDOWN = 1.15
/** Overtime on one ship: cycle time multiplier and its price per box left aboard. */
export const EXPEDITE_SPEEDUP = 0.65
export const EXPEDITE_COST_PER_TEU = 30

// ── Labor ───────────────────────────────────────────────────────────────────

export const MAX_WORKERS = 500
export const WAGE_PER_HOUR = 9
export const HIRE_COST = 400
export const SEVERANCE = 200
/** One-way haul from a berth's yard to the sheds, before distance and weather. */
export const HAUL_STEPS = 6 * MIN
export const HAUL_PER_ZONE = Math.round(0.4 * MIN)
/** An empty carrier comes back faster than a loaded one goes out. */
export const HAUL_RETURN = 0.7
export const LOAD_STEPS = 3 * MIN

// ── Warehouses and the gate ─────────────────────────────────────────────────

export const MAX_WAREHOUSES = 40
export const WAREHOUSE_CAPACITY = 120
export const warehouseCost = (built: number): number => 26_000 + 2_000 * built
export const COLD_REFIT_COST = 30_000
export const WAREHOUSE_UPKEEP_PER_HOUR = 18
export const COLD_UPKEEP_PER_HOUR = 36

export const MAX_LANES = 10
/** A lane turns one truck around in this many steps. */
export const TRUCK_STEPS = 3 * MIN
export const LANE_COST = 22_000
export const NIGHT_GATE_COST = 60_000
export const RAIL_COST = 220_000
export const TRAIN_EVERY = 2 * HOUR
export const TRAIN_CAPACITY = 80
/** Trucks only call between these hours unless the night gate is built. */
export const GATE_OPENS = 6
export const GATE_CLOSES = 22

// ── Money and standing ──────────────────────────────────────────────────────

export const START_CASH = 180_000
export const START_REPUTATION = 50
/** The bank lets the port run this far into the red before it calls the loan. */
export const OVERDRAFT_LIMIT = 150_000
/** Daily interest on a negative balance. */
export const OVERDRAFT_RATE = 0.02

/**
 * Reputation is a running score of recent service, 0..100: every ship that
 * leaves (or gives up) is marked out of 100, and the reputation moves a small
 * step towards that mark. A port that turns nine ships in ten around on time
 * settles in the nineties; one that keeps them waiting sinks, slowly.
 */
export const REP_SMOOTHING = 0.03
export const MARK_ON_TIME = 100
/** A late ship starts from this mark and loses more for every hour over. */
export const MARK_LATE = 60
export const MARK_LATE_PER_HOUR = 15
export const MARK_DIVERTED = 0
export const MARK_TURNED_AWAY = 35
/** Direct nudges, outside the running score. */
export const REP_SPOILED = -0.05
export const REP_MILESTONE = 4
/** Below this the shipping lines strike the port off. */
export const LICENCE_FLOOR = 12

// ── Traffic ─────────────────────────────────────────────────────────────────

/** Ships per port hour at reputation 50, by charter stage. */
export const ARRIVALS_PER_HOUR = [0.76, 1.1, 1.5, 2.1, 2.3] as const
/** Share of reefers in a ship's cargo once the cold chain is unlocked. */
export const REEFER_SHARE = 0.18
/** The roadstead holds this many ships; beyond it traffic goes elsewhere. */
export const anchorageLimit = (berthsOpen: number): number => 10 + 4 * berthsOpen

export type DispatchPolicy = 'fifo' | 'express' | 'smallest' | 'largest'
export const DISPATCH_POLICIES: ReadonlyArray<{ id: DispatchPolicy; name: string; blurb: string }> = [
  { id: 'fifo', name: 'First come', blurb: 'Berth ships in the order they dropped anchor.' },
  { id: 'express', name: 'Charters first', blurb: 'Rush charters jump the queue, then first come.' },
  { id: 'smallest', name: 'Quick turns', blurb: 'Smallest cargo first: more ships cleared per hour.' },
  { id: 'largest', name: 'Big ships', blurb: 'Largest cargo first: protects the costliest contracts.' },
]

// ── Weather ─────────────────────────────────────────────────────────────────

export type WeatherKind = 'clear' | 'rain' | 'fog' | 'storm'
export const WEATHER_LABEL: Record<WeatherKind, string> = {
  clear: 'Clear', rain: 'Rain', fog: 'Fog', storm: 'Storm',
}
/** A storm is forecast this long before it lands. */
export const STORM_WARNING = 90 * MIN
/** Ship manoeuvres take this much longer in fog. */
export const FOG_SLOWDOWN = 1.5

// ── Rush charters ───────────────────────────────────────────────────────────

export const OFFER_TTL = 90 * MIN
export const OFFER_EVERY: readonly [min: number, max: number] = [4 * HOUR, 9 * HOUR]

// ── The port charter (progression) ──────────────────────────────────────────

export interface MilestoneGoals {
  readonly delivered?: number
  readonly onTime?: number
  readonly reputation?: number
  readonly berths?: number
  readonly cash?: number
}

export interface Milestone {
  readonly title: string
  readonly blurb: string
  readonly goals: MilestoneGoals
  readonly reward: number
  /** What clearing it opens up, as shown to the player. */
  readonly unlocks: readonly string[]
}

/**
 * Stage n is "working towards MILESTONES[n]". Features gate on the stage:
 * stage ≥ 1: Panamax ships, berth level 2, Mk II cranes, rush charters;
 * stage ≥ 2: reefer cargo and cold stores, rail spur, night gate;
 * stage ≥ 3: Neo-Panamax ships, berth level 3, Mk III cranes.
 */
export const MILESTONES: readonly Milestone[] = [
  {
    title: 'Harbour licence',
    blurb: 'Prove the port works: land cargo and get it out of the gate.',
    goals: { delivered: 200 },
    reward: 40_000,
    unlocks: ['Panamax ships', 'Berth deepening (level 2)', 'Mk II cranes', 'Rush charters'],
  },
  {
    title: 'Regional terminal',
    blurb: 'Lines want a port that keeps its word. Turn ships around on time.',
    goals: { delivered: 1_500, onTime: 40, reputation: 58 },
    reward: 110_000,
    unlocks: ['Reefer cargo & cold stores', 'Rail spur', 'Night gate'],
  },
  {
    title: 'Gateway port',
    blurb: 'Grow the quay. Four working berths and a name the big lines trust.',
    goals: { delivered: 6_000, berths: 4, reputation: 72 },
    reward: 240_000,
    unlocks: ['Neo-Panamax ships', 'Berth deepening (level 3)', 'Mk III cranes'],
  },
  {
    title: 'Hub of the coast',
    blurb: 'The last step: seven berths, volume, a spotless record and money in the bank.',
    goals: { delivered: 30_000, berths: 7, reputation: 85, cash: 1_000_000 },
    reward: 0,
    unlocks: ['Hub status — the charter is complete'],
  },
]

export const STAGE_PANAMAX = 1
export const STAGE_REEFER = 2
export const STAGE_NEO = 3
/** Highest ship class the lines will send at a charter stage. */
export const maxClassForStage = (stage: number): number => (stage >= STAGE_NEO ? 2 : stage >= STAGE_PANAMAX ? 1 : 0)
export const maxBerthLevelForStage = (stage: number): number => maxClassForStage(stage) + 1
export const maxCraneTierForStage = (stage: number): number => maxClassForStage(stage) + 1

// ── Standing orders ─────────────────────────────────────────────────────────

export type OrderId = 'autoService' | 'autoRepair' | 'reeferFirst' | 'holdInStorm'
export const ORDERS: ReadonlyArray<{ id: OrderId; name: string; blurb: string }> = [
  { id: 'autoService', name: 'Preventive maintenance', blurb: 'Service an idle crane once it wears below 45%.' },
  { id: 'autoRepair', name: 'Rush repairs', blurb: 'Pay the works crew to fix any breakdown at once.' },
  { id: 'reeferFirst', name: 'Cold chain first', blurb: 'Carriers clear reefers and express boxes before dry cargo.' },
  { id: 'holdInStorm', name: 'Storm stand-down', blurb: 'Send crane gangs to hauling when a storm stows the cranes.' },
]
/** Preventive maintenance kicks in below this condition. */
export const AUTO_SERVICE_BELOW = 0.45
