import { describe, expect, it } from 'vitest'
import { YARD_TIERS } from '../src/sim/data.js'
import { columnHeight, emptyYard, placeSlot, resizeYard, topSlots, yardCount } from '../src/sim/yard.js'

describe('yard stacks', () => {
  it('fills the lowest stack first, leftmost on ties', () => {
    const yard = emptyYard(3 * YARD_TIERS)
    const order: number[] = []
    for (let id = 1; id <= 3 * YARD_TIERS; id++) {
      const slot = placeSlot(yard)
      order.push(slot)
      yard[slot] = id
    }
    // one full layer across the columns before the next tier starts
    expect(order.slice(0, 3)).toEqual([0, YARD_TIERS, 2 * YARD_TIERS])
    expect(order.slice(3, 6)).toEqual([1, YARD_TIERS + 1, 2 * YARD_TIERS + 1])
    expect(placeSlot(yard)).toBe(-1)
    expect(yardCount(yard)).toBe(3 * YARD_TIERS)
  })

  it('only ever exposes the top box of a stack', () => {
    const yard = emptyYard(2 * YARD_TIERS)
    yard[0] = 11
    yard[1] = 12
    yard[YARD_TIERS] = 21
    expect(columnHeight(yard, 0)).toBe(2)
    expect(columnHeight(yard, 1)).toBe(1)
    expect(topSlots(yard)).toEqual([1, YARD_TIERS])
    yard[1] = 0
    expect(topSlots(yard)).toEqual([0, YARD_TIERS])
  })

  it('keeps boxes in place when the yard grows', () => {
    const yard = emptyYard(2 * YARD_TIERS)
    yard[0] = 5
    yard[YARD_TIERS + 1] = 7
    const bigger = resizeYard(yard, 4 * YARD_TIERS)
    expect(bigger).toHaveLength(4 * YARD_TIERS)
    expect(bigger[0]).toBe(5)
    expect(bigger[YARD_TIERS + 1]).toBe(7)
    expect(yardCount(bigger)).toBe(2)
  })
})
