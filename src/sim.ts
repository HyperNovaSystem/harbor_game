import {
  Has,
  createWorld,
  defineEvent,
  describeError,
  entry,
  type World,
} from '@domecs/core'
import { createMemoryStorage, save, type Storage } from '@domecs/persist'
import {
  Berth,
  Container,
  Crane,
  Harbor,
  Position,
  Ship,
  Stats,
  Viewport,
  Visible,
  Warehouse,
  Worker,
} from './components.js'

export interface HarborRefs {
  world: World
  harborId: number
  berthIds: readonly number[]
  craneIds: readonly number[]
  warehouseIds: readonly number[]
  workerIds: readonly number[]
  shipIds: readonly number[]
  containerIds: readonly number[]
}

export interface HarborOptions {
  seed?: number
  berthCount?: number
  warehouseCount?: number
  craneCount?: number
  workerCount?: number
  shipCount?: number
  containerCount?: number
  shipArrivalRatePerMinute?: number
  containersPerShip?: number
  autosaveEverySec?: number
  visibleContainerLimit?: number
  yardToWarehouseSec?: number
  deliveryRatePerSec?: number
  headless?: boolean
  /**
   * Persistence backend for the `autosave` slot. Defaults to an in-memory
   * store (tests, headless runs); the browser shell injects a
   * localStorage-backed one.
   */
  storage?: Storage
}

export const SetSpeedEvent = defineEvent<{ scale: number }>('SetSpeed')
export const FocusBerthEvent = defineEvent<{ index: number }>('FocusBerth')
export const ManualShipArrivalEvent = defineEvent<{ containers?: number; priority?: number }>('ManualShipArrival')
export const AutosaveRequestedEvent = defineEvent<Record<string, never>>('AutosaveRequested')
export const AutosaveCompletedEvent = defineEvent<{ bytes: number; tick: number }>('AutosaveCompleted')
export const AutosaveFailedEvent = defineEvent<{ message: string; tick: number }>('AutosaveFailed')

const DEFAULT_SHIPS = 200
const DEFAULT_CONTAINERS = 5_000

