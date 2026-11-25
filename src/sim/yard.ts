/**
 * A berth's yard is a row of container stacks, stored flat: slot i is column
 * ⌊i / YARD_TIERS⌋, tier i % YARD_TIERS, and 0 means empty. Boxes only ever
 * go on top of a stack and only ever come off the top, so nothing floats and
 * nothing is buried — the stage can draw the array exactly as it is.
 */
import { YARD_TIERS } from './data.js'

export const yardColumns = (yard: readonly number[]): number => Math.floor(yard.length / YARD_TIERS)

/** How many boxes stand in a column. */
export function columnHeight(yard: readonly number[], column: number): number {
  const base = column * YARD_TIERS
  let h = 0
  while (h < YARD_TIERS && yard[base + h] !== 0) h++
  return h
}

/**
 * Where the next box lands: on the lowest stack, leftmost on ties, so the
 * yard fills evenly and as many boxes as possible stay reachable. -1 when
 * every stack is full.
 */
export function placeSlot(yard: readonly number[]): number {
  const columns = yardColumns(yard)
  let best = -1
  let bestHeight = YARD_TIERS
  for (let c = 0; c < columns; c++) {
    const h = columnHeight(yard, c)
    if (h < bestHeight) {
      bestHeight = h
      best = c
      if (h === 0) break
    }
  }
  return best < 0 ? -1 : best * YARD_TIERS + bestHeight
}

/** The slot of each stack's top box, left to right; empty stacks are skipped. */
export function topSlots(yard: readonly number[]): number[] {
  const columns = yardColumns(yard)
  const out: number[] = []
  for (let c = 0; c < columns; c++) {
    const h = columnHeight(yard, c)
    if (h > 0) out.push(c * YARD_TIERS + h - 1)
  }
  return out
}

export function yardCount(yard: readonly number[]): number {
  let n = 0
  for (const id of yard) if (id !== 0) n++
  return n
}

/** A yard of `slots` empty slots. */
export const emptyYard = (slots: number): number[] => new Array<number>(slots).fill(0)

/** Grow a yard to `slots`, keeping every box where it stands. */
export function resizeYard(yard: readonly number[], slots: number): number[] {
  const out = emptyYard(slots)
  for (let i = 0; i < Math.min(yard.length, slots); i++) out[i] = yard[i] ?? 0
  return out
}
