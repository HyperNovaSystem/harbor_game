/**
 * Harbor Authority — the browser shell.
 *
 * Builds the world (restoring the autosave if there is one), mounts the
 * views, and wires the page: buttons and hotkeys issue commands by name,
 * toasts follow the port's reports, and the port is saved on a wall-clock
 * timer and whenever the tab is hidden.
 *
 * Nothing in here changes the simulation except through `harbor.act`.
 */
import { createAgentBridge, describeError, type Entity } from '@domecs/core'
import { mountDOM } from '@domecs/dom'
import { createInspector } from '@domecs/inspector'
import { createLocalStorageStorage } from '@domecs/persist'
import {
  Berth,
  Charter,
  Crane,
  Focus,
  GameOver,
  MilestoneReached,
  Notice,
  Port,
  Ship,
  ShipDeparted,
  Telemetry,
  type Tone,
} from '../sim/components.js'
import { MAX_BERTHS, MILESTONES } from '../sim/data.js'
import { foundPort, type Scenario } from '../sim/found.js'
import { DEFAULT_SEED, createHarborWorld, harborOf, installHarbor, installStage } from '../sim/harbor.js'
import { startForecast, type Forecast } from '../sim/forecast.js'
import { runDeputy } from '../sim/pilot.js'
import { createSaver } from '../sim/saves.js'
import { MIN, STEP_HZ, clockLabel, dayOf } from '../sim/time.js'
import { esc, money, must, paint, setClass, shake, text, watchPresses } from './dom.js'
import { STAGE_W } from './layout.js'
import { TABS, offersHint, panelViews, renderPipeline, renderTab, type Tab } from './panels.js'
import { icon } from './sprites.js'
import { createStage } from './stage.js'
import { createToasts } from './toasts.js'

const AUTOSAVE = 'autosave'
const NEW_GAME_KEY = 'harbor-authority:new'
const PREFS_KEY = 'harbor-authority:prefs'
const SPEEDS = [1, 4, 16, 64]

// ── The world ───────────────────────────────────────────────────────────────

// A scenario left in sessionStorage means "start over" (see newGame below).
const requested = sessionStorage.getItem(NEW_GAME_KEY) as Scenario | null
sessionStorage.removeItem(NEW_GAME_KEY)
const fresh = requested !== null

const world = createHarborWorld({ seed: fresh ? (Date.now() >>> 0) || DEFAULT_SEED : DEFAULT_SEED, headless: false })
const sim = installHarbor(world)
const stageSync = installStage(world, sim)
const inspector = createInspector({ bufferSize: 128 })
const inspecting = world.use(inspector.plugin)
if (!inspecting.ok) console.warn(`[harbor] inspector failed to install: ${describeError(inspecting.error)}`)

// Each save carries its format, and a load refuses one this build cannot read, saying why
// (saves.ts). The 0.1 build saved here too, without a format: its autosave is refused at boot,
// with that reason, and the next autosave replaces it.
const storage = createLocalStorageStorage('harbor-authority:')
// The unreleased format-2 builds kept the format in the key instead; their slots are megabytes of quota.
try {
  for (const slot of ['autosave', 'manual']) for (const key of [slot, `${slot}.meta`]) localStorage.removeItem(`harbor-authority/2:${key}`)
} catch {
  // storage that cannot be touched cannot be cleaned up either
}
const saver = createSaver(world, sim, storage)

let bootNote = ''
let restored = false
if (!fresh) {
  const loaded = saver.load(AUTOSAVE)
  if (loaded.ok) restored = loaded.value
  else bootNote = `The saved port could not be loaded (${describeError(loaded.error)}). Starting a new one.`
}
if (!restored) foundPort(sim, { scenario: requested ?? 'career' })
const harbor = harborOf(world, sim, stageSync)

// ── The page ────────────────────────────────────────────────────────────────

const stageEl = must('stage')
const panelEl = must('panel')
const tabsEl = must('tabs')
const toastsEl = must('toasts')
// At most three at once, repeats counted: a taller stack would cover the pipeline strip.
const toast = createToasts(toastsEl, { reveal })
const modalEl = must('modal')
const moreEl = must('roadstead-more')
const pipelineEl = must('pipeline')
const roadsteadEl = must('roadstead')
const roadsteadCountEl = must('roadstead-count')
const offersHintEl = document.querySelector<HTMLElement>('.offers-panel .only-empty')!
const speedEl = must('speed')
const menuEl = must('menu')

