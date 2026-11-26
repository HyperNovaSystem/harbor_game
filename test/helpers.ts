import { entry } from '@domecs/core'
import {
  Berth,
  CRANES_PER_BERTH,
  Container,
  Crane,
  DRY,
  HOUR,
  GANG,
  Labor,
  Ledger,
  Port,
  Ship,
  Stats,
  Warehouse,
  Worker,
  YARD_SLOTS,
  YARD_TIERS,
  type ContainerState,
  type Harbor,
} from '../src/index.js'

/** Containers by state. */
export function census(h: Harbor): Record<ContainerState, number> {
  const out: Record<ContainerState, number> = { aboard: 0, claimed: 0, lifted: 0, yard: 0, hauled: 0, stored: 0, gate: 0 }
  for (const id of h.containerIds) out[h.world.getComponent(id, Container)!.state] += 1
  return out
}

export const ship = (h: Harbor, id: number) => h.world.getComponent(id, Ship)!
export const crane = (h: Harbor, id: number) => h.world.getComponent(id, Crane)!
export const berth = (h: Harbor, index: number) => h.sim.berthAt(index)!.berth
export const berthId = (h: Harbor, index: number) => h.sim.berthAt(index)!.id
export const shed = (h: Harbor, id: number) => h.world.getComponent(id, Warehouse)!
export const cash = (h: Harbor) => h.port(Ledger).cash

/**
 * Everything that must hold between any two steps. Returns the violations
 * found (empty = sound); tests assert on the list so a failure names its cause.
 */