export function createHarbor(options: HarborOptions = {}): HarborRefs {
  const berthCount = options.berthCount ?? 8
  const warehouseCount = options.warehouseCount ?? 40
  const craneCount = options.craneCount ?? 12
  const workerCount = options.workerCount ?? 500
  const shipCount = options.shipCount ?? DEFAULT_SHIPS
  const containerCount = options.containerCount ?? DEFAULT_CONTAINERS
  const containersPerShip = options.containersPerShip ?? Math.max(1, Math.ceil(containerCount / Math.max(1, shipCount)))
  const storage = options.storage ?? createMemoryStorage()

  const world = createWorld({
    seed: options.seed ?? 0x0ceb00da,
    fixedStep: 1 / 60,
    idle: false,
    headless: options.headless ?? false,
  })

  const harborId = world.spawn([
    entry(Harbor, Harbor.create({
      berthCount,
      warehouseCount,
      craneCount,
      workerCount,
      containersPerShip,
      shipArrivalRatePerMinute: options.shipArrivalRatePerMinute ?? 3,
      autosaveEverySec: options.autosaveEverySec ?? 30,
      visibleContainerLimit: options.visibleContainerLimit ?? 120,
      yardToWarehouseSec: options.yardToWarehouseSec ?? 9,
      deliveryRatePerSec: options.deliveryRatePerSec ?? 2,
    })),
    entry(Stats, Stats.create()),
    entry(Viewport, Viewport.create({ focusedBerth: 0 })),
  ])

  const berthIds: number[] = []
  for (let i = 0; i < berthCount; i++) {
    berthIds.push(world.spawn([
      entry(Berth, Berth.create({ index: i })),
      entry(Position, Position.create({ x: 80 + i * 140, y: 130 })),
    ]))
  }

  const warehouseIds: number[] = []
  for (let i = 0; i < warehouseCount; i++) {
    warehouseIds.push(world.spawn([
      entry(Warehouse, Warehouse.create({ index: i, capacity: 1000 + (i % 5) * 200 })),
      entry(Position, Position.create({ x: 90 + (i % 10) * 90, y: 410 + Math.floor(i / 10) * 58 })),
    ]))
  }

  const craneIds: number[] = []
  for (let i = 0; i < craneCount; i++) {
    const berthId = berthIds[i % Math.max(1, berthIds.length)] ?? 0
    const berth = world.getComponent(berthId, Berth)
    craneIds.push(world.spawn([
      entry(Crane, Crane.create({
        index: i,
        berthId,
        throughputPerSec: 0.65 + (i % 4) * 0.12,
      })),
      entry(Position, Position.create({ x: 72 + (berth?.index ?? 0) * 140 + (i % 2) * 38, y: 218 })),
    ]))
  }

  const workerIds: number[] = []
  for (let i = 0; i < workerCount; i++) {
    workerIds.push(world.spawn([entry(Worker, Worker.create({ index: i }))]))
  }

  const shipIds: number[] = []
  const containerIds: number[] = []
  const initialPerShip = distribute(containerCount, Math.max(1, shipCount))
  for (let i = 0; i < shipCount; i++) {
    spawnShip(initialPerShip[i] ?? 0, i % 8)
  }
  markStatsChanged()

  const berths = world.query(Has(Berth))
  const ships = world.query(Has(Ship))
  const containers = world.query(Has(Container))
  const cranes = world.query(Has(Crane))
  const visible = world.query(Has(Visible))

  refreshVisibility()

  world.system('arrival-poisson', { schedule: 'tick', priority: 10 }, () => {
    const h = world.getComponent(harborId, Harbor)
    if (!h || world.time.scaledDelta <= 0) return
    const waiting = countShips((s) => s.state === 'waiting' || s.state === 'approaching')
    if (waiting >= h.maxWaitingShips) return
    const p = (h.shipArrivalRatePerMinute / 60) * world.time.scaledDelta
    if (world.rand.uniform() < p) {
      spawnShip(jitteredContainers(h.containersPerShip), Math.floor(world.rand.uniform() * 8));
      bumpStats((stats) => { stats.totalArrivals += 1 })
    }
  })

  world.system('waiting-clock', { schedule: 'tick', priority: 20 }, () => {
    const dt = world.time.scaledDelta
    if (dt <= 0) return
    for (const e of ships.entities) {
      const ship = world.getComponent(e.id, Ship)
      if (!ship || ship.state !== 'waiting') continue
      ship.waitingTime += dt
      world.markChanged(e.id, Ship)
    }
  })

  world.system('dock-dispatcher', { schedule: 'tick', priority: 30 }, () => {
    for (const berthId of berthIds) {
      const berth = world.getComponent(berthId, Berth)
      if (!berth || berth.state !== 'open') continue
      const shipId = findNextWaitingShip()
      if (shipId === null) return
      const ship = world.getComponent(shipId, Ship)
      if (!ship) continue
      berth.state = 'docked'
      berth.shipId = shipId
      ship.state = 'docked'
      ship.berthId = berthId
      ship.eta = 0
      world.markChanged(berthId, Berth)
      world.markChanged(shipId, Ship)
      bumpStats((stats) => { stats.berthed += 1 })
    }
  })

  world.system('crane-unload', { schedule: 'tick', priority: 40 }, () => {
    const dt = world.time.scaledDelta
    if (dt <= 0) return
    let unloadedThisTick = 0
    for (const craneId of craneIds) {
      const crane = world.getComponent(craneId, Crane)
      if (!crane) continue
      const berth = world.getComponent(crane.berthId, Berth)
      const shipId = berth?.shipId ?? null
      const ship = shipId !== null ? world.getComponent(shipId, Ship) : undefined
      if (shipId === null || !berth || !ship || ship.state !== 'docked' || ship.loadRemaining <= 0) {
        if (crane.state !== 'idle') {
          crane.state = 'idle'
          world.markChanged(craneId, Crane)
        }
        continue
      }
      const dockedShipId = shipId
      crane.state = 'unloading'
      crane.work += crane.throughputPerSec * dt
      let units = Math.floor(crane.work)
      while (units > 0 && ship.loadRemaining > 0) {
        const cid = findAboardContainer(dockedShipId)
        if (cid === null) break
        const container = world.getComponent(cid, Container)
        if (!container) break
        container.state = 'yard'
        container.berthId = crane.berthId
        container.warehouseId = null
        container.dwellTime = 0
        ship.loadRemaining -= 1
        unloadedThisTick += 1
        crane.work -= 1
        units -= 1
        world.markChanged(cid, Container)
      }
      if (ship.loadRemaining <= 0) departShip(dockedShipId, ship, berth)
      world.markChanged(craneId, Crane)
      world.markChanged(dockedShipId, Ship)
    }
    if (unloadedThisTick > 0) {
      bumpStats((stats) => { stats.containersUnloaded += unloadedThisTick })
    }
  })

  world.system('yard-putaway', { schedule: 'tick', priority: 50 }, () => {
    const h = world.getComponent(harborId, Harbor)
    const dt = world.time.scaledDelta
    if (!h || dt <= 0) return
    let stored = 0
    for (const wid of workerIds) {
      const worker = world.getComponent(wid, Worker)
      if (!worker) continue
      if (worker.state === 'idle') {
        const cid = findYardContainer()
        if (cid === null) continue
        const container = world.getComponent(cid, Container)
        if (!container) continue
        worker.state = 'hauling'
        worker.containerId = cid
        worker.berthId = container.berthId
        worker.timer = h.yardToWarehouseSec * (0.7 + world.rand.uniform() * 0.6);
        world.markChanged(wid, Worker)
      }
      if (worker.state !== 'hauling') continue
      worker.timer -= dt
      if (worker.timer > 0) {
        world.markChanged(wid, Worker)
        continue
      }
      if (worker.containerId !== null) {
        const container = world.getComponent(worker.containerId, Container)
        const warehouseId = chooseWarehouse()
        const warehouse = world.getComponent(warehouseId, Warehouse)
        if (container && warehouse) {
          container.state = 'warehouse'
          container.berthId = null
          container.warehouseId = warehouseId
          warehouse.stored += 1
          stored += 1
          world.markChanged(worker.containerId, Container)
          world.markChanged(warehouseId, Warehouse)
        }
      }
      worker.state = 'idle'
      worker.berthId = null
      worker.containerId = null
      worker.timer = 0
      world.markChanged(wid, Worker)
    }
    if (stored > 0) bumpStats((stats) => { stats.containersStored += stored })
  })

  world.system('warehouse-delivery', { schedule: 'tick', priority: 60 }, () => {
    const h = world.getComponent(harborId, Harbor)
    const dt = world.time.scaledDelta
    if (!h || dt <= 0 || h.deliveryRatePerSec <= 0) return
    let deliveryBudget = h.deliveryRatePerSec * dt
    let delivered = 0
    for (const e of containers.entities) {
      if (deliveryBudget < 1) break
      const c = world.getComponent(e.id, Container)
      if (!c || c.state !== 'warehouse') continue
      c.dwellTime += dt
      if (c.dwellTime < 20) {
        world.markChanged(e.id, Container)
        continue
      }
      c.state = 'delivered'
      if (c.warehouseId !== null) {
        const wh = world.getComponent(c.warehouseId, Warehouse)
        if (wh && wh.stored > 0) {
          wh.stored -= 1
          world.markChanged(c.warehouseId, Warehouse)
        }
      }
      c.warehouseId = null
      deliveryBudget -= 1
      delivered += 1
      world.markChanged(e.id, Container)
    }
    if (delivered > 0) bumpStats((stats) => { stats.containersDelivered += delivered })
  })

  world.system('stats-refresh', { schedule: 'tick', priority: 90 }, () => {
    refreshStats()
  })

  world.system('visibility-refresh', { schedule: 'tick', priority: 95 }, () => {
    // Deliberately slower than simulation semantics; rendering remains a sampled view.
    if (world.time.tick % 5 === 0) refreshVisibility()
  })

  world.system('set-speed', { schedule: 'event', triggers: [SetSpeedEvent] }, (ctx) => {
    const last = ctx.events.of(SetSpeedEvent).at(-1)
    if (!last) return
    world.setScale(clamp(last.scale, 0, 64))
    bumpStats((stats) => { stats.eventsHandled += ctx.events.of(SetSpeedEvent).length })
  });

  world.system('focus-berth', { schedule: 'event', triggers: [FocusBerthEvent] }, (ctx) => {
    const last = ctx.events.of(FocusBerthEvent).at(-1)
    if (!last) return
    const vp = world.getComponent(harborId, Viewport)
    if (!vp) return
    vp.focusedBerth = clamp(Math.round(last.index), 0, Math.max(0, berthIds.length - 1))
    world.markChanged(harborId, Viewport)
    refreshVisibility()
    bumpStats((stats) => { stats.eventsHandled += ctx.events.of(FocusBerthEvent).length })
  });

  world.system('manual-arrivals', { schedule: 'event', triggers: [ManualShipArrivalEvent] }, (ctx) => {
    const events = ctx.events.of(ManualShipArrivalEvent)
    if (events.length === 0) return
    for (const event of events) {
      spawnShip(Math.max(1, Math.round(event.containers ?? containersPerShip)), event.priority ?? 0)
    }
    bumpStats((stats) => {
      stats.totalArrivals += events.length
      stats.eventsHandled += events.length
    })
  });

  world.system('autosave', { schedule: 'tick', priority: 100 }, () => {
    const h = world.getComponent(harborId, Harbor)
    const stats = world.getComponent(harborId, Stats)
    if (!h || !stats || h.autosaveEverySec <= 0) return
    if (stats.lastAutosaveTick > 0) {
      const ticksSince = world.time.tick - stats.lastAutosaveTick
      const approxSeconds = ticksSince / 60
      if (approxSeconds < h.autosaveEverySec) return
    }
    doAutosave()
  })

  world.system('autosave-request', { schedule: 'event', triggers: [AutosaveRequestedEvent] }, (ctx) => {
    if (ctx.events.of(AutosaveRequestedEvent).length === 0) return
    doAutosave()
    bumpStats((stats) => { stats.eventsHandled += ctx.events.of(AutosaveRequestedEvent).length })
  });

  world.system('autosave-completed-stats', { schedule: 'event', triggers: [AutosaveCompletedEvent] }, (ctx) => {
    const last = ctx.events.of(AutosaveCompletedEvent).at(-1)
    if (!last) return
    bumpStats((stats) => {
      stats.lastAutosaveBytes = last.bytes
      stats.lastAutosaveTick = last.tick
      stats.eventsHandled += ctx.events.of(AutosaveCompletedEvent).length
    })
  });

  world.system('autosave-failed-stats', { schedule: 'event', triggers: [AutosaveFailedEvent] }, (ctx) => {
    const last = ctx.events.of(AutosaveFailedEvent).at(-1)
    if (!last) return
    bumpStats((stats) => {
      // Record the attempt tick so the periodic scheduler waits a full
      // autosave interval before retrying, instead of re-attempting a
      // failing backend (e.g. exhausted localStorage quota) every tick.
      stats.lastAutosaveTick = last.tick
      stats.eventsHandled += ctx.events.of(AutosaveFailedEvent).length
    })
  });

  function spawnShip(load: number, priority: number): number {
    const shipId = world.spawn([
      entry(Ship, Ship.create({
        index: shipIds.length,
        state: 'waiting',
        loadRemaining: load,
        totalLoad: load,
        priority,
      })),
    ])
    shipIds.push(shipId)
    for (let i = 0; i < load; i++) {
      const cid = world.spawn([
        entry(Container, Container.create({
          index: containerIds.length,
          state: 'aboard',
          shipId,
          priority,
        })),
      ])
      containerIds.push(cid)
    }
    return shipId
  }

  function departShip(shipId: number, ship: ReturnType<typeof Ship.create>, berth: ReturnType<typeof Berth.create>): void {
    ship.state = 'departed'
    ship.berthId = null
    berth.state = 'open'
    berth.shipId = null
    bumpStats((stats) => { stats.departed += 1 })
  }

  function findNextWaitingShip(): number | null {
    let bestId: number | null = null
    let bestScore = Number.POSITIVE_INFINITY
    for (const e of ships.entities) {
      const ship = world.getComponent(e.id, Ship)
      if (!ship || ship.state !== 'waiting') continue
      // Higher priority first, then longest wait, then stable entity id.
      const score = -ship.priority * 1_000_000 - ship.waitingTime * 1000 + e.id
      if (score < bestScore) {
        bestScore = score
        bestId = e.id
      }
    }
    return bestId
  }

  function findAboardContainer(shipId: number): number | null {
    for (const cid of containerIds) {
      const c = world.getComponent(cid, Container)
      if (c && c.shipId === shipId && c.state === 'aboard') return cid
    }
    return null
  }

  function findYardContainer(): number | null {
    for (const cid of containerIds) {
      const c = world.getComponent(cid, Container)
      if (c && c.state === 'yard') return cid
    }
    return null
  }

  function chooseWarehouse(): number {
    let best = warehouseIds[0] ?? harborId
    let bestFree = -1
    for (const wid of warehouseIds) {
      const wh = world.getComponent(wid, Warehouse)
      if (!wh) continue
      const free = wh.capacity - wh.stored
      if (free > bestFree) {
        bestFree = free
        best = wid
      }
    }
    return best
  }

  function countShips(fn: (ship: ReturnType<typeof Ship.create>) => boolean): number {
    let count = 0
    for (const e of ships.entities) {
      const ship = world.getComponent(e.id, Ship)
      if (ship && fn(ship)) count++
    }
    return count
  }

  function doAutosave(): void {
    const tick = world.time.tick
    // Stat only: this approximates (does not equal) the stored envelope
    // size — save() wraps the snapshot in an envelope with injected meta
    // (savedAt + our tick), so the persisted payload is slightly larger.
    const bytes = JSON.stringify(world.snapshot()).length
    const result = save(world, storage, 'autosave', { meta: { tick } })
    if (!result.ok) {
      world.emit(AutosaveFailedEvent, { message: describeError(result.error), tick })
      return
    }
    world.emit(AutosaveCompletedEvent, { bytes, tick })
  }

  function refreshStats(): void {
    const stats = world.getComponent(harborId, Stats)
    if (!stats) return
    let waiting = 0
    let active = 0
    for (const e of ships.entities) {
      const ship = world.getComponent(e.id, Ship)
      if (ship && ship.state === 'waiting') waiting += 1
    }
    for (const e of cranes.entities) {
      const crane = world.getComponent(e.id, Crane)
      if (crane && crane.state === 'unloading') active += 1
    }
    stats.waitingShips = waiting
    stats.queueSize = waiting
    stats.activeCranes = active
    stats.craneUtilization = craneIds.length > 0 ? active / craneIds.length : 0
    stats.congestionIndex = berthIds.length > 0 ? waiting / berthIds.length : 0
    stats.totalEntities = 1 + berths.size + ships.size + containers.size + cranes.size + warehouseIds.length + workerIds.length
    stats.renderedEntities = visible.size
    world.markChanged(harborId, Stats)
  }

  function refreshVisibility(): void {
    const vp = world.getComponent(harborId, Viewport)
    const h = world.getComponent(harborId, Harbor)
    if (!vp || !h) return
    for (const e of visible.entities) {
      if (world.has(e.id, Visible)) world.removeComponent(e.id, Visible)
    }

    const berthId = berthIds[vp.focusedBerth] ?? berthIds[0]
    if (berthId === undefined) return
    const berth = world.getComponent(berthId, Berth)
    addVisible(berthId, 'berth', `Berth ${vp.focusedBerth + 1}`)

    if (berth?.shipId !== null && berth?.shipId !== undefined) {
      const ship = world.getComponent(berth.shipId, Ship)
      addVisible(berth.shipId, 'ship', `Ship ${ship?.index ?? '?'} · ${ship?.loadRemaining ?? 0} TEU`)
    }

    for (const craneId of craneIds) {
      const crane = world.getComponent(craneId, Crane)
      if (crane?.berthId === berthId) addVisible(craneId, 'crane', `Crane ${crane.index + 1}`)
    }

    let shownContainers = 0
    for (const cid of containerIds) {
      if (shownContainers >= h.visibleContainerLimit) break
      const c = world.getComponent(cid, Container)
      if (!c || c.state !== 'yard' || c.berthId !== berthId) continue
      addVisible(cid, 'container', `C${c.index}`)
      shownContainers += 1
    }

    // Warehouses are aggregated background infrastructure, so show a tiny sample only.
    for (let i = 0; i < Math.min(6, warehouseIds.length); i++) {
      const wid = warehouseIds[i]
      if (wid === undefined) continue
      const wh = world.getComponent(wid, Warehouse)
      addVisible(wid, 'warehouse', `WH ${wh ? wh.index + 1 : i + 1}`)
    }
    refreshStats()
  }

  function addVisible(entity: number, kind: ReturnType<typeof Visible.create>['kind'], label: string): void {
    if (world.has(entity, Visible)) {
      const v = world.getComponent(entity, Visible)
      if (v) {
        v.kind = kind
        v.label = label
        world.markChanged(entity, Visible)
      }
    } else {
      world.addComponent(entity, Visible, Visible.create({ kind, label }))
    }
  }

  function bumpStats(fn: (stats: ReturnType<typeof Stats.create>) => void): void {
    const stats = world.getComponent(harborId, Stats)
    if (!stats) return
    fn(stats)
    world.markChanged(harborId, Stats)
  }

  function markStatsChanged(): void {
    const stats = world.getComponent(harborId, Stats)
    if (stats) world.markChanged(harborId, Stats)
  }

  function jitteredContainers(mean: number): number {
    const jitter = 0.65 + world.rand.uniform() * 0.7;
    return Math.max(1, Math.round(mean * jitter))
  }

  return { world, harborId, berthIds, craneIds, warehouseIds, workerIds, shipIds, containerIds }
}

function distribute(total: number, buckets: number): number[] {
  const out = new Array<number>(buckets).fill(0)
  for (let i = 0; i < total; i++) out[i % buckets] = (out[i % buckets] ?? 0) + 1
  return out
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}