let tab: Tab = 'berth'
/** The outlook being worked out, or the last one made. Branch worlds, so it lives here, not in the port. */
let outlook: Forecast | null = null
const prefs: { deputy: boolean; seenHelp: boolean } = { deputy: false, seenHelp: false }
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}'))
} catch {
  // a damaged preferences blob is not worth a message
}
const savePrefs = (): void => {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // private mode: preferences just do not stick
  }
}

function select(id: Entity | null): void {
  const focus = world.getResource(Focus)!
  if (focus.selected === id) return
  world.setResource(Focus, { ...focus, selected: id })
  // Selecting a crane or a ship alongside brings up the berth it belongs to.
  if (id !== null && (world.has(id, Crane) || world.getComponent(id, Ship)?.berth != null)) setTab('berth')
}

const stage = createStage(harbor, stageEl, { select })
const mounted = mountDOM(world, {
  slots: {
    ...stage.slots,
    roadstead: must('roadstead'),
    offers: must('offers'),
    quay: must('quay'),
    hud: must('hud'),
    status: must('status-sim'),
  },
  views: [...stage.views, ...panelViews(harbor)],
})
if (!mounted.ok) throw new Error(`harbor: mountDOM failed (${mounted.error.kind})`)

// The stage is drawn at a fixed 1200×600 and scaled to the column it sits in.
const wrap = must('stage-wrap')
const fit = (): void => {
  const zoom = wrap.clientWidth / STAGE_W
  stageEl.style.transform = `scale(${zoom})`
  wrap.style.height = `${Math.round(600 * zoom)}px`
}
new ResizeObserver(fit).observe(wrap)
fit()

// ── Commands ────────────────────────────────────────────────────────────────

/** Issue a command by name, as an agent would, and toast the reason if the port refuses. */
function issue(name: string, payload: unknown, source?: HTMLElement): boolean {
  const type = world.lookupEvent(name)
  if (!type) {
    toast('bad', `Unknown command ${name}.`)
    return false
  }
  const result = harbor.act(type, payload as never)
  if (!result.accepted) {
    toast('warn', result.reason ?? 'The port refused.')
    if (source) shake(source)
  }
  return result.accepted
}

function setTab(next: Tab): void {
  tab = next
  for (const button of tabsEl.querySelectorAll<HTMLElement>('[data-tab]')) {
    setClass(button, 'on', button.dataset.tab === tab)
  }
  paintPanel(true)
}

paint(
  tabsEl,
  TABS.map((t) => `<button type="button" data-tab="${t.id}" class="${t.id === tab ? 'on' : ''}">${icon(t.icon)}<span>${t.label}</span></button>`).join(''),
)
const MENU: ReadonlyArray<{ action: string; label: string; icon: string; title: string }> = [
  { action: 'deputy', label: 'Deputy', icon: 'robot', title: 'Let the deputy harbour master run the port (D)' },
  { action: 'save', label: 'Save', icon: 'save', title: 'Save (S)' },
  { action: 'load', label: 'Load', icon: 'up', title: 'Load the saved port' },
  { action: 'new', label: 'New', icon: 'flag', title: 'Start a new port' },
  { action: 'help', label: 'Help', icon: 'help', title: 'How to play (H)' },
]
paint(
  menuEl,
  MENU.map((m) => `<button type="button" data-action="${m.action}" title="${m.title}" aria-label="${m.label}">${icon(m.icon)}<span>${m.label}</span></button>`).join(''),
)
const deputyEl = menuEl.querySelector<HTMLElement>('[data-action="deputy"]')!
paint(
  speedEl,
  `<button type="button" data-speed="0" title="Pause (Space)">${icon('pause')}</button>` +
    SPEEDS.map((s, i) => `<button type="button" data-speed="${s}" title="${s}× (key ${i + 1})">${s}×</button>`).join(''),
)

