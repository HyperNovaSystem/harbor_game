import { describe, expect, it } from 'vitest'
import { canonicalJson, err, hashSnapshot, normalizeCause, ok, type World, type WorldSnapshot } from '@domecs/core'
import { columnarCodec, createMemoryStorage, encodeSave, prepareSave, save, type Storage } from '@domecs/persist'
import {
  FocusBerth,
  HOUR,
  Ledger,
  MIN,
  SAVE_FORMAT,
  SAVE_GAME,
  Stats,
  createHarbor,
  createHarborWorld,
  createSaver,
  harborOf,
  installHarbor,
  installStage,
  type Harbor,
} from '../src/index.js'
import { violations } from './helpers.js'

const strict = (w: World): string => hashSnapshot(w.snapshot(), { includeChanges: true })
const NOW = 1_700_000_000_000
const text = (storage: Storage, slot: string): string => (storage.read(slot) as { ok: true; value: string }).value

function emptyHarbor(): Harbor {
  const world = createHarborWorld({ seed: 77 })
  const sim = installHarbor(world)
  return harborOf(world, sim, installStage(world, sim))
}

describe('the columnar save format', () => {
  it('round-trips a port exactly', () => {
    const h = createHarbor({ seed: 3 })
    h.run(5 * HOUR, 5 * MIN)
    const snap = h.world.snapshot({ pendingEvents: true })
    const back = columnarCodec.decode(columnarCodec.encode(snap)) as WorldSnapshot
    expect(canonicalJson(back)).toBe(canonicalJson(snap))
    expect(hashSnapshot(back, { includeChanges: true })).toBe(hashSnapshot(snap, { includeChanges: true }))
  })

  it('is a fraction of the plain JSON at hub scale', () => {
    const h = createHarbor({ scenario: 'hub', seed: 3 })
    h.run(HOUR)
    const snap = h.world.snapshot()
    const plain = JSON.stringify(snap).length
    const columnar = columnarCodec.encode(snap).length
    expect(plain).toBeGreaterThan(2_500_000)
    expect(columnar).toBeLessThan(plain * 0.4)
  })
})

