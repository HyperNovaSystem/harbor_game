/**
 * Port time.
 *
 * The simulation runs on the engine's `fixed` schedule at {@link STEP_HZ}
 * logical steps per scaled second, and one scaled second is one port minute.
 * Every duration and deadline in the sim is an integer number of steps, so
 * there is no float accumulation anywhere in the authoritative state:
 * a run is a pure function of (seed, commands).
 */

/**
 * Fixed steps per scaled second. The exemplar suggests 15; this is 16 so that
 * the step, 1/16 s, is exact in binary. The engine counts fixed steps from an
 * accumulated float, and with a step like 1/15 or 1/60 that sum drifts until a
 * frame comes up one step short (see FINDINGS_harbor.md, H-16). With 1/16
 * every frame of n steps runs exactly n, however the steps are batched.
 */
export const STEP_HZ = 16
/** Steps in one port minute (one scaled second at 1×). */
export const MIN = STEP_HZ
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR
/** A new port opens at 06:00 on day 1. */
export const START_STEP = 6 * HOUR

export const minutes = (m: number): number => Math.round(m * MIN)
export const hours = (h: number): number => Math.round(h * HOUR)

/** Whole minutes since midnight, 0..1439. */
export function minuteOfDay(step: number): number {
  return Math.floor(step / MIN) % 1440
}

/** Fractional hour of the day, 0 ≤ h < 24. */
export function hourOfDay(step: number): number {
  return (step % DAY) / HOUR
}

/** 1-based port day. */
export function dayOf(step: number): number {
  return Math.floor(step / DAY) + 1
}

export function isNight(step: number): boolean {
  const h = hourOfDay(step)
  return h < 6 || h >= 20
}

const pad = (n: number): string => (n < 10 ? `0${n}` : String(n))

/** "14:20" */
export function clockLabel(step: number): string {
  const m = minuteOfDay(step)
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`
}

/** "2h 05m", "45m", "0m" — for a span of steps. Negative spans read as 0. */
export function spanLabel(steps: number): string {
  const total = Math.max(0, Math.round(steps / MIN))
  const h = Math.floor(total / 60)
  const m = total % 60
  return h > 0 ? `${h}h ${pad(m)}m` : `${m}m`
}