watchPresses(document)
document.addEventListener('click', (ev) => {
  const target = ev.target instanceof Element ? ev.target : null
  if (!target) return
  // A button clicked with the mouse gives the focus back, so that Space is "pause" again and not
  // "press that button once more". One pressed from the keyboard (detail 0) keeps it: that is
  // how the next key press finds its way.
  const letGo = (button: HTMLElement): void => {
    if (ev.detail > 0) button.blur()
  }
  const withCmd = target.closest<HTMLElement>('[data-cmd]')
  if (withCmd) {
    const { type, payload } = JSON.parse(withCmd.dataset.cmd!) as { type: string; payload: unknown }
    issue(type, payload, withCmd)
    letGo(withCmd)
    paintPanel(true)
    return
  }
  const speed = target.closest<HTMLElement>('[data-speed]')
  if (speed) {
    issue('SetSpeed', { scale: Number(speed.dataset.speed) })
    letGo(speed)
    return
  }
  const tabButton = target.closest<HTMLElement>('[data-tab]')
  if (tabButton) return setTab(tabButton.dataset.tab as Tab)
  const focus = target.closest<HTMLElement>('[data-focus]')
  if (focus) {
    issue('FocusBerth', { index: Number(focus.dataset.focus) })
    setTab('berth')
    letGo(focus)
    return
  }
  const picked = target.closest<HTMLElement>('[data-select]')
  if (picked) {
    const id = Number(picked.dataset.select)
    select(world.getResource(Focus)!.selected === id ? null : id)
    return
  }
  const action = target.closest<HTMLElement>('[data-action]')
  if (action) menu(action.dataset.action!)
})

function menu(action: string): void {
  switch (action) {
    case 'save': {
      const saved = save('manual')
      toast(saved ? 'good' : 'bad', saved ? 'Port saved.' : 'The port could not be saved.')
      break
    }
    case 'load': {
      const loaded = saver.load('manual')
      if (loaded.ok && loaded.value) toast('good', 'Saved port loaded.')
      else toast('warn', loaded.ok ? 'There is no saved port to load.' : `Load failed: ${describeError(loaded.error)}`)
      break
    }
    case 'deputy':
      prefs.deputy = !prefs.deputy
      savePrefs()
      toast('info', prefs.deputy ? 'The deputy harbour master has the con.' : 'You have the con.')
      break
    case 'forecast':
      // Taking the snapshot is the only thing this does to the live port, and it is a read.
      outlook = startForecast(world, { hours: 6, futures: 3 })
      paintPanel(true)
      break
    case 'help':
      showHelp()
      break
    case 'new':
      showNewGame()
      break
    case 'new-career':
      newGame('career')
      break
    case 'new-hub':
      newGame('hub')
      break
    case 'close':
      closeModal()
      break
    case 'see-charter':
      closeModal()
      setTab('charter')
      break
  }
}

/** Start over: the page reloads into a freshly seeded port of the chosen kind. */
function newGame(scenario: Scenario): void {
  saver.remove(AUTOSAVE)
  sessionStorage.setItem(NEW_GAME_KEY, scenario)
  leaving = true
  location.reload()
}

// ── Saving ──────────────────────────────────────────────────────────────────

let leaving = false
let lastSaveFailed = false
function save(slot: string): boolean {
  const saved = saver.save(slot, Date.now())
  if (!saved.ok) {
    // Say so once, not on every autosave: a full localStorage does not empty itself.
    if (!lastSaveFailed) toast('bad', `Saving failed: ${describeError(saved.error)}`)
    lastSaveFailed = true
    return false
  }
  lastSaveFailed = false
  const telemetry = sim.world.getComponent(sim.portId(), Telemetry)
  if (telemetry) {
    telemetry.saveBytes = saved.value.bytes
    telemetry.saveStep = saved.value.step
    world.markChanged(sim.portId(), Telemetry)
  }
  return true
}
// A snapshot of a big port takes tens of milliseconds, so autosave where a hitch does not show.
setInterval(() => {
  if (world.time.scale > 0 && !document.hidden) save(AUTOSAVE)
}, 60_000)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !leaving) save(AUTOSAVE)
})
window.addEventListener('pagehide', () => {
  if (!leaving) save(AUTOSAVE)
})

