import { defineComponent } from '@domecs/core'

export type BerthState = 'open' | 'reserved' | 'docked'
export type ShipState = 'approaching' | 'waiting' | 'docked' | 'departed'
export type ContainerState = 'aboard' | 'yard' | 'warehouse' | 'delivered'
export type WorkerState = 'idle' | 'hauling'
export type CraneState = 'idle' | 'unloading' | 'maintenance'
export type VisibleKind = 'berth' | 'ship' | 'crane' | 'container' | 'warehouse'

function nonNegativeFinite(name: string, value: number): true | string {
  return Number.isFinite(value) && value >= 0 ? true : `${name} must be a non-negative finite number`
}

function nonNegativeInteger(name: string, value: number): true | string {
  return Number.isInteger(value) && value >= 0 ? true : `${name} must be a non-negative integer`
}

function nullableEntity(name: string, value: number | null): true | string {
  if (value === null) return true
  return nonNegativeInteger(name, value)
}

export const Harbor = defineComponent<{
  berthCount: number
  warehouseCount: number
  craneCount: number
  workerCount: number
  shipArrivalRatePerMinute: number
  containersPerShip: number
  maxWaitingShips: number
  autosaveEverySec: number
  visibleContainerLimit: number
  yardToWarehouseSec: number
  deliveryRatePerSec: number
}>('Harbor', {
  defaults: {
    berthCount: 8,
    warehouseCount: 40,
    craneCount: 12,
    workerCount: 500,
    shipArrivalRatePerMinute: 3,
    containersPerShip: 25,
    maxWaitingShips: 220,
    autosaveEverySec: 30,
    visibleContainerLimit: 120,
    yardToWarehouseSec: 9,
    deliveryRatePerSec: 2,
  },
  validate: (value) => {
    for (const [name, n] of Object.entries(value)) {
      const verdict = name.endsWith('Count') || name.endsWith('Limit') || name === 'maxWaitingShips'
        ? nonNegativeInteger(name, n)
        : nonNegativeFinite(name, n)
      if (verdict !== true) return verdict
    }
    return true
  },
})

export const Stats = defineComponent<{
  totalArrivals: number
  berthed: number
  departed: number
  containersUnloaded: number
  containersStored: number
  containersDelivered: number
  waitingShips: number
  queueSize: number
  activeCranes: number
  craneUtilization: number
  congestionIndex: number
  totalEntities: number
  renderedEntities: number
  eventsHandled: number
  lastAutosaveBytes: number
  lastAutosaveTick: number
}>('Stats', {
  defaults: {
    totalArrivals: 0,
    berthed: 0,
    departed: 0,
    containersUnloaded: 0,
    containersStored: 0,
    containersDelivered: 0,
    waitingShips: 0,
    queueSize: 0,
    activeCranes: 0,
    craneUtilization: 0,
    congestionIndex: 0,
    totalEntities: 0,
    renderedEntities: 0,
    eventsHandled: 0,
    lastAutosaveBytes: 0,
    lastAutosaveTick: 0,
  },
})

export const Viewport = defineComponent<{
  focusedBerth: number
}>('Viewport', {
  defaults: { focusedBerth: 0 },
  transient: true,
  validate: (value) => nonNegativeInteger('focusedBerth', value.focusedBerth),
})

export const Position = defineComponent<{
  x: number
  y: number
}>('Position', {
  defaults: { x: 0, y: 0 },
  validate: (value) => {
    if (!Number.isFinite(value.x)) return 'x must be finite'
    if (!Number.isFinite(value.y)) return 'y must be finite'
    return true
  },
})

export const Visible = defineComponent<{
  kind: VisibleKind
  label: string
}>('Visible', {
  defaults: { kind: 'container', label: '' },
  transient: true,
})

