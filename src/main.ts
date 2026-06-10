import { Has, describeError, type EntityView } from '@domecs/core'
import { defineView, mountDOM } from '@domecs/dom'
import { createInputPlugin } from '@domecs/input'
import { createLocalStorageStorage, load } from '@domecs/persist'
import {
  AutosaveFailedEvent,
  AutosaveRequestedEvent,
  Berth,
  Container,
  Crane,
  FocusBerthEvent,
  Harbor,
  ManualShipArrivalEvent,
  Position,
  SetSpeedEvent,
  Ship,
  Stats,
  Viewport,
  Visible,
  Warehouse,
  Worker,
  createHarbor,
} from './index.js'

const map = must('map')
const berthList = must('berth-list')
const statsEl = must('stats')
const manifestEl = must('manifest')
const messageEl = must('message')
const chrome = must('chrome')
const speedButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-speed]'))
const arrivalButton = must('manual-arrival') as HTMLButtonElement
const autosaveButton = must('autosave') as HTMLButtonElement

// Prefix keeps every slot under the app's existing localStorage namespace
// (the 'autosave' slot lands at 'harbor-authority:autosave').
const storage = createLocalStorageStorage('harbor-authority:')
const refs = createHarbor({ storage })
const { world, harborId } = refs

world.use(createInputPlugin({ preventDefaultKeys: true }))

const harborView = defineView({
  slot: 'map',
  query: Has(Visible),
  changedOn: { mode: 'explicit', types: [Visible, Position, Berth, Ship, Container, Crane, Warehouse] },
  create(e) {
    const el = document.createElement('div')
    el.className = 'entity'
    paintEntity(el, e)
    return el
  },
  update(el, e) { paintEntity(el, e) },
});

const mounted = mountDOM(world, {
  slots: { map },
  views: [harborView],
});
if (!mounted.ok) throw new Error(`mountDOM failed: ${JSON.stringify(mounted.error)}`)

for (const button of speedButtons) {
  button.addEventListener('click', () => {
    const scale = Number(button.dataset.speed ?? 1)
    world.emit(SetSpeedEvent, { scale })
  })
}

arrivalButton.addEventListener('click', () => {
  const h = world.getComponent(harborId, Harbor)
  world.emit(ManualShipArrivalEvent, { containers: h?.containersPerShip ?? 25, priority: 8 })
})

autosaveButton.addEventListener('click', () => world.emit(AutosaveRequestedEvent, {}))

// The save envelope itself carries the autosave metadata (tick + savedAt),
// so the old raw `localStorage.setItem('harbor-authority:lastAutosave', …)`
// side-channel is gone — nothing ever read it back. Failures (quota,
// private mode) surface here as a user-visible message instead of an
// uncaught throw inside the event handler.
world.on(AutosaveFailedEvent, (event) => {
  showMessage(`Autosave failed (tick ${event.tick}): ${event.message}`)
})

world.system('browser-hotkeys', { schedule: 'tick' }, () => {
  const input = world.input
  if (input.keyDelta.pressed.has('Space')) {
    world.emit(SetSpeedEvent, { scale: world.time.scale === 0 ? 1 : 0 })
  }
  if (input.keyDelta.pressed.has('Digit1')) world.emit(SetSpeedEvent, { scale: 1 })
  if (input.keyDelta.pressed.has('Digit4')) world.emit(SetSpeedEvent, { scale: 4 })
  if (input.keyDelta.pressed.has('Digit6')) world.emit(SetSpeedEvent, { scale: 64 })
  if (input.keyDelta.pressed.has('KeyA')) world.emit(ManualShipArrivalEvent, { priority: 5 })
  if (input.keyDelta.pressed.has('KeyS')) world.emit(AutosaveRequestedEvent, {})
  if (input.keyDelta.pressed.has('ArrowLeft')) shiftFocus(-1)
  if (input.keyDelta.pressed.has('ArrowRight')) shiftFocus(1)
})

world.signals.tickEnd.subscribe(() => {
  paintBerthList()
  paintStats()
  paintManifest()
  paintChrome()
  paintSpeedButtons()
})

restoreAutosave()

world.step(0)
paintBerthList()
paintStats()
paintManifest()
paintChrome()
paintSpeedButtons()
world.startLoop({ dtClampMs: 50 })

function paintEntity(el: HTMLElement, e: EntityView): void {
  const visible = world.getComponent(e.id, Visible)
  const pos = world.getComponent(e.id, Position)
  if (!visible) return
  el.className = `entity ${visible.kind}`
  el.textContent = visible.label
  el.title = describeEntity(e.id)
  if (pos) {
    el.style.left = `${pos.x}px`
    el.style.top = `${pos.y}px`
  } else if (visible.kind === 'container') {
    const container = world.getComponent(e.id, Container)
    const offset = (container?.index ?? e.id) % 120
    el.style.left = `${80 + (offset % 20) * 22}px`
    el.style.top = `${270 + Math.floor(offset / 20) * 24}px`
  }
}