// ── Toasts ──────────────────────────────────────────────────────────────────

/** Bring whatever a notice was about onto the stage. */
function reveal(entity: Entity): void {
  if (!world.isAlive(entity)) return
  const berthOf = world.getComponent(entity, Crane)?.berth ?? world.getComponent(entity, Ship)?.berth ?? entity
  const berth = berthOf !== null ? world.getComponent(berthOf, Berth) : undefined
  if (berth) issue('FocusBerth', { index: berth.index })
  select(entity)
}

world.on(Notice, (e) => toast(e.tone, e.text, e.entity))
world.on(ShipDeparted, (e) => {
  if (e.onTime) floatCash(e.payout, e.name)
})
world.on(MilestoneReached, (e) => {
  // The panel stays where the player had it (a milestone can land in the middle of a purchase);
  // the sheet says what opened and offers the Charter tab.
  const show = (): void =>
    showModal(
      `<h2>${icon('flag')} ${esc(e.title)}</h2>
       <p>Milestone ${e.stage} of ${MILESTONES.length} reached.</p>
       <p class="unlocks">Now open: ${MILESTONES[e.stage - 1]!.unlocks.map(esc).join(' · ')}</p>
       <div class="row"><button class="btn primary" data-action="close">Carry on</button><button class="btn" data-action="see-charter">See the charter</button></div>`,
      sim.port(Charter).won ? '' : 'slim',
    )
  // Another sheet (help, New port) is the player's: the milestone waits for it to close.
  if (modalEl.hidden) show()
  else waitingSheets.push(show)
})
// A verdict pauses the port twice, and never by issuing SetSpeed: a report reaches its listeners
// while the engine is delivering the tick's events, and world.action() would run a tick inside
// that one, losing any command delivered with the verdict (engine H-25). The listener pauses at
// once, so none of the fixed steps due in this frame run past the closing time the sheet shows
// (they run after the events are delivered, and only if the scale is not 0). The end of the tick
// pauses again, as a SetSpeed delivered with the verdict is handled after the listener.
let pauseForVerdict = false
world.signals.tickEnd.subscribe(() => {
  if (!pauseForVerdict) return
  pauseForVerdict = false
  world.setScale(0)
})
world.on(GameOver, (e) => {
  world.setScale(0)
  pauseForVerdict = true
  showModal(
    e.won
      ? `<h2>${icon('star')} Hub of the coast</h2><p>${esc(sim.port(Port).name)} has completed its charter on day ${dayOf(sim.now())}.</p>
         <p>The port is yours to run for as long as you like.</p>
         <div class="row"><button class="btn primary" data-action="close">Keep playing</button><button class="btn" data-action="new">New port</button></div>`
      : `<h2>${icon('alert')} ${esc(e.reason)}</h2><p>${esc(sim.port(Port).name)} closed on day ${dayOf(sim.now())} at ${clockLabel(sim.now())}.</p>
         <div class="row"><button class="btn primary" data-action="new-career">Found a new port</button><button class="btn" data-action="close">Look around</button></div>`,
  )
})

function floatCash(amount: number, label: string): void {
  // One at a time: at 64× ships leave faster than the eye can read.
  must('hud').querySelector('.cash-float')?.remove()
  const node = document.createElement('div')
  node.className = 'cash-float'
  node.textContent = `+${money(amount)} ${label}`
  must('hud').appendChild(node)
  setTimeout(() => node.remove(), 2_400)
}

// ── Modals ──────────────────────────────────────────────────────────────────

function showModal(html: string, cls = ''): void {
  modalEl.className = `modal ${cls}`
  modalEl.innerHTML = `<div class="sheet">${html}</div>`
  modalEl.hidden = false
}
/** Milestone sheets that landed while another sheet was open, shown as each closes. */
const waitingSheets: Array<() => void> = []
// A loaded port's milestones, and its outlook, are not the abandoned one's.
world.signals.restored.subscribe(() => {
  waitingSheets.length = 0
  // An outlook is of the port it was made from; a load replaces that port.
  outlook = null
  paintPanel(true)
})
function closeModal(): void {
  modalEl.hidden = true
  waitingSheets.shift()?.()
}
modalEl.addEventListener('click', (ev) => {
  if (ev.target === modalEl) closeModal()
})

