/**
 * Saving and loading a port.
 *
 * A slot holds the whole world: `world.snapshot()` packed and written through
 * a `@domecs/persist` `Storage`. A small summary goes in a second slot beside
 * it (`<slot>.meta`) so a menu can say "Day 3 · 14:20 · $182,400" without
 * parsing megabytes.
 *
 * Why not `save()` / `load()` from `@domecs/persist`: they fix the wire format
 * to `JSON.stringify(snapshot)`, and a 20,000-entity port is 3 MB of it — two
 * slots would not fit in localStorage. {@link packSnapshot} writes the many
 * single-component entities (containers, workers) as rows under one header,
 * which is a quarter of the size and no slower. The storage adapters and the
 * snapshot-version migrations still come from `@domecs/persist`.
 */
import {
  SNAPSHOT_VERSION,
  err,
  normalizeCause,
  ok,
  type DomecsError,
  type Result,
  type World,
  type WorldSnapshot,
} from '@domecs/core'
import { migrate, withBuiltinMigrations, type Storage } from '@domecs/persist'
import { Charter, Ledger, Port, SAVE_FORMAT } from './components.js'
import type { Sim } from './sim.js'
import { clockLabel, dayOf } from './time.js'

export const SAVE_GAME = 'harbor-authority'

type Primitive = string | number | boolean | null
const isPrimitive = (v: unknown): v is Primitive =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))

/** Entities that hold exactly one component of flat fields, as a table. */
interface PackedTable {
  /** Component name. */
  c: string
  /** Field names, in row order. */
  k: string[]
  ids: number[]
  /** Row-major values: ids.length × k.length. */
  v: Primitive[]
}

export interface PackedSave {
  game: typeof SAVE_GAME
  format: number
  /** The snapshot envelope without the entities that went into `tables`. */
  snapshot: WorldSnapshot
  tables: PackedTable[]
}

/** Pack a snapshot for storage. Lossless: {@link unpackSnapshot} gives back equal data. */
export function packSnapshot(snap: WorldSnapshot): PackedSave {
  const tables = new Map<string, PackedTable>()
  const rest: WorldSnapshot['entities'][number][] = []
  for (const entity of snap.entities) {
    const names = Object.keys(entity.components)
    const value = names.length === 1 ? entity.components[names[0]!] : undefined
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      rest.push(entity)
      continue
    }
    const fields = Object.keys(value)
    const record = value as Record<string, unknown>
    if (fields.length === 0 || !fields.every((f) => isPrimitive(record[f]))) {
      rest.push(entity)
      continue
    }
    // Entities of one component usually share a field order; a different order is its own table.
    const key = `${names[0]}\n${fields.join('\n')}`
    let table = tables.get(key)
    if (!table) {
      table = { c: names[0]!, k: fields, ids: [], v: [] }
      tables.set(key, table)
    }
    table.ids.push(entity.id)
    for (const f of fields) table.v.push(record[f] as Primitive)
  }
  return { game: SAVE_GAME, format: SAVE_FORMAT, snapshot: { ...snap, entities: rest }, tables: [...tables.values()] }
}

export function unpackSnapshot(packed: PackedSave): WorldSnapshot {
  const entities = [...packed.snapshot.entities]
  for (const table of packed.tables) {
    const width = table.k.length
    for (let row = 0; row < table.ids.length; row++) {
      const value: Record<string, Primitive> = {}
      for (let col = 0; col < width; col++) value[table.k[col]!] = table.v[row * width + col] ?? null
      entities.push({ id: table.ids[row]!, components: { [table.c]: value } })
    }
  }
  // restore() takes records in any order; ascending id keeps the snapshot canonical.
  entities.sort((a, b) => a.id - b.id)
  return { ...packed.snapshot, entities }
}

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
  entities: number
  /** Characters written to storage for the save itself. */
  bytes: number
  /** Wall-clock time of the save, as given by the caller (ms since the epoch). */
  savedAt: number
}

export interface Saver {
  /** Snapshot the world now and write it to `slot`. `savedAt` is the caller's wall clock. */
  save(slot: string, savedAt: number): Result<SaveSummary, DomecsError>
  /**
   * Restore `slot` into the world. `ok(false)` when there is nothing there to
   * load — an empty slot, or a save from another format — and the world is
   * left as it was; so is it on any error.
   */
  load(slot: string): Result<boolean, DomecsError>
  /** The summary of `slot`, or null when it is empty, unreadable or from another format. */
  peek(slot: string): SaveSummary | null
  remove(slot: string): Result<void, DomecsError>
}

const metaSlot = (slot: string): string => `${slot}.meta`
const ioError = (op: 'save' | 'load', cause: unknown): DomecsError => ({
  kind: 'persist_io',
  op,
  cause: normalizeCause(cause),
  retryable: false,
})

function isPackedSave(v: unknown): v is PackedSave {
  if (v === null || typeof v !== 'object') return false
  const o = v as Partial<PackedSave>
  return (
    typeof o.game === 'string' &&
    typeof o.format === 'number' &&
    Array.isArray(o.tables) &&
    typeof o.snapshot === 'object' &&
    o.snapshot !== null &&
    Array.isArray(o.snapshot.entities)
  )
}

export function createSaver(world: World, sim: Sim, storage: Storage): Saver {
  return {
    save(slot, savedAt) {
      let text: string
      let entities: number
      try {
        const snap = world.snapshot()
        entities = snap.entities.length
        text = JSON.stringify(packSnapshot(snap))
      } catch (cause) {
        return err(ioError('save', cause))
      }
      const written = storage.write(slot, text)
      if (!written.ok) return written
      const now = sim.now()
      const summary: SaveSummary = {
        game: SAVE_GAME,
        format: SAVE_FORMAT,
        port: sim.port(Port).name,
        day: dayOf(now),
        clock: clockLabel(now),
        step: now,
        cash: Math.round(sim.port(Ledger).cash),
        reputation: Math.round(sim.port(Port).reputation),
        stage: sim.port(Charter).stage,
        entities,
        bytes: text.length,
        savedAt,
      }
      // The summary is a convenience: a save whose summary could not be written is still a save.
      storage.write(metaSlot(slot), JSON.stringify(summary))
      return ok(summary)
    },

    load(slot) {
      const read = storage.read(slot)
      if (!read.ok) return read
      if (read.value === null) return ok(false)
      let parsed: unknown
      try {
        parsed = JSON.parse(read.value)
      } catch (cause) {
        return err(ioError('load', cause))
      }
      if (!isPackedSave(parsed)) return err(ioError('load', new Error(`slot "${slot}" is not a Harbor Authority save`)))
      if (parsed.game !== SAVE_GAME || parsed.format !== SAVE_FORMAT) return ok(false)
      const migrated = migrate(unpackSnapshot(parsed), SNAPSHOT_VERSION, withBuiltinMigrations())
      if (!migrated.ok) return migrated
      try {
        // restore() validates the envelope before it touches the world.
        world.restore(migrated.value)
      } catch (cause) {
        return err(ioError('load', cause))
      }
      return ok(true)
    },

    peek(slot) {
      const read = storage.read(metaSlot(slot))
      if (!read.ok || read.value === null) return null
      try {
        const summary = JSON.parse(read.value) as Partial<SaveSummary>
        if (summary.game !== SAVE_GAME || summary.format !== SAVE_FORMAT || typeof summary.step !== 'number') return null
        return summary as SaveSummary
      } catch {
        return null
      }
    },

    remove(slot) {
      storage.remove(metaSlot(slot))
      return storage.remove(slot)
    },
  }
}