function paintBerthList(): void {
  const vp = world.getComponent(harborId, Viewport)
  berthList.innerHTML = refs.berthIds.map((id, idx) => {
    const berth = world.getComponent(id, Berth)
    const ship = berth?.shipId !== null && berth?.shipId !== undefined
      ? world.getComponent(berth.shipId, Ship)
      : undefined
    const active = vp?.focusedBerth === idx ? 'active' : ''
    const label = ship ? `S${ship.index} · ${ship.loadRemaining}/${ship.totalLoad}` : 'open'
    return `<button class="berth-row ${active}" data-berth="${idx}">
      <span>B${idx + 1}</span><strong>${berth?.state ?? 'n/a'}</strong><em>${label}</em>
    </button>`
  }).join('')
  for (const button of berthList.querySelectorAll<HTMLButtonElement>('[data-berth]')) {
    button.addEventListener('click', () => world.emit(FocusBerthEvent, { index: Number(button.dataset.berth ?? 0) }))
  }
}

function paintStats(): void {
  const stats = world.getComponent(harborId, Stats)
  if (!stats) return
  statsEl.innerHTML = `
    ${stat('entities', stats.totalEntities.toLocaleString())}
    ${stat('rendered', stats.renderedEntities.toLocaleString())}
    ${stat('waiting ships', stats.waitingShips)}
    ${stat('berthed', stats.berthed)}
    ${stat('departed', stats.departed)}
    ${stat('unloaded TEU', stats.containersUnloaded.toLocaleString())}
    ${stat('stored TEU', stats.containersStored.toLocaleString())}
    ${stat('delivered TEU', stats.containersDelivered.toLocaleString())}
    ${stat('crane util.', `${Math.round(stats.craneUtilization * 100)}%`)}
    ${stat('congestion', stats.congestionIndex.toFixed(1))}
    ${stat('events', stats.eventsHandled)}
    ${stat('autosave', stats.lastAutosaveBytes > 0 ? `${(stats.lastAutosaveBytes / 1024).toFixed(1)} KB` : 'pending')}
  `
}

function paintManifest(): void {
  const vp = world.getComponent(harborId, Viewport)
  const berthId = refs.berthIds[vp?.focusedBerth ?? 0]
  const berth = berthId !== undefined ? world.getComponent(berthId, Berth) : undefined
  const ship = berth?.shipId !== null && berth?.shipId !== undefined ? world.getComponent(berth.shipId, Ship) : undefined
  const cranes = refs.craneIds
    .map((id) => ({ id, crane: world.getComponent(id, Crane) }))
    .filter((x) => x.crane?.berthId === berthId)
  const workersBusy = refs.workerIds.reduce((n, id) => n + (world.getComponent(id, Worker)?.state === 'hauling' ? 1 : 0), 0)
  manifestEl.innerHTML = `
    <h3>Focused berth ${vp ? vp.focusedBerth + 1 : 1}</h3>
    <p>${ship ? `Ship ${ship.index} unloading ${ship.loadRemaining} of ${ship.totalLoad} containers` : 'No ship alongside.'}</p>
    <ul>
      ${cranes.map(({ crane }) => `<li>Crane ${crane!.index + 1}: ${crane!.state}</li>`).join('')}
      <li>Workers hauling: ${workersBusy}</li>
    </ul>
  `
}

function paintChrome(): void {
  chrome.textContent = `tick ${world.time.tick.toString().padStart(6)} · sim ${world.time.elapsed.toFixed(1)}s · speed ${world.time.scale}×`
}

function paintSpeedButtons(): void {
  for (const button of speedButtons) {
    button.classList.toggle('active', Number(button.dataset.speed) === world.time.scale)
  }
}

function restoreAutosave(): void {
  // A missing slot reads as ok(null) — the normal first run; stay quiet.
  const probe = storage.read('autosave')
  if (!probe.ok) {
    showMessage(`Save storage unavailable: ${describeError(probe.error)}`)
    return
  }
  if (probe.value === null) return
  const restored = load(world, storage, 'autosave')
  if (!restored.ok) {
    showMessage(`Could not restore autosave — starting fresh. ${describeError(restored.error)}`)
    return
  }
  // restore() drops transient components (Viewport, Visible) by design;
  // re-seat the UI focus state so the viewport systems keep working, then
  // refocus to rebuild the Visible sample.
  if (!world.has(harborId, Viewport)) {
    world.addComponent(harborId, Viewport, Viewport.create({ focusedBerth: 0 }))
  }
  world.emit(FocusBerthEvent, { index: 0 })
}

function showMessage(text: string): void {
  console.error(`[harbor] ${text}`)
  messageEl.textContent = text
  messageEl.hidden = false
}

function shiftFocus(delta: number): void {
  const vp = world.getComponent(harborId, Viewport)
  const next = Math.max(0, Math.min(refs.berthIds.length - 1, (vp?.focusedBerth ?? 0) + delta))
  world.emit(FocusBerthEvent, { index: next })
}

function describeEntity(id: number): string {
  const visible = world.getComponent(id, Visible)
  if (!visible) return ''
  if (visible.kind === 'ship') {
    const ship = world.getComponent(id, Ship)
    return ship ? `Ship ${ship.index}: ${ship.state}, ${ship.loadRemaining}/${ship.totalLoad} TEU` : visible.label
  }
  if (visible.kind === 'container') {
    const c = world.getComponent(id, Container)
    return c ? `Container ${c.index}: ${c.state}` : visible.label
  }
  return visible.label
}

function stat(k: string, v: string | number): string {
  return `<div class="stat"><span>${k}</span><strong>${v}</strong></div>`
}

function must(id: string): HTMLElement {
  const el = document.getElementById(id)
  if (!el) throw new Error(`missing #${id}`)
  return el
}