const KEYS = `<dl class="keys">
  <div><dt><kbd>Space</kbd></dt><dd>pause / resume</dd></div>
  <div><dt><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>4</kbd></dt><dd>1×, 4×, 16×, 64×</dd></div>
  <div><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>look at the next berth</dd></div>
  <div><dt><kbd>Q</kbd> <kbd>W</kbd> <kbd>E</kbd> <kbd>R</kbd> <kbd>T</kbd></dt><dd>panel tabs</dd></div>
  <div><dt><kbd>D</kbd></dt><dd>hand over to the deputy</dd></div>
  <div><dt><kbd>S</kbd></dt><dd>save</dd></div></dl>`

function showHelp(): void {
  prefs.seenHelp = true
  savePrefs()
  showModal(
    `<h2>${icon('anchor')} Harbor Authority</h2>
     <p>You are the harbour master of ${esc(sim.port(Port).name)}. Ships anchor in the <b>roadstead</b> with a contract:
     get them a berth, unload them and send them off inside their <b>laytime</b> and the line pays a bonus; keep them
     waiting and it charges demurrage, and thinks less of the port.</p>
     <ol class="how">
       <li>${icon('ship')}<b>Berth</b>The dispatcher sends waiting ships to free berths that have a crane.</li>
       <li>${icon('crane')}<b>Cranes</b>Each needs a gang of four and lifts boxes into the berth's yard.</li>
       <li>${icon('worker')}<b>Carriers</b>Idle workers drive boxes from the yard to the sheds.</li>
       <li>${icon('truck')}<b>Gate</b>After customs, trucks take boxes away. That is when you are paid.</li>
     </ol>
     <p>A full yard stops the cranes; full sheds stop the carriers. Find the bottleneck and spend on it:
     the <b>Berth</b> tab for cranes and the quay, the <b>Port</b> tab for staff, sheds and the gate.
     The <b>Charter</b> tab shows what the next milestone asks for.</p>
     ${KEYS}
     <div class="row"><button class="btn primary" data-action="close">To work</button></div>`,
  )
}

function showNewGame(): void {
  showModal(
    `<h2>${icon('flag')} New port</h2>
     <div class="choices big">
       <button class="choice" data-action="new-career"><b>Career</b><small>Two berths, three cranes and a charter to win. This replaces the port you are running.</small></button>
       <button class="choice" data-action="new-hub"><b>Hub sandbox</b><small>Exemplar #2 at full size: 8 berths, 12 cranes, 500 workers, 200 ships and some 20,000 entities. No charter, no bank.</small></button>
     </div>
     <div class="row"><button class="btn" data-action="close">Cancel</button></div>`,
  )
}

// ── Hotkeys ─────────────────────────────────────────────────────────────────
// A DOM listener rather than @domecs/input: a hotkey issues a command through
// world.action, which runs a tick of its own and so cannot be called from a
// system or a tick hook, and it has to work while the clock is stopped, when
// tick systems do not run. (The plugin's trouble with a tap shorter than a
// frame, engine finding H-1, is fixed in engine 3.0.)

const TAB_KEYS: Record<string, Tab> = { KeyQ: 'berth', KeyW: 'port', KeyE: 'books', KeyR: 'charter', KeyT: 'log' }
let resumeScale = 1

function hotkey(code: string): boolean {
  if (code === 'Space') {
    if (world.time.scale > 0) resumeScale = world.time.scale
    issue('SetSpeed', { scale: world.time.scale > 0 ? 0 : resumeScale })
  } else if (/^Digit[1-4]$/.test(code)) {
    issue('SetSpeed', { scale: SPEEDS[Number(code.slice(5)) - 1]! })
  } else if (code === 'ArrowLeft' || code === 'ArrowRight') {
    const at = world.getResource(Focus)!.berth
    issue('FocusBerth', { index: (at + (code === 'ArrowLeft' ? MAX_BERTHS - 1 : 1)) % MAX_BERTHS })
  } else if (TAB_KEYS[code]) {
    setTab(TAB_KEYS[code])
  } else if (code === 'KeyD') {
    menu('deputy')
  } else if (code === 'KeyS') {
    menu('save')
  } else if (code === 'KeyH' || code === 'Slash') {
    showHelp()
  } else if (code === 'Escape') {
    closeModal()
    select(null)
  } else {
    return false
  }
  return true
}