export const Berth = defineComponent<{
  index: number
  state: BerthState
  shipId: number | null
  quayMeters: number
}>('Berth', {
  defaults: { index: 0, state: 'open', shipId: null, quayMeters: 320 },
  validate: (value) => {
    const index = nonNegativeInteger('berth index', value.index)
    if (index !== true) return index
    const ship = nullableEntity('shipId', value.shipId)
    if (ship !== true) return ship
    return nonNegativeFinite('quayMeters', value.quayMeters)
  },
})

export const Ship = defineComponent<{
  index: number
  state: ShipState
  berthId: number | null
  eta: number
  waitingTime: number
  loadRemaining: number
  totalLoad: number
  priority: number
}>('Ship', {
  defaults: {
    index: 0,
    state: 'waiting',
    berthId: null,
    eta: 0,
    waitingTime: 0,
    loadRemaining: 0,
    totalLoad: 0,
    priority: 0,
  },
  validate: (value) => {
    const index = nonNegativeInteger('ship index', value.index)
    if (index !== true) return index
    const berth = nullableEntity('berthId', value.berthId)
    if (berth !== true) return berth
    for (const key of ['eta', 'waitingTime', 'loadRemaining', 'totalLoad', 'priority'] as const) {
      const verdict = nonNegativeFinite(key, value[key])
      if (verdict !== true) return verdict
    }
    return true
  },
})

export const Container = defineComponent<{
  index: number
  state: ContainerState
  shipId: number | null
  berthId: number | null
  warehouseId: number | null
  dwellTime: number
  priority: number
}>('Container', {
  defaults: {
    index: 0,
    state: 'warehouse',
    shipId: null,
    berthId: null,
    warehouseId: null,
    dwellTime: 0,
    priority: 0,
  },
  validate: (value) => {
    const index = nonNegativeInteger('container index', value.index)
    if (index !== true) return index
    for (const key of ['shipId', 'berthId', 'warehouseId'] as const) {
      const verdict = nullableEntity(key, value[key])
      if (verdict !== true) return verdict
    }
    const dwell = nonNegativeFinite('dwellTime', value.dwellTime)
    if (dwell !== true) return dwell
    return nonNegativeFinite('priority', value.priority)
  },
})

export const Crane = defineComponent<{
  index: number
  berthId: number
  state: CraneState
  throughputPerSec: number
  work: number
  maintenanceTimer: number
}>('Crane', {
  defaults: {
    index: 0,
    berthId: 0,
    state: 'idle',
    throughputPerSec: 0.85,
    work: 0,
    maintenanceTimer: 0,
  },
  validate: (value) => {
    const index = nonNegativeInteger('crane index', value.index)
    if (index !== true) return index
    const berth = nonNegativeInteger('berthId', value.berthId)
    if (berth !== true) return berth
    for (const key of ['throughputPerSec', 'work', 'maintenanceTimer'] as const) {
      const verdict = nonNegativeFinite(key, value[key])
      if (verdict !== true) return verdict
    }
    return true
  },
})

export const Warehouse = defineComponent<{
  index: number
  capacity: number
  stored: number
}>('Warehouse', {
  defaults: { index: 0, capacity: 1200, stored: 0 },
  validate: (value) => {
    const index = nonNegativeInteger('warehouse index', value.index)
    if (index !== true) return index
    const capacity = nonNegativeInteger('capacity', value.capacity)
    if (capacity !== true) return capacity
    return nonNegativeInteger('stored', value.stored)
  },
})

export const Worker = defineComponent<{
  index: number
  state: WorkerState
  berthId: number | null
  containerId: number | null
  timer: number
}>('Worker', {
  defaults: { index: 0, state: 'idle', berthId: null, containerId: null, timer: 0 },
  validate: (value) => {
    const index = nonNegativeInteger('worker index', value.index)
    if (index !== true) return index
    for (const key of ['berthId', 'containerId'] as const) {
      const verdict = nullableEntity(key, value[key])
      if (verdict !== true) return verdict
    }
    return nonNegativeFinite('timer', value.timer)
  },
})