describe('saving a port', () => {
  it('writes the world with a summary in its header, and loads back into a fresh world', () => {
    const storage = createMemoryStorage()
    const h = createHarbor({ seed: 5 })
    h.run(7 * HOUR, 5 * MIN)
    const saved = createSaver(h.world, h.sim, storage).save('autosave', NOW)
    if (!saved.ok) throw new Error('save failed')
    expect(saved.value).toMatchObject({
      game: SAVE_GAME, format: SAVE_FORMAT, port: 'Port Meridian', day: 1, clock: '13:00', savedAt: NOW,
      cash: Math.round(h.port(Ledger).cash),
    })
    expect(saved.value.bytes).toBe(text(storage, 'autosave').length)
    expect(text(storage, 'autosave').startsWith('domecs-save 1\n')).toBe(true)

    const twin = emptyHarbor()
    const saver = createSaver(twin.world, twin.sim, storage)
    expect(saver.peek('autosave')).toEqual(saved.value) // the menu reads this without loading
    expect(saver.load('autosave')).toEqual(ok(true))
    expect(strict(twin.world)).toBe(strict(h.world))
    expect(violations(twin)).toEqual([])
    h.run(3 * HOUR)
    twin.run(3 * HOUR)
    expect(strict(twin.world)).toBe(strict(h.world))
    expect(twin.port(Stats).delivered).toBeGreaterThan(0)
  })

  it('never saves where the harbour master was looking', () => {
    const storage = createMemoryStorage()
    const h = createHarbor({ seed: 5 })
    h.act(FocusBerth, { index: 1 })
    h.run(HOUR)
    createSaver(h.world, h.sim, storage).save('s', NOW)
    expect(text(storage, 's')).not.toMatch(/OnStage|Listed|Telemetry|Focus/)
    expect(text(storage, 's')).toContain('"Container"')
  })

  it('treats an empty slot as a normal first run', () => {
    const h = createHarbor({ seed: 5 })
    const before = strict(h.world)
    const saver = createSaver(h.world, h.sim, createMemoryStorage())
    expect(saver.peek('autosave')).toBeNull()
    expect(saver.load('autosave')).toEqual(ok(false))
    expect(strict(h.world)).toBe(before)
  })

  it('refuses a save from another format, or another game, saying why', () => {
    const storage = createMemoryStorage()
    const h = createHarbor({ seed: 5 })
    save(h.world, storage, 'old', { codec: columnarCodec, appVersion: SAVE_FORMAT - 1, meta: { game: SAVE_GAME } })
    save(h.world, storage, 'alien', { appVersion: SAVE_FORMAT, meta: { game: 'lighthouse' } })
    save(h.world, storage, 'bare', {})
    // What the 0.1 build left under the same storage key: JSON.stringify of a
    // 2.x snapshot, with no format and no game.
    storage.write('v01', JSON.stringify({ ...h.world.snapshot(), version: 3, meta: { savedAt: NOW } }))
    h.run(HOUR)
    const before = strict(h.world)
    const saver = createSaver(h.world, h.sim, storage)
    for (const [slot, why] of [
      ['old', `another version of Harbor Authority (format ${SAVE_FORMAT - 1}; this one reads ${SAVE_FORMAT})`],
      ['alien', 'not a Harbor Authority save'],
      ['bare', 'an early version of Harbor Authority, which this one cannot read'],
      ['v01', 'an early version of Harbor Authority, which this one cannot read'],
    ] as const) {
      const r = saver.load(slot)
      expect(r.ok, slot).toBe(false)
      if (!r.ok && r.error.kind === 'persist_io') expect(r.error.cause.message).toContain(why)
      expect(saver.peek(slot)).toBeNull()
    }
    expect(strict(h.world)).toBe(before)
  })

  it('reports a damaged slot as an error and leaves the world alone', () => {
    const storage = createMemoryStorage({ junk: '{not json', other: '{"hello":1}', hollow: '' })
    const h = createHarbor({ seed: 5 })
    h.run(HOUR)
    const saver = createSaver(h.world, h.sim, storage)
    saver.save('good', NOW)
    const good = text(storage, 'good')
    storage.write('cut', good.slice(0, Math.floor(good.length / 2)))
    // a save whose entity records are broken is refused before anything is wiped
    // (as json: the columnar codec will not even write one)
    const snap = prepareSave(h.world, { appVersion: SAVE_FORMAT, meta: { game: SAVE_GAME } })
    const broken = { ...snap, entities: [{ id: 'zero' }, ...snap.entities.slice(1)] } as unknown as WorldSnapshot
    expect(encodeSave(broken, { codec: columnarCodec }).ok).toBe(false)
    const encoded = encodeSave(broken)
    if (!encoded.ok) throw new Error('encode failed')
    storage.write('bad', encoded.value.text)
    const before = strict(h.world)
    for (const slot of ['junk', 'other', 'hollow', 'cut', 'bad']) {
      const r = saver.load(slot)
      expect(r.ok, slot).toBe(false)
      if (!r.ok) expect(r.error.kind).toBe('persist_io')
    }
    expect(strict(h.world)).toBe(before)
    expect(violations(h)).toEqual([])
  })

  it('surfaces a full or failing store as an error value, never a throw', () => {
    const quota = new Error('QuotaExceededError: localStorage quota exceeded')
    const failing: Storage = {
      read: () => ok(null),
      write: () => err({ kind: 'persist_io', op: 'save', cause: normalizeCause(quota), retryable: true }),
      remove: () => ok(undefined),
      list: () => ok([]),
    }
    const h = createHarbor({ seed: 5 })
    const r = createSaver(h.world, h.sim, failing).save('autosave', NOW)
    expect(r.ok).toBe(false)
    if (!r.ok && r.error.kind === 'persist_io') expect(r.error.cause.message).toContain('QuotaExceededError')
    expect(() => h.run(MIN)).not.toThrow()
  })

  it('removes a slot', () => {
    const storage = createMemoryStorage()
    const h = createHarbor({ seed: 5 })
    const saver = createSaver(h.world, h.sim, storage)
    saver.save('manual', NOW)
    expect(saver.peek('manual')).not.toBeNull()
    expect(saver.remove('manual')).toEqual(ok(undefined))
    expect(saver.peek('manual')).toBeNull()
    expect(saver.load('manual')).toEqual(ok(false))
  })
})