document.addEventListener('keydown', (ev) => {
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return
  // A focused control owns its keys: Space on a button presses the button.
  const tag = (ev.target as Element | null)?.tagName ?? ''
  if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    if (ev.code === 'Escape') (ev.target as HTMLElement).blur()
    return
  }
  if (hotkey(ev.code)) ev.preventDefault() // Space and the arrows would otherwise scroll the page
})

// ── Per frame ───────────────────────────────────────────────────────────────

let frames = 0
let frameMs = 0
let lastFrameAt = performance.now()
let fps = 60
function paintPanel(force = false): void {
  if (!force && frames % 8 !== 0) return
  paint(panelEl, renderTab(harbor, tab, { forecast: outlook }))
  paint(pipelineEl, renderPipeline(harbor))
}

world.signals.tickEnd.subscribe(() => {
  frames += 1
  stage.frame()
  // A forecast is worked out a few milliseconds a frame, so the port keeps running under it.
  if (outlook && !outlook.done && outlook.advance(5)) paintPanel(true)
  paintPanel()
  // The roadstead's heading, in step with the rows under it.
  const waiting = sim.ships.entities.reduce((n, s) => n + (s.Ship.state === 'anchored' || s.Ship.state === 'inbound' ? 1 : 0), 0)
  const listed = roadsteadEl.childElementCount
  text(roadsteadCountEl, String(waiting))
  text(moreEl, waiting > listed ? `+${waiting - listed} more beyond the breakwater` : waiting === 0 ? 'The roadstead is empty.' : '')
  if (frames % 12 !== 0) return
  const scale = world.time.scale
  for (const button of speedEl.querySelectorAll<HTMLElement>('[data-speed]')) {
    setClass(button, 'on', Number(button.dataset.speed) === scale)
  }
  setClass(document.body, 'paused', scale === 0)
  setClass(deputyEl, 'on', prefs.deputy)
  text(offersHintEl, offersHint(harbor))
  text(must('port-name'), sim.port(Port).name)
  text(
    must('status-loop'),
    `${scale === 0 ? 'paused' : `${scale}× · ${Math.round(scale * STEP_HZ)} steps/s`} · ${frameMs.toFixed(1)} ms of work per frame · ${Math.round(fps)} fps` +
      (inspector.view.entries.length > 0 ? ` · ${inspector.view.entries.length} faults` : ''),
  )
})

// Time a frame's simulation and DOM commit (everything but the browser's own paint), for the status line.
let frameStart = 0
world.signals.tickStart.subscribe(() => {
  frameStart = performance.now()
})
world.signals.tickEnd.subscribe(() => {
  const now = performance.now()
  frameMs += (now - frameStart - frameMs) * 0.05
  fps += (1000 / Math.max(1, now - lastFrameAt) - fps) * 0.05
  lastFrameAt = now
})

// The deputy acts on a wall-clock beat, through the same commands as the buttons.
setInterval(() => {
  if (!prefs.deputy || world.time.scale === 0 || document.hidden) return
  for (const done of runDeputy(harbor, 1)) toast('info', `Deputy: ${done.why}.`)
}, 700)

// ── Go ──────────────────────────────────────────────────────────────────────

// For the console and for agents: the same observe → act → step surface the tests use.
// (Object.create, not a spread: the id lists on `harbor` are live getters.)
// MIN (steps in a port minute) is for scripts that count steps.
Object.assign(window, { harbor: Object.assign(Object.create(harbor), { bridge: createAgentBridge(world), saver, issue, MIN }) })

world.step(0) // a heartbeat: paint the port before the clock starts
if (bootNote) toast('warn', bootNote)
if (restored) toast('info', `Welcome back. Day ${dayOf(sim.now())}, ${clockLabel(sim.now())}.`)
if (!prefs.seenHelp) showHelp()
world.startLoop({ dtClampMs: 50 })
