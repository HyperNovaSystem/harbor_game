/**
 * Stage geometry: where things are drawn, in the stage's own 1200×600 space.
 *
 * Pure functions of simulation state — no DOM — so the choreography can be
 * tested: a box must be exactly where the spreader is at the moment the sim
 * hands it over, or the lift would jump on screen.
 *
 * The view is a flat cut through the berth: sea and ship on the left, the
 * quay wall at {@link QUAY_X}, the crane straddling the quay edge with its
 * boom out over the ship, the yard stacks behind it and the road to the sheds
 * running off to the right. Depth is drawn obliquely: something further along
 * the quay sits up and to the right ({@link DEPTH_DX}, {@link DEPTH_DY}).
 */
import { YARD_TIERS, shipClass } from '../sim/data.js'
import type { CraneData, WorkerData } from '../sim/components.js'

export const STAGE_W = 1200
export const STAGE_H = 600
export const WATER_Y = 470
export const QUAY_X = 560
export const QUAY_TOP = 440

export const BOX_W = 16
export const BOX_H = 9
export const PITCH_X = 17
export const PITCH_Y = 10

/** One step back along the quay, on screen. */
export const DEPTH_DX = 14
export const DEPTH_DY = -16

// ── Ship ────────────────────────────────────────────────────────────────────

export const DECK_Y = 420
const BOW = 46
const HOUSE = 44
const HOUSE_GAP = 8
const STERN = 10
/** How far out to sea a ship starts her approach. */
export const APPROACH = 760

export const shipLength = (klass: number): number =>
  BOW + shipClass(klass).bays * PITCH_X + HOUSE_GAP + HOUSE + STERN
/** Stage x of the bow of a ship made fast alongside. */
export const shipLeft = (klass: number): number => QUAY_X - 12 - shipLength(klass)
/** Ship-local x where the deckhouse starts. */
export const houseLeft = (klass: number): number => BOW + shipClass(klass).bays * PITCH_X + HOUSE_GAP
export const HOUSE_W = HOUSE
export const BOW_LEN = BOW

/** Where a deck slot's box sits, relative to the ship's own origin (top-left of the box). */
export function deckSlot(klass: number, slot: number): { x: number; y: number } {
  const { bays } = shipClass(klass)
  const bay = slot % bays
  const tier = Math.floor(slot / bays)
  return { x: BOW + bay * PITCH_X, y: DECK_Y - (tier + 1) * PITCH_Y }
}

/** How far a ship is from her berth (0 = alongside), given her state and the clock. */
export function shipOffset(state: string, since: number, until: number, t: number): number {
  const span = Math.max(1, until - since)
  const f = Math.max(0, Math.min(1, (t - since) / span))
  if (state === 'docking') return -APPROACH * (1 - f) * (1 - f) // fast in, gentle alongside
  if (state === 'undocking') return -APPROACH * f * f // eases off the wall, then away
  if (state === 'berthed') return 0
  return -APPROACH
}

// ── Yard ────────────────────────────────────────────────────────────────────

export const YARD_X = 700
/** The yard is two blocks deep; odd columns stand in the back one. */
const BACK_DX = 8
const BACK_DY = -48

/** Stage position (top-left) of the box in a yard slot. */
export function yardSlot(slot: number): { x: number; y: number; back: boolean } {
  const column = Math.floor(slot / YARD_TIERS)
  const tier = slot % YARD_TIERS
  const back = column % 2 === 1
  const x = YARD_X + Math.floor(column / 2) * PITCH_X + (back ? BACK_DX : 0)
  const base = QUAY_TOP + (back ? BACK_DY : 0)
  return { x, y: base - (tier + 1) * PITCH_Y, back }
}

/** Width of the yard's painted ground for a yard of `slots`. */
export const yardWidth = (slots: number): number => Math.ceil(slots / YARD_TIERS / 2) * PITCH_X + BACK_DX

// ── Crane ───────────────────────────────────────────────────────────────────

export const BOOM_Y = 250
/** Spreader height when hoisted clear. */
export const HOIST_UP = BOOM_Y + 14
/** Where a crane sets boxes down on the apron, between its legs. */
export const DROP_X = 616
export const DROP_Y = QUAY_TOP - BOX_H
/** The fractions of a lift at which the sim picks the box up and puts it down. */
export const PICK_AT = 0.3
export const DROP_AT = 0.85

export interface CranePose {
  /** Stage x of the trolley (and of the left edge of the box it carries). */
  x: number
  /** Stage y of the spreader's underside (the top of a carried box). */
  y: number
  /** Whether the boom is lowered over the ship. */
  boomDown: boolean
}

const between = (f: number, a: number, b: number): number => Math.max(0, Math.min(1, (f - a) / (b - a)))
const smooth = (t: number): number => t * t * (3 - 2 * t)
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

/**
 * Where a crane's trolley and spreader are at time `t` (in steps, fractional).
 * `source` is the stage position of the deck slot it is lifting from.
 *
 * A lift: run out along the boom, lower onto the box, [pick], hoist, run back
 * over the apron, lower, [drop], hoist clear. The two handovers coincide with
 * the sim's `pickAt` and `dropAt`, so the box never jumps.
 */
