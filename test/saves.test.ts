import { describe, expect, it } from 'vitest'
import { canonicalJson, err, hashSnapshot, normalizeCause, ok, type World } from '@domecs/core'
import { createMemoryStorage, type Storage } from '@domecs/persist'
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
  packSnapshot,
  unpackSnapshot,
  type Harbor,
} from '../src/index.js'
import { violations } from './helpers.js'

const strict = (w: World): string => hashSnapshot(w.snapshot(), { includeChanges: true })
const NOW = 1_700_000_000_000

function emptyHarbor(): Harbor {
  const world = createHarborWorld({ seed: 77 })
  const sim = installHarbor(world)
  return harborOf(world, sim, installStage(world, sim))
}

describe('packed snapshots', () => {
  it('round-trip exactly', () => {
    const h = createHarbor({ seed: 3 })
    h.run(5 * HOUR, 5 * MIN)
    const snap = h.world.snapshot({ pendingEvents: true })
    const back = unpackSnapshot(JSON.parse(JSON.stringify(packSnapshot(snap))))
    expect(canonicalJson(back)).toBe(canonicalJson(snap))
    expect(hashSnapshot(back, { includeChanges: true })).toBe(hashSnapshot(snap, { includeChanges: true }))
  })

  it('are a fraction of the plain JSON at hub scale', () => {
    const h = createHarbor({ scenario: 'hub', seed: 3 })
    h.run(HOUR)
    const snap = h.world.snapshot()
    const plain = JSON.stringify(snap).length
    const packed = JSON.stringify(packSnapshot(snap)).length
    expect(plain).toBeGreaterThan(2_500_000)
    expect(packed).toBeLessThan(plain * 0.4)
    expect(canonicalJson(unpackSnapshot(packSnapshot(snap)))).toBe(canonicalJson(snap))
  })
})

describe('saving a port', () => {
  it('writes the world and a summary, and loads back into a fresh world', () => {
    const storage = createMemoryStorage()
    const h = createHarbor({ seed: 5 })
    h.run(7 * HOUR, 5 * MIN)
    const saved = createSaver(h.world, h.sim, storage).save('autosave', NOW)
    if (!saved.ok) throw new Error('save failed')
    expect(saved.value).toMatchObject({
      game: SAVE_GAME, format: SAVE_FORMAT, port: 'Port Meridian', day: 1, clock: '13:00', savedAt: NOW,
      cash: Math.round(h.port(Ledger).cash),
    })
    expect(saved.value.bytes).toBeGreaterThan(1_000)
    expect(saved.value.entities).toBeGreaterThan(50)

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
    const text = (storage.read('s') as { ok: true; value: string }).value
    expect(text).not.toMatch(/OnStage|Listed|Telemetry|Focus/)
    expect(text).toContain('"Container"')
  })

  it('treats an empty slot as a normal first run', () => {
    const h = createHarbor({ seed: 5 })
    const before = strict(h.world)
    const saver = createSaver(h.world, h.sim, createMemoryStorage())
    expect(saver.peek('autosave')).toBeNull()
    expect(saver.load('autosave')).toEqual(ok(false))
    expect(strict(h.world)).toBe(before)
  })

  it('skips a save from another format rather than loading it', () => {
    const storage = createMemoryStorage()
    const h = createHarbor({ seed: 5 })
    const saver = createSaver(h.world, h.sim, storage)
    saver.save('old', NOW)
    const text = (storage.read('old') as { ok: true; value: string }).value
    storage.write('old', text.replace(`"format":${SAVE_FORMAT}`, '"format":1'))
    storage.write('old.meta', JSON.stringify({ ...saver.peek('old')!, format: 1 }))
    const before = strict(h.world)
    expect(saver.load('old')).toEqual(ok(false))
    expect(saver.peek('old')).toBeNull()
    expect(strict(h.world)).toBe(before)
  })

  it('reports a damaged slot as an error and leaves the world alone', () => {
    const storage = createMemoryStorage({ junk: '{not json', other: '{"hello":1}', hollow: '' })
    const h = createHarbor({ seed: 5 })
    h.run(HOUR)
    const before = strict(h.world)
    const saver = createSaver(h.world, h.sim, storage)
    for (const slot of ['junk', 'other', 'hollow']) {
      const r = saver.load(slot)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error.kind).toBe('persist_io')
    }
    // a save whose entity records are broken is refused before anything is wiped
    saver.save('good', NOW)
    const broken = JSON.parse((storage.read('good') as { ok: true; value: string }).value)
    broken.snapshot.entities[0] = { id: 'zero' }
    storage.write('bad', JSON.stringify(broken))
    expect(saver.load('bad').ok).toBe(false)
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

  it('removes a slot and its summary', () => {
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
