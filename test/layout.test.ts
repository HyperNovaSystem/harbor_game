import { describe, expect, it } from 'vitest'
import { SHIP_CLASSES, YARD_SLOTS } from '../src/index.js'
import {
  BOOM_Y,
  BOX_H,
  BOX_W,
  DECK_Y,
  DROP_AT,
  DROP_X,
  DROP_Y,
  HOIST_UP,
  PICK_AT,
  QUAY_X,
  STAGE_W,
  carrierPose,
  cranePose,
  deckSlot,
  houseLeft,
  shipLeft,
  shipLength,
  shipOffset,
  skyAt,
  yardSlot,
} from '../src/ui/layout.js'

describe('stage choreography', () => {
  const lift = { state: 'cycling' as const, t0: 1000, doneAt: 1038 }
  const at = (f: number) => lift.t0 + f * (lift.doneAt - lift.t0)
  const source = { x: 300, y: 380 }

  it('the spreader is on the box when the sim picks it up, and on the apron when it lets go', () => {
    const pick = cranePose(lift, at(PICK_AT), source)
    expect(pick.x).toBeCloseTo(source.x, 6)
    expect(pick.y).toBeCloseTo(source.y, 6)
    const drop = cranePose(lift, at(DROP_AT), source)
    expect(drop.x).toBeCloseTo(DROP_X, 6)
    expect(drop.y).toBeCloseTo(DROP_Y, 6)
  })

  it('a lift starts and ends hoisted clear over the apron, so lifts chain without a jump', () => {
    for (const f of [0, 1]) {
      const pose = cranePose(lift, at(f), source)
      expect(pose.x).toBeCloseTo(DROP_X, 6)
      expect(pose.y).toBeCloseTo(HOIST_UP, 6)
    }
    const resting = cranePose({ state: 'idle', t0: 0, doneAt: 0 }, 5, source)
    expect(resting).toMatchObject({ x: DROP_X, y: HOIST_UP, boomDown: false })
  })

  it('moves smoothly: no step of a lift throws the box across the stage', () => {
    let prev = cranePose(lift, at(0), source)
    for (let i = 1; i <= 380; i++) {
      const pose = cranePose(lift, at(i / 380), source)
      // the trolley's fastest stretch is about 9 px per sample; a handover jump would be hundreds
      expect(Math.abs(pose.x - prev.x)).toBeLessThan(12)
      expect(Math.abs(pose.y - prev.y)).toBeLessThan(12)
      expect(pose.y).toBeGreaterThanOrEqual(HOIST_UP - 1e-6)
      expect(pose.y).toBeGreaterThan(BOOM_Y)
      prev = pose
    }
  })

  it('stacks every class of ship inside her own hull and clear of the boom', () => {
    for (const klass of SHIP_CLASSES) {
      const last = klass.teu[1] - 1
      expect(klass.bays * klass.tiers).toBeGreaterThanOrEqual(klass.teu[1])
      for (const slot of [0, klass.bays - 1, last]) {
        const p = deckSlot(klass.id, slot)
        expect(p.x).toBeGreaterThan(0)
        expect(p.x + BOX_W).toBeLessThanOrEqual(houseLeft(klass.id))
        expect(p.y + BOX_H).toBeLessThanOrEqual(DECK_Y)
        expect(p.y).toBeGreaterThan(HOIST_UP + BOX_H)
      }
      expect(shipLeft(klass.id)).toBeGreaterThan(0)
      expect(shipLeft(klass.id) + shipLength(klass.id)).toBeLessThan(QUAY_X)
    }
  })

  it('gives every yard slot its own place, on the quay', () => {
    const seen = new Set<string>()
    for (let slot = 0; slot < YARD_SLOTS[3]; slot++) {
      const p = yardSlot(slot)
      const key = `${p.x},${p.y}`
      expect(seen.has(key)).toBe(false)
      seen.add(key)
      expect(p.x).toBeGreaterThan(QUAY_X)
      expect(p.x + BOX_W).toBeLessThan(STAGE_W)
    }
    // a taller box sits straight above the one below it
    expect(yardSlot(1).x).toBe(yardSlot(0).x)
    expect(yardSlot(1).y).toBeLessThan(yardSlot(0).y)
  })

  it('brings a ship in from sea and sends her back out', () => {
    expect(shipOffset('docking', 0, 100, 0)).toBeLessThan(-600)
    expect(shipOffset('docking', 0, 100, 100)).toBeCloseTo(0, 9)
    expect(shipOffset('berthed', 0, 0, 50)).toBe(0)
    expect(shipOffset('undocking', 0, 100, 0)).toBeCloseTo(0, 9)
    expect(shipOffset('undocking', 0, 100, 100)).toBeLessThan(-600)
  })

  it('drives a loaded carrier off towards the sheds and an empty one back', () => {
    const out = { job: 'haul' as const, since: 0, until: 100 }
    const start = carrierPose(7, out, 0, 720)
    expect(start).toMatchObject({ x: 720, visible: true, outbound: true })
    expect(carrierPose(7, out, 30, 720).x).toBeGreaterThan(start.x)
    expect(carrierPose(7, out, 80, 720).visible).toBe(false)
    const back = { job: 'return' as const, since: 0, until: 100 }
    expect(carrierPose(7, back, 10, 0).visible).toBe(false)
    const home = carrierPose(7, back, 100, 0)
    expect(home.visible).toBe(true)
    expect(home.outbound).toBe(false)
    expect(home.x).toBeLessThan(STAGE_W)
  })

  it('turns the sky through a day', () => {
    expect(skyAt(12).night).toBe(0)
    expect(skyAt(1).night).toBe(1)
    expect(skyAt(12).sun.up).toBe(true)
    expect(skyAt(12).sun.y).toBeLessThan(0.2)
    expect(skyAt(1).sun.up).toBe(false)
    expect(skyAt(1).moon.up).toBe(true)
    expect(skyAt(0).top).toBe(skyAt(24).top)
    for (let h = 0; h <= 24; h += 0.25) expect(skyAt(h).top).toMatch(/^rgb\(\d+,\d+,\d+\)$/)
  })
})