export function violations(h: Harbor): string[] {
  const w = h.world
  const bad: string[] = []
  const alive = (id: number | null): id is number => id !== null && w.isAlive(id)

  const workers = h.workerIds.map((id) => ({ id, v: w.getComponent(id, Worker)! }))
  const cranes = h.craneIds.map((id) => ({ id, v: w.getComponent(id, Crane)! }))
  const sheds = h.warehouseIds.map((id) => ({ id, v: w.getComponent(id, Warehouse)! }))
  const berths = h.berthIds.map((id) => ({ id, v: w.getComponent(id, Berth)! }))
  const ships = h.shipIds.map((id) => ({ id, v: w.getComponent(id, Ship)! }))

  // containers
  const inFlight = new Map<number, number>()
  for (const id of h.containerIds) {
    const c = w.getComponent(id, Container)!
    const tag = `box ${id} (${c.state})`
    if (!alive(c.holder)) { bad.push(`${tag}: holder ${c.holder} is gone`); continue }
    switch (c.state) {
      case 'aboard': {
        const s = w.getComponent(c.holder, Ship)
        if (!s) bad.push(`${tag}: holder is not a ship`)
        else if (s.hold[c.slot] !== id) bad.push(`${tag}: not at hold[${c.slot}] of its ship`)
        break
      }
      case 'claimed': {
        const s = w.getComponent(c.holder, Ship)
        if (!s) bad.push(`${tag}: holder is not a ship`)
        else if (s.hold.includes(id)) bad.push(`${tag}: still in the hold`)
        inFlight.set(c.holder, (inFlight.get(c.holder) ?? 0) + 1)
        if (cranes.filter((k) => k.v.load === id).length !== 1) bad.push(`${tag}: not exactly one crane has it`)
        break
      }
      case 'lifted': {
        const k = w.getComponent(c.holder, Crane)
        if (!k || k.load !== id) bad.push(`${tag}: its crane does not carry it`)
        else {
          const b = w.getComponent(k.berth, Berth)
          if (!b || b.yard[k.toSlot] !== id) bad.push(`${tag}: no yard slot reserved`)
          if (b && alive(b.ship)) inFlight.set(b.ship, (inFlight.get(b.ship) ?? 0) + 1)
        }
        break
      }
      case 'yard': {
        const b = w.getComponent(c.holder, Berth)
        if (!b || b.yard[c.slot] !== id) bad.push(`${tag}: not in yard slot ${c.slot}`)
        break
      }
      case 'hauled': {
        const k = w.getComponent(c.holder, Worker)
        if (!k || k.job !== 'haul' || k.target !== id) bad.push(`${tag}: its carrier is not hauling it`)
        break
      }
      case 'stored': {
        const s = w.getComponent(c.holder, Warehouse)
        if (!s || !s.stock.includes(id)) bad.push(`${tag}: not in its shed's stock`)
        break
      }
      case 'gate': {
        const k = w.getComponent(c.holder, Worker)
        if (!k || k.job !== 'load' || k.target !== id) bad.push(`${tag}: its loader is not loading it`)
        break
      }
    }
  }

  for (const { id, v } of ships) {
    const tag = `ship ${id} ${v.name} (${v.state})`
    if (v.inFlight !== (inFlight.get(id) ?? 0)) bad.push(`${tag}: inFlight ${v.inFlight} but ${inFlight.get(id) ?? 0} boxes in the air`)
    if (v.hold.length + v.inFlight > v.total) bad.push(`${tag}: carries more than its manifest`)
    for (const box of v.hold) if (!w.isAlive(box)) bad.push(`${tag}: hold lists dead box ${box}`)
    if (v.state === 'docking' || v.state === 'berthed' || v.state === 'undocking') {
      const b = alive(v.berth) ? w.getComponent(v.berth, Berth) : undefined
      if (!b || b.ship !== id) bad.push(`${tag}: its berth does not know it`)
      else if (b.state !== (v.state === 'docking' ? 'reserved' : 'occupied')) bad.push(`${tag}: berth is ${b.state}`)
    } else if (v.berth !== null) bad.push(`${tag}: holds a berth while waiting`)
    if (v.pin !== null && !w.has(v.pin, Berth)) bad.push(`${tag}: pinned to a non-berth`)
  }

  for (const { id, v } of berths) {
    const tag = `berth ${v.index + 1} (${v.state})`
    if ((v.level === 0) !== (v.state === 'closed')) bad.push(`${tag}: level ${v.level}`)
    if (v.yard.length !== (YARD_SLOTS[v.level] ?? 0)) bad.push(`${tag}: yard has ${v.yard.length} slots`)
    if ((v.state === 'free' || v.state === 'closed') && v.ship !== null) bad.push(`${tag}: lists a ship`)
    if ((v.state === 'reserved' || v.state === 'occupied') && !alive(v.ship)) bad.push(`${tag}: its ship is gone`)
    const seen = new Set<number>()
    for (let slot = 0; slot < v.yard.length; slot++) {
      const box = v.yard[slot]!
      if (box === 0) continue
      if (seen.has(box)) bad.push(`${tag}: box ${box} in two slots`)
      seen.add(box)
      if (!w.isAlive(box)) { bad.push(`${tag}: slot ${slot} holds dead box ${box}`); continue }
      const c = w.getComponent(box, Container)!
      if (c.state !== 'yard' && c.state !== 'claimed' && c.state !== 'lifted') bad.push(`${tag}: slot ${slot} holds a ${c.state} box`)
      if (slot % YARD_TIERS > 0 && v.yard[slot - 1] === 0) bad.push(`${tag}: box floating at slot ${slot}`)
    }
    const here = cranes.filter((k) => k.v.berth === id).length
    if (here > (CRANES_PER_BERTH[v.level] ?? 0)) bad.push(`${tag}: ${here} cranes on its rails`)
  }

  for (const { id, v } of cranes) {
    const tag = `crane ${v.index + 1} (${v.state})`
    if (!w.has(v.berth, Berth)) bad.push(`${tag}: not on a berth`)
    if (v.gang.length !== 0 && v.gang.length !== GANG) bad.push(`${tag}: gang of ${v.gang.length}`)
    for (const worker of v.gang) {
      const k = w.isAlive(worker) ? w.getComponent(worker, Worker) : undefined
      if (!k || k.job !== 'gang' || k.target !== id) bad.push(`${tag}: gang member ${worker} is elsewhere`)
    }
    if (v.state === 'cycling' && v.gang.length !== GANG) bad.push(`${tag}: lifting without a gang`)
    if (v.condition < 0 || v.condition > 1) bad.push(`${tag}: condition ${v.condition}`)
  }

  const labor = h.port(Labor)
  const count = (job: string) => workers.filter((k) => k.v.job === job).length
  if (labor.hired !== workers.length) bad.push(`labor: hired ${labor.hired} but ${workers.length} workers exist`)
  if (new Set(labor.idle).size !== labor.idle.length) bad.push('labor: a worker is in the idle pool twice')
  if (labor.idle.length !== count('idle')) bad.push(`labor: pool ${labor.idle.length} vs ${count('idle')} idle workers`)
  for (const id of labor.idle) if (!w.isAlive(id) || w.getComponent(id, Worker)!.job !== 'idle') bad.push(`labor: pool lists busy or dead worker ${id}`)
  if (labor.gangs !== count('gang')) bad.push(`labor: gangs ${labor.gangs} vs ${count('gang')}`)
  if (labor.hauling !== count('haul') + count('return')) bad.push(`labor: hauling ${labor.hauling} vs ${count('haul') + count('return')}`)
  if (labor.loading !== count('load')) bad.push(`labor: loading ${labor.loading} vs ${count('load')}`)
  for (const { id, v } of workers) {
    if (v.job === 'gang' && !cranes.some((k) => k.id === v.target && k.v.gang.includes(id))) bad.push(`worker ${id}: in no crane's gang`)
  }

  for (const { id, v } of sheds) {
    const tag = `shed ${v.index + 1}`
    const coming = workers.filter((k) => k.v.job === 'haul' && k.v.dest === id).length
    if (v.inbound !== coming) bad.push(`${tag}: inbound ${v.inbound} but ${coming} carriers on the way`)
    if (v.stock.length + v.inbound > v.capacity) bad.push(`${tag}: over capacity`)
    if (new Set(v.stock).size !== v.stock.length) bad.push(`${tag}: a box is stocked twice`)
    for (const box of v.stock) {
      const c = w.isAlive(box) ? w.getComponent(box, Container) : undefined
      if (!c || c.state !== 'stored' || c.holder !== id) bad.push(`${tag}: stock lists stray box ${box}`)
    }
  }

  const ledger = h.port(Ledger)
  if (!Number.isFinite(ledger.cash)) bad.push(`ledger: cash is ${ledger.cash}`)
  const rep = h.port(Port).reputation
  if (!(rep >= 0 && rep <= 100)) bad.push(`port: reputation ${rep}`)
  const stats = h.port(Stats)
  for (const [k, n] of Object.entries(stats)) if (typeof n === 'number' && (n < 0 || !Number.isFinite(n))) bad.push(`stats.${k} is ${n}`)
  return bad
}

/** Put `n` dry boxes in the warehouses, round robin, cleared through customs an hour ago. */
export function stockSheds(h: Harbor, n: number): void {
  const sheds = h.warehouseIds
  const since = h.sim.now() - HOUR
  for (let i = 0; i < n; i++) {
    const shedId = sheds[i % sheds.length]!
    const box = h.world.spawn([
      entry(Container, Container.create({ kind: DRY, line: 0, livery: 0, state: 'stored', holder: shedId, slot: 0, since })),
    ])
    h.world.getComponent(shedId, Warehouse)!.stock.push(box)
    h.world.markChanged(shedId, Warehouse)
  }
}
