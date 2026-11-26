/**
 * Saving and loading a port, with `@domecs/persist`.
 *
 * A slot holds the whole world, written by `save()` with the columnar codec:
 * the many single-component entities (containers, workers) go down as
 * tables, about a third of the plain JSON — a 20,000-entity port is 3 MB of
 * that, and two slots of it would not fit in localStorage. The save's header
 * line carries the app's format (`appVersion`) and a summary for a menu
 * ("Day 3 · 14:20 · $182,400") in its `meta`, so {@link Saver.peek} reads
 * the summary without decoding the save, and a load refuses a save from
 * another format, saying why, before decoding it.
 */
import { ok, type DomecsError, type Result, type World } from '@domecs/core'
import { columnarCodec, loadIfPresent, peek, save, type SaveHeader, type Storage } from '@domecs/persist'
import { Charter, Ledger, Port, SAVE_FORMAT } from './components.js'
import type { Sim } from './sim.js'
import { clockLabel, dayOf } from './time.js'

export const SAVE_GAME = 'harbor-authority'

/** What a save menu shows for a slot. */
export interface SaveSummary {
  game: string
  format: number
  port: string
  day: number
  clock: string
  step: number
  cash: number
  reputation: number
  stage: number
  /** Characters written to storage for the save. */
  bytes: number
  /** Wall-clock time of the save, as given by the caller (ms since the epoch). */
  savedAt: number
}

export interface Saver {
  /** Snapshot the world now and write it to `slot`. `savedAt` is the caller's wall clock. */
  save(slot: string, savedAt: number): Result<SaveSummary, DomecsError>
  /**
   * Restore `slot` into the world: `ok(true)`, or `ok(false)` for an empty
   * slot. A save from another format of the game is refused with an error
   * saying so, before anything is decoded; the world is left as it was on
   * every error.
   */
  load(slot: string): Result<boolean, DomecsError>
  /** The summary of `slot`, or null when it is empty, unreadable or from another format. */
  peek(slot: string): SaveSummary | null
  remove(slot: string): Result<void, DomecsError>
}

/**
 * Why this build will not load the save with `header`, or null when it will.
 * A save with no format at all is the 0.1 build's: it wrote plain snapshots
 * under the same storage key.
 */
export function saveRefusal(header: SaveHeader): string | null {
  const game = header.meta?.game
  if (game !== undefined && game !== SAVE_GAME) return 'it is not a Harbor Authority save'
  if (header.appVersion === undefined) return 'it was saved by an early version of Harbor Authority, which this one cannot read'
  if (header.appVersion !== SAVE_FORMAT) {
    return `it was saved by another version of Harbor Authority (format ${String(header.appVersion)}; this one reads ${SAVE_FORMAT})`
  }
  if (game !== SAVE_GAME) return 'it is not a Harbor Authority save'
  return null
}

/** The menu summary a header carries, or null when it is not one of ours. */
function summaryOf(header: SaveHeader): SaveSummary | null {
  if (saveRefusal(header) !== null) return null
  const m = header.meta!
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  return {
    game: SAVE_GAME,
    format: SAVE_FORMAT,
    port: typeof m.port === 'string' ? m.port : '',
    day: num(m.day),
    clock: typeof m.clock === 'string' ? m.clock : '',
    step: num(m.step),
    cash: num(m.cash),
    reputation: num(m.reputation),
    stage: num(m.stage),
    bytes: header.length,
    savedAt: header.savedAt,
  }
}

export function createSaver(world: World, sim: Sim, storage: Storage): Saver {
  return {
    save(slot, savedAt) {
      const now = sim.now()
      const meta = {
        game: SAVE_GAME,
        port: sim.port(Port).name,
        day: dayOf(now),
        clock: clockLabel(now),
        step: now,
        cash: Math.round(sim.port(Ledger).cash),
        reputation: Math.round(sim.port(Port).reputation),
        stage: sim.port(Charter).stage,
      }
      const saved = save(world, storage, slot, { codec: columnarCodec, appVersion: SAVE_FORMAT, savedAt, meta })
      if (!saved.ok) return saved
      return ok({ ...meta, format: SAVE_FORMAT, bytes: saved.value.length, savedAt })
    },

    load(slot) {
      return loadIfPresent(world, storage, slot, { accept: (header) => saveRefusal(header) ?? true })
    },

    peek(slot) {
      const read = peek(storage, slot)
      return read.ok && read.value !== null ? summaryOf(read.value) : null
    },

    remove(slot) {
      return storage.remove(slot)
    },
  }
}
