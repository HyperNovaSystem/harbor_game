import { describe, expect, it } from 'vitest'
import { hashSnapshot, type World } from '@domecs/core'
import {
  BuildWarehouse,
  HOUR,
  Hire,
  Ledger,
  MIN,
  Stats,
  createHarbor,
  spread,
  startForecast,
  type Forecast,
} from '../src/index.js'

const strict = (w: World): string => hashSnapshot(w.snapshot({ pendingEvents: true }), { includeChanges: true })

/** Run a forecast to completion in small slices, as the browser does. */
function finish(forecast: Forecast): number {
  let slices = 0
  while (!forecast.advance(2)) {
    slices += 1
    if (slices > 200_000) throw new Error('forecast did not finish')
  }
  return slices
}

function busyPort() {
  const h = createHarbor({ seed: 14 })
  h.act(Hire, { count: 10 })
  h.act(BuildWarehouse, {})
  h.run(5 * HOUR)
  return h
}

describe('the outlook', () => {
  it('runs a few futures ahead in slices, and leaves the live port exactly as it was', () => {
    const h = busyPort()
    const before = strict(h.world)
    const now = h.sim.now()

    const forecast = startForecast(h.world, { hours: 3, futures: 3 })
    expect(forecast.done).toBe(false)
    expect(forecast.progress).toBe(0)
    const slices = finish(forecast)
    expect(slices).toBeGreaterThan(3) // it really was spread over several slices
    expect(forecast.error).toBeNull()
    expect(forecast.progress).toBe(1)
    expect(forecast.futures).toHaveLength(3)

    for (const future of forecast.futures) {
      expect(future.points[0]!.step).toBe(now)
      expect(future.points.at(-1)!.step).toBe(now + 3 * HOUR)
      expect(future.points.length).toBe(1 + (3 * 60) / 15) // one every quarter of an hour
      for (let i = 1; i < future.points.length; i++) {
        expect(future.points[i]!.step).toBeGreaterThan(future.points[i - 1]!.step)
      }
      expect(future.delivered).toBeGreaterThan(0)
      expect(Number.isFinite(future.cash)).toBe(true)
    }
    expect(strict(h.world)).toBe(before)
    expect(h.sim.now()).toBe(now)
  })

  it('with the same dice it is not a forecast but the future itself', () => {
    const h = busyPort()
    const forecast = startForecast(h.world, { hours: 4, futures: 1, luck: 'same' })
    finish(forecast)
    const [told] = forecast.futures
    const cash = h.port(Ledger).cash
    const delivered = h.port(Stats).delivered

    h.run(4 * HOUR, MIN) // the live port, stepped a minute to the tick as a branch is
    expect(h.port(Ledger).cash - cash).toBe(told!.cash)
    expect(h.port(Stats).delivered - delivered).toBe(told!.delivered)
    expect(h.port(Ledger).cash).toBe(told!.points.at(-1)!.cash)
  })

  it('with fresh dice the futures differ from one another, but a forecast is repeatable', () => {
    const h = busyPort()
    const make = () => {
      const f = startForecast(h.world, { hours: 10, futures: 4 })
      finish(f)
      return f.futures.map((x) => Math.round(x.cash))
    }
    const first = make()
    expect(new Set(first).size).toBeGreaterThan(1)
    expect(make()).toEqual(first)

    const range = spread(startForecastDone(h.world), (f) => f.cash)
    expect(range.high).toBeGreaterThanOrEqual(range.low)
  })

  it('reports a spread across the futures', () => {
    const futures = [{ cash: 5 }, { cash: -2 }, { cash: 9 }] as never
    expect(spread(futures, (f: { cash: number }) => f.cash)).toEqual({ low: -2, high: 9 })
    expect(spread([], () => 1)).toEqual({ low: 0, high: 0 })
  })
})

function startForecastDone(world: World) {
  const f = startForecast(world, { hours: 2, futures: 2 })
  finish(f)
  return f.futures
}