export function cranePose(
  crane: Pick<CraneData, 'state' | 't0' | 'doneAt'>,
  t: number,
  source: { x: number; y: number },
): CranePose {
  if (crane.state !== 'cycling') {
    const working = crane.state === 'blocked' || crane.state === 'unmanned'
    return { x: DROP_X, y: HOIST_UP, boomDown: working }
  }
  const f = Math.max(0, Math.min(1, (t - crane.t0) / Math.max(1, crane.doneAt - crane.t0)))
  let x = DROP_X
  let y = HOIST_UP
  if (f < 0.14) {
    x = mix(DROP_X, source.x, smooth(between(f, 0, 0.14)))
  } else if (f < PICK_AT) {
    x = source.x
    y = mix(HOIST_UP, source.y, smooth(between(f, 0.14, PICK_AT)))
  } else if (f < 0.44) {
    x = source.x
    y = mix(source.y, HOIST_UP, smooth(between(f, PICK_AT, 0.44)))
  } else if (f < 0.72) {
    x = mix(source.x, DROP_X, smooth(between(f, 0.44, 0.72)))
  } else if (f < DROP_AT) {
    y = mix(HOIST_UP, DROP_Y, smooth(between(f, 0.72, DROP_AT)))
  } else {
    y = mix(DROP_Y, HOIST_UP, smooth(between(f, DROP_AT, 1)))
  }
  return { x, y, boomDown: true }
}

// ── Carriers ────────────────────────────────────────────────────────────────

export const ROAD_Y = 462
const ROAD_LANES = 3
const ROAD_END = STAGE_W + 40
/** The share of a trip a carrier spends in view; the rest is off to the sheds. */
const IN_VIEW = 0.4

export interface CarrierPose {
  x: number
  y: number
  visible: boolean
  /** Driving towards the sheds (true) or coming back empty. */
  outbound: boolean
}

/** Where a carrier is at time `t`. `pickX` is the stage x of the yard stack it loaded at. */
export function carrierPose(
  id: number,
  worker: Pick<WorkerData, 'job' | 'since' | 'until'>,
  t: number,
  pickX: number,
): CarrierPose {
  const y = ROAD_Y + (id % ROAD_LANES) * 10
  const f = Math.max(0, Math.min(1, (t - worker.since) / Math.max(1, worker.until - worker.since)))
  // No two drivers are quite alike: a convoy that set off together strings out along the road.
  const pace = IN_VIEW * (0.8 + (id % 7) * 0.07)
  if (worker.job === 'haul') {
    const g = between(f, 0, pace)
    return { x: mix(pickX, ROAD_END, g * g), y, visible: f < pace, outbound: true }
  }
  const park = YARD_X + (id % 10) * 20
  const g = between(f, 1 - pace, 1)
  return { x: mix(ROAD_END, park, 1 - (1 - g) * (1 - g)), y, visible: f > 1 - pace, outbound: false }
}

// ── Sky ─────────────────────────────────────────────────────────────────────

type Rgb = readonly [number, number, number]
const SKY: ReadonlyArray<readonly [hour: number, top: Rgb, bottom: Rgb]> = [
  // Night skies sit under the stage's darkening overlay, so they are drawn lighter than they end up.
  [0, [16, 26, 58], [34, 58, 104]],
  [4.5, [22, 32, 70], [58, 74, 124]],
  [6, [62, 92, 150], [246, 176, 128]],
  [7.5, [78, 150, 214], [252, 214, 170]],
  [10, [64, 148, 220], [190, 226, 246]],
  [16, [60, 140, 214], [198, 230, 246]],
  [18.5, [70, 104, 176], [246, 172, 120]],
  [19.75, [44, 50, 104], [190, 100, 110]],
  [21, [20, 30, 66], [46, 66, 112]],
  [24, [16, 26, 58], [34, 58, 104]],
]

const rgb = (c: Rgb): string => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]

export interface Sky {
  top: string
  bottom: string
  /** 0 by day, 1 in the dead of night. */
  night: number
  /** Sun and moon positions across the sky, 0..1 each way; y = 1 is the horizon. */
  sun: { x: number; y: number; up: boolean }
  moon: { x: number; y: number; up: boolean }
}

export function skyAt(hour: number): Sky {
  let i = 0
  while (i < SKY.length - 2 && hour >= SKY[i + 1]![0]) i++
  const a = SKY[i]!
  const b = SKY[i + 1]!
  const t = Math.max(0, Math.min(1, (hour - a[0]) / (b[0] - a[0])))
  const night = hour < 4.5 || hour >= 21 ? 1 : hour < 7 ? 1 - between(hour, 4.5, 7) : hour > 18.5 ? between(hour, 18.5, 21) : 0
  const arc = (rise: number, set: number): { x: number; y: number; up: boolean } => {
    const span = (set - rise + 24) % 24
    const p = ((hour - rise + 24) % 24) / span
    const up = p >= 0 && p <= 1
    return { x: p, y: up ? 1 - Math.sin(Math.PI * p) : 1, up }
  }
  return {
    top: rgb(mixRgb(a[1], b[1], t)),
    bottom: rgb(mixRgb(a[2], b[2], t)),
    night,
    sun: arc(5.5, 19.5),
    moon: arc(20, 5),
  }
}
