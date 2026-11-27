/**
 * Everything around the stage.
 *
 * What maps one-to-one onto entities is a `@domecs/dom` view: a waiting ship
 * is a card, a berth is a tile, an offer is a card, and each read-out in the
 * top bar is a view over one component of the port singleton, redrawn only
 * when that component is marked changed.
 *
 * The tabbed panel on the right draws from many entities at once (a berth,
 * its ship, its cranes), so it is rebuilt as a string a few times a second
 * and swapped in only when the markup differs (see `paint`).
 *
 * Buttons carry their command as data (`data-cmd`); one delegated listener in
 * main.ts issues it through the same name-based path an agent would use.
 */
import type { Entity } from '@domecs/core'
import { defineView, type ViewDef } from '@domecs/dom'
import {
  Berth,
  COST_KEYS,
  Charter,
  Crane,
  Focus,
  Gate,
  INCOME_KEYS,
  Labor,
  Ledger,
  Listed,
  Log,
  Offer,
  Orders,
  Port,
  Ship,
  Stats,
  Telemetry,
  Weather,
  type BerthData,
  type CraneData,
  type Money,
  type MoneyKey,
  type ShipData,
} from '../sim/components.js'
import {
  CARGO,
  COLD_REFIT_COST,
  CRANES_PER_BERTH,
  CRANE_COST,
  CRANE_TIER_NAME,
  DISPATCH_POLICIES,
  EXPEDITE_COST_PER_TEU,
  GATE_CLOSES,
  GATE_OPENS,
  HIRE_COST,
  LANE_COST,
  LICENCE_FLOOR,
  LINES,
  MAX_BERTH_LEVEL,
  MAX_CRANE_TIER,
  MAX_LANES,
  MAX_WAREHOUSES,
  MAX_WORKERS,
  MILESTONES,
  NIGHT_GATE_COST,
  OFFER_EVERY,
  ON_TIME_BONUS,
  ORDERS,
  OVERDRAFT_LIMIT,
  RAIL_COST,
  REPAIR_COST,
  SERVICE_COST,
  SHIP_CLASSES,
  STAGE_PANAMAX,
  STAGE_REEFER,
  WAGE_PER_HOUR,
  WEATHER_LABEL,
  berthBuildCost,
  berthUpgradeCost,
  craneUpgradeCost,
  maxBerthLevelForStage,
  maxCraneTierForStage,
  shipClass,
  warehouseCost,
} from '../sim/data.js'
import { spread, type Forecast, type Future } from '../sim/forecast.js'
import type { Harbor } from '../sim/harbor.js'
import { HOUR, MIN, clockLabel, dayOf, hourOfDay, isNight, spanLabel } from '../sim/time.js'
import { yardCount } from '../sim/yard.js'
import { clamp, cmd, el, esc, money, moneyShort, paint, setClass, setData, setVar, sparkline, sparklines, text } from './dom.js'
import { icon } from './sprites.js'

export type Tab = 'berth' | 'port' | 'books' | 'charter' | 'log'
export const TABS: ReadonlyArray<{ id: Tab; label: string; icon: string }> = [
  { id: 'berth', label: 'Berth', icon: 'crane' },
  { id: 'port', label: 'Port', icon: 'shed' },
  { id: 'books', label: 'Books', icon: 'coin' },
  { id: 'charter', label: 'Charter', icon: 'flag' },
  { id: 'log', label: 'Log', icon: 'book' },
]

const CRANE_STATE: Record<CraneData['state'], { label: string; tone: string }> = {
  idle: { label: 'Idle', tone: 'dim' },
  cycling: { label: 'Lifting', tone: 'good' },
  blocked: { label: 'Yard full', tone: 'warn' },
  unmanned: { label: 'No gang', tone: 'warn' },
  stowed: { label: 'Stowed', tone: 'warn' },
  moving: { label: 'Moving', tone: 'info' },
  service: { label: 'In service', tone: 'info' },
  broken: { label: 'Broken', tone: 'bad' },
}

const bar = (fraction: number, tone = ''): string =>
  `<span class="bar ${tone}"><i style="width:${(clamp(fraction, 0, 1) * 100).toFixed(1)}%"></i></span>`

/** A button that issues a command; greyed (but still explanatory) when the port cannot pay. */
const buy = (label: string, cost: number, cash: number, command: string, extra = ''): string =>
  `<button class="btn ${cash < cost ? 'poor' : ''} ${extra}" ${command}>${label}<small>${money(cost)}</small></button>`

/** Laytime used, as a fraction and a tone. */
function laytime(harbor: Harbor, ship: ShipData): { used: number; label: string; tone: string } {
  if (ship.state === 'inbound') {
    return { used: 0, label: `arrives in ${spanLabel(ship.until - harbor.sim.now())}`, tone: 'dim' }
  }
  const used = harbor.sim.waited(ship)
  const allowed = ship.charter ? ship.charterWindow : ship.laytime
  const left = allowed - used
  const f = used / Math.max(1, allowed)
  return {
    used: f,
    label: left >= 0 ? `${spanLabel(left)} left` : `${spanLabel(-left)} late`,
    tone: f >= 1 ? 'bad' : f > 0.7 ? 'warn' : 'good',
  }
}

// ── Views ───────────────────────────────────────────────────────────────────

export function panelViews(harbor: Harbor): ViewDef[] {
  const { world, sim } = harbor
  const selected = (): Entity | null => world.getResource(Focus)!.selected

  /**
   * One waiting ship. Redrawn every frame: its laytime bar is always moving.
   * Kept in queue order in the DOM itself (engine H-10), so the keyboard and
   * a screen reader go down the list as it is shown.
   */
  const roadstead = defineView({
    slot: 'roadstead',
    query: [Listed, Ship] as const,
    changedOn: { mode: 'legacy' },
    order: (e) => e.Listed.rank,
    create(e) {
      const ship = e.Ship
      const line = LINES[ship.line % LINES.length]!
      const node = el('div', 'ship-row', { 'data-select': String(e.id) })
      setVar(node, '--hull', line.hull)
      setVar(node, '--trim', line.trim)
      node.innerHTML = `
        <span class="hull-chip k${ship.klass}"></span>
        <div class="who"><b>${esc(ship.name)}</b><small></small></div>
        <div class="wait"><span class="bar"><i></i></span><small></small></div>
        <div class="acts"></div>`
      return node
    },
    update(node, e) {
      const ship = e.Ship
      const klass = shipClass(ship.klass)
      const lay = laytime(harbor, ship)
      const open = selected() === e.id
      setData(node, 'state', ship.state)
      setClass(node, 'charter', ship.charter)
      setClass(node, 'open', open)
      const [, who, wait, acts] = node.children as unknown as HTMLElement[]
      const pinned = ship.pin !== null ? world.getComponent(ship.pin, Berth) : undefined
      text(
        who!.children[1]!,
        `${klass.name} · ${ship.total} boxes${ship.charter ? ' · charter' : ''}${pinned ? ` · → berth ${pinned.index + 1}` : ''}`,
      )
      const fill = wait!.children[0]!.firstElementChild as HTMLElement
      fill.style.width = `${(clamp(lay.used, 0, 1) * 100).toFixed(1)}%`
      setData(wait!, 'tone', lay.tone)
      text(wait!.children[1]!, lay.label)
      if (!open) {
        paint(acts!, '')
        return
      }
      const fits = sim.berths.entities
        .filter((b) => b.Berth.level >= klass.berthLevel)
        .map((b) => `<button class="chip ${ship.pin === b.id ? 'on' : ''}" ${cmd('AssignBerth', { ship: e.id, berth: ship.pin === b.id ? -1 : b.Berth.index })}>${b.Berth.index + 1}</button>`)
        .join('')
      paint(
        acts!,
        `<span class="hint">Promise berth</span>${fits || '<span class="hint">none deep enough</span>'}
        <button class="chip danger" ${cmd('TurnAway', { ship: e.id })}>Turn away${ship.charter && ship.charterPenalty > 0 ? ` · ${money(-ship.charterPenalty)}` : ''}</button>`,
      )
    },
  })

  const offers = defineView({
    slot: 'offers',
    query: [Offer] as const,
    changedOn: { mode: 'legacy' },
    create(e) {
      const offer = e.Offer
      const klass = shipClass(offer.klass)
      const node = el('div', 'offer')
      node.innerHTML = `
        <header>${icon('bolt')}<b>${esc(offer.name)}</b><small></small></header>
        <p>${klass.name}, ${offer.teu} express boxes. Clear her within <b>${spanLabel(offer.window)}</b> of anchoring.</p>
        <p class="terms"><span class="good">+${money(offer.bonus)}</span> if met · <span class="bad">−${money(offer.penalty)}</span> if not</p>
        <div class="row">
          <button class="btn primary" ${cmd('AnswerOffer', { offer: e.id, accept: true })}>Accept</button>
          <button class="btn" ${cmd('AnswerOffer', { offer: e.id, accept: false })}>Decline</button>
        </div>`
      return node
    },
    update(node, e) {
      text(node.querySelector('header small')!, `lapses in ${spanLabel(e.Offer.expires - sim.now())}`)
    },
  })

  /** One berth of the quay strip under the stage. */
  const quay = defineView({
    slot: 'quay',
    query: [Berth] as const,
    changedOn: { mode: 'legacy' },
    create(e) {
      const node = el('button', 'berth-tile', { type: 'button', 'data-focus': String(e.Berth.index) })
      node.innerHTML = `<header><b>${e.Berth.index + 1}</b><span class="pips"></span></header>
        <div class="what"></div><span class="bar"><i></i></span><div class="cranes"></div>`
      return node
    },
    update(node, e) {
      const berth = e.Berth
      const [head, what, progress, cranes] = node.children as unknown as HTMLElement[]
      setClass(node, 'focused', world.getResource(Focus)!.berth === berth.index)
      setData(node, 'state', berth.state)
      text(head!.children[1]!, berth.level > 0 ? '●'.repeat(berth.level) + '○'.repeat(MAX_BERTH_LEVEL - berth.level) : '')
      const ship = berth.ship !== null ? world.getComponent(berth.ship, Ship) : undefined
      let done = 0
      let label = 'free'
      if (berth.level === 0) label = `+ ${moneyShort(berthBuildCost(sim.openBerths()))}`
      else if (ship) {
        done = 1 - (ship.hold.length + ship.inFlight) / Math.max(1, ship.total)
        label = ship.state === 'docking' ? `${ship.name} ⟶` : ship.state === 'undocking' ? `⟵ ${ship.name}` : ship.name
      }
      text(what!, label)
      ;(progress!.firstElementChild as HTMLElement).style.width = `${(done * 100).toFixed(0)}%`
      let dots = ''
      for (const c of sim.cranes.entities) {
        if (c.Crane.berth === e.id) dots += `<i class="${CRANE_STATE[c.Crane.state].tone}"></i>`
      }
      const fill = berth.yard.length > 0 ? yardCount(berth.yard) / berth.yard.length : 0
      paint(cranes!, `${dots}<span class="yard ${fill > 0.9 ? 'bad' : fill > 0.7 ? 'warn' : ''}" style="--f:${fill.toFixed(2)}"></span>`)
    },
  })

  // The top bar: one view per component of the port singleton. The clock and
  // the weather's countdown follow the port's time, which is the engine's step
  // count rather than a component, so they redraw every frame ('legacy'):
  // text() and paint() leave the DOM alone until a minute has passed.
  const clock = defineView({
    slot: 'hud',
    query: [Port] as const,
    changedOn: { mode: 'legacy' },
    create: () => {
      const node = el('div', 'hud-item clock')
      node.innerHTML = `<span class="ico"></span><div><b></b><small></small></div>`
      return node
    },
    update(node) {
      const step = sim.now()
      const night = isNight(step)
      paint(node.firstElementChild!, icon(night ? 'moon' : 'sun'))
      text(node.querySelector('b')!, clockLabel(step))
      text(node.querySelector('small')!, `Day ${dayOf(step)}`)
    },
  })

  const weather = defineView({
    slot: 'hud',
    query: [Weather] as const,
    changedOn: { mode: 'legacy' },
    create: () => {
      const node = el('div', 'hud-item weather')
      node.innerHTML = `<span class="ico"></span><div><b></b><small></small></div>`
      return node
    },
    update(node, e) {
      const w = e.Weather
      setData(node, 'kind', w.kind)
      paint(node.firstElementChild!, icon(w.kind === 'clear' ? 'sun' : w.kind))
      text(node.querySelector('b')!, WEATHER_LABEL[w.kind])
      const left = w.until - sim.now()
      const forecast = w.until === 0 || w.next === w.kind ? 'settled' : `${WEATHER_LABEL[w.next].toLowerCase()} in ${spanLabel(left)}`
      text(node.querySelector('small')!, forecast)
      setClass(node, 'alarm', w.next === 'storm' && w.warned)
    },
  })

  const purse = defineView({
    slot: 'hud',
    query: [Ledger] as const,
    create: () => {
      const node = el('div', 'hud-item cash')
      node.innerHTML = `<span class="ico">${icon('coin')}</span><div><b></b><small></small></div>`
      return node
    },
    update(node, e) {
      const ledger = e.Ledger
      text(node.querySelector('b')!, money(ledger.cash))
      const net = netOf(ledger.today)
      text(node.querySelector('small')!, `${net >= 0 ? '+' : '−'}${moneyShort(Math.abs(net)).replace('−', '')} today`)
      setClass(node, 'red', ledger.cash < 0)
    },
  })

  const standing = defineView({
    slot: 'hud',
    query: [Port] as const,
    create: () => {
      const node = el('div', 'hud-item rep')
      node.innerHTML = `<span class="ico">${icon('star')}</span><div><b></b><span class="bar"><i></i></span></div>`
      return node
    },
    update(node, e) {
      const rep = e.Port.reputation
      text(node.querySelector('b')!, `${Math.round(rep)} reputation`)
      ;(node.querySelector('.bar i') as HTMLElement).style.width = `${rep.toFixed(0)}%`
      setData(node, 'tone', rep < LICENCE_FLOOR + 15 ? 'bad' : rep < 55 ? 'warn' : 'good')
    },
  })

  const flow = defineView({
    slot: 'hud',
    query: [Stats] as const,
    create: () => {
      const node = el('div', 'hud-item flow')
      node.innerHTML = `<span class="ico">${icon('box')}</span><div><b></b><small></small></div>`
      return node
    },
    update(node, e) {
      const stats = e.Stats
      const last = stats.throughput.length > 0 ? stats.throughput[stats.throughput.length - 1]! : stats.hourDelivered
      text(node.querySelector('b')!, `${stats.delivered.toLocaleString('en-US')} delivered`)
      text(node.querySelector('small')!, `${last}/h through the gate`)
    },
  })

  const footer = defineView({
    slot: 'status',
    query: [Telemetry] as const,
    create: () => el('span', 'telemetry'),
    update(node, e) {
      const t = e.Telemetry
      text(
        node,
        `${t.entities.toLocaleString('en-US')} entities simulated · ${t.staged} on stage` +
          (t.saveBytes > 0 ? ` · saved ${(t.saveBytes / 1024).toFixed(0)} KB at ${clockLabel(t.saveStep)}` : ''),
      )
    },
  })

  return [roadstead, offers, quay, clock, weather, purse, standing, flow, footer] as ViewDef[]
}

const netOf = (m: Money): number => {
  let net = 0
  for (const key of INCOME_KEYS) net += m[key]
  for (const key of COST_KEYS) net -= m[key]
  return net
}

// ── Rush charters ───────────────────────────────────────────────────────────

/** What the rush-charter box says while no offer is open. */
export function offersHint(harbor: Harbor): string {
  const { sim } = harbor
  if (sim.port(Port).sandbox) return 'No rush charters in the sandbox.'
  if (sim.port(Charter).stage < STAGE_PANAMAX) return 'Lines offer charters once the harbour licence is won.'
  return `No charter on offer. Lines send one every ${OFFER_EVERY[0] / HOUR} to ${OFFER_EVERY[1] / HOUR} hours.`
}

// ── The pipeline strip ──────────────────────────────────────────────────────

/**
 * The whole port in one line, in the order cargo moves through it. Each stage
 * is toned by how close it is to being the thing that holds everything up,
 * which is the question the game keeps asking.
 */
export function renderPipeline(harbor: Harbor): string {
  const { sim } = harbor
  const now = sim.now()
  const labor = sim.port(Labor)
  const gate = sim.port(Gate)
  const stats = sim.port(Stats)

  let anchored = 0
  let inbound = 0
  for (const e of sim.ships.entities) {
    if (e.Ship.state === 'anchored') anchored++
    else if (e.Ship.state === 'inbound') inbound++
  }
  let lifting = 0
  let held = 0
  let down = 0
  for (const e of sim.cranes.entities) {
    const state = e.Crane.state
    if (state === 'cycling') lifting++
    else if (state === 'blocked' || state === 'unmanned') held++
    else if (state === 'broken') down++
  }
  let yardBoxes = 0
  let yardRoom = 0
  for (const e of sim.berths.entities) {
    yardBoxes += yardCount(e.Berth.yard)
    yardRoom += e.Berth.yard.length
  }
  let stored = 0
  let capacity = 0
  for (const e of sim.warehouses.entities) {
    stored += e.Warehouse.stock.length
    capacity += e.Warehouse.capacity
  }
  const open = sim.openBerths()
  const hour = hourOfDay(now)
  const gateOpen = gate.night || (hour >= GATE_OPENS && hour < GATE_CLOSES)
  const lanesBusy = gate.lanes.filter((until) => until > now).length
  const perHour = stats.throughput.length > 0 ? stats.throughput[stats.throughput.length - 1]! : stats.hourDelivered

  const tone = (f: number, warn: number, bad: number): string => (f >= bad ? 'bad' : f >= warn ? 'warn' : 'good')
  const cell = (ico: string, title: string, value: string, sub: string, fraction: number, cls: string, tab: Tab): string =>
    `<button type="button" class="pipe-cell ${cls}" data-tab="${tab}" title="${title}: ${value}, ${sub}">
      <header>${icon(ico)}<span>${title}</span></header>
      <strong>${value}</strong><small>${sub}</small>${bar(fraction, cls === 'good' ? '' : cls)}
    </button>`
  const yardFill = yardRoom === 0 ? 0 : yardBoxes / yardRoom
  const shedFill = capacity === 0 ? 1 : stored / capacity
  const cranes = sim.cranes.size

  return [
    cell(
      'ship', 'Roadstead', `${anchored} waiting`, inbound > 0 ? `${inbound} on the way` : 'none on the way',
      open === 0 ? 0 : anchored / (2 * open), anchored > 2 * open ? 'bad' : anchored > open ? 'warn' : 'good', 'berth',
    ),
    cell(
      'crane', 'Cranes', `${lifting} of ${cranes}`,
      down > 0 ? `lifting · ${down} broken down` : held > 0 ? `lifting · ${held} held up` : 'lifting',
      cranes === 0 ? 0 : lifting / cranes, down > 0 ? 'bad' : held > 0 ? 'warn' : 'good', 'berth',
    ),
    cell('box', 'Yards', `${yardBoxes} of ${yardRoom}`, yardFill >= 0.9 ? 'cranes will stop' : 'on the quay', yardFill, tone(yardFill, 0.7, 0.9), 'berth'),
    cell(
      'worker', 'Carriers', `${labor.hauling} driving`, `${labor.idle.length} of ${labor.hired} idle`,
      labor.hired === 0 ? 0 : 1 - labor.idle.length / labor.hired,
      labor.idle.length === 0 && yardBoxes > 0 ? 'warn' : 'good', 'port',
    ),
    cell('shed', 'Sheds', `${stored} of ${capacity}`, capacity === 0 ? 'none built' : shedFill >= 0.9 ? 'carriers will stop' : 'in store', shedFill, capacity === 0 ? 'bad' : tone(shedFill, 0.75, 0.9), 'port'),
    cell(
      'truck', 'Gate', gateOpen ? `${lanesBusy} of ${gate.lanes.length} lanes` : 'closed',
      gateOpen ? `${perHour} boxes an hour` : `opens at ${GATE_OPENS}:00`,
      gate.lanes.length === 0 ? 0 : lanesBusy / gate.lanes.length,
      !gateOpen ? 'dim' : gate.lanes.length === 0 ? 'bad' : lanesBusy === gate.lanes.length && shedFill > 0.5 ? 'warn' : 'good', 'port',
    ),
  ].join('<i class="pipe-arrow"></i>')
}

// ── The tabbed panel ────────────────────────────────────────────────────────

/** What the panel shows that is the shell's, not the world's. */
export interface PanelExtras {
  /** The outlook in progress or last made, if any. */
  forecast: Forecast | null
}

export function renderTab(harbor: Harbor, tab: Tab, extras: PanelExtras = { forecast: null }): string {
  switch (tab) {
    case 'berth':
      return berthTab(harbor)
    case 'port':
      return portTab(harbor)
    case 'books':
      return booksTab(harbor) + outlookCard(extras.forecast)
    case 'charter':
      return charterTab(harbor)
    case 'log':
      return logTab(harbor)
  }
}

function berthTab(harbor: Harbor): string {
  const { world, sim } = harbor
  const focus = world.getResource(Focus)!
  const target = sim.berthAt(focus.berth)
  if (!target) return ''
  const { id: berthId, berth } = target
  const cash = sim.port(Ledger).cash
  const stage = sim.port(Charter).stage
  const n = berth.index + 1

  if (berth.level === 0) {
    return `<section class="card"><header><h3>Berth ${n}</h3><span class="tag dim">not built</span></header>
      <p class="blurb">An empty stretch of quay. Open it and give it a crane, and the dispatcher will start sending ships.</p>
      ${buy('Open this berth', berthBuildCost(sim.openBerths()), cash, cmd('BuildBerth', { berth: berth.index }), 'wide primary')}</section>`
  }

  const takes = `up to ${SHIP_CLASSES.filter((k) => k.berthLevel <= berth.level).at(-1)!.name}`
  const cranes = sim.cranes.entities.filter((c) => c.Crane.berth === berthId)
  const room = CRANES_PER_BERTH[berth.level] ?? 0
  const ship = berth.ship !== null ? world.getComponent(berth.ship, Ship) : undefined

  let shipHtml = `<p class="blurb">No ship alongside.${cranes.length === 0 ? ' A berth needs a crane before ships are sent to it.' : ''}</p>`
  if (ship && berth.ship !== null) {
    const klass = shipClass(ship.klass)
    const line = LINES[ship.line % LINES.length]!
    const left = ship.hold.length + ship.inFlight
    const lay = laytime(harbor, ship)
    const bonus = Math.round(ship.dues * ON_TIME_BONUS)
    const verb = ship.state === 'docking' ? 'coming alongside' : ship.state === 'undocking' ? 'casting off' : 'alongside'
    shipHtml = `<div class="shipcard" style="--hull:${line.hull};--trim:${line.trim}">
        <header><span class="hull-chip k${ship.klass}"></span><div><b>${esc(ship.name)}</b>
          <small>${klass.name} · ${line.name} · ${verb}</small></div>${ship.charter ? '<span class="tag gold">charter</span>' : ''}</header>
        <label>Unloaded <span>${ship.total - left} / ${ship.total}</span></label>${bar(1 - left / Math.max(1, ship.total))}
        <label>Laytime <span class="${lay.tone}">${lay.label}</span></label>${bar(lay.used, lay.tone)}
        <p class="terms">Dues ${money(ship.dues)} · ${lay.used < 1 ? `<span class="good">+${money(bonus)} if on time</span>` : `<span class="bad">demurrage ${money(klass.demurrage)}/h</span>`}</p>
        ${
          ship.state === 'berthed' && !ship.expedited && left > 0
            ? buy('Overtime: lift a third faster', left * EXPEDITE_COST_PER_TEU, cash, cmd('Expedite', { ship: berth.ship }), 'wide')
            : ship.expedited
              ? '<p class="hint">On overtime.</p>'
              : ''
        }
      </div>`
  }

  const others = sim.berths.entities.filter((b) => b.Berth.level > 0 && b.id !== berthId)
  const craneRows = cranes
    .map((c) => {
      const crane = c.Crane
      const state = CRANE_STATE[crane.state]
      const worn = crane.condition < 0.5
      const until = crane.state === 'moving' || crane.state === 'service' || crane.state === 'broken'
        ? ` · ${spanLabel(crane.until - sim.now())}`
        : ''
      const canRefit = crane.tier < MAX_CRANE_TIER && crane.tier < maxCraneTierForStage(stage)
      const moves = others
        .map((b) => `<button class="chip" title="Move to berth ${b.Berth.index + 1}" ${cmd('MoveCrane', { crane: c.id, berth: b.Berth.index })}>${b.Berth.index + 1}</button>`)
        .join('')
      return `<div class="crane-row ${focus.selected === c.id ? 'open' : ''}" data-select="${c.id}">
          <header><b>Crane ${crane.index + 1}</b><span class="tag">${CRANE_TIER_NAME[crane.tier]}</span>
            <span class="tag ${state.tone}">${state.label}${until}</span></header>
          <label>Condition <span class="${worn ? 'warn' : ''}">${Math.round(crane.condition * 100)}%</span></label>${bar(crane.condition, worn ? 'warn' : 'good')}
          <div class="row">
            ${crane.state === 'broken' ? buy('Rush repair', REPAIR_COST, cash, cmd('RepairCrane', { crane: c.id })) : buy('Service', SERVICE_COST, cash, cmd('ServiceCrane', { crane: c.id }))}
            ${canRefit ? buy(`Refit to ${CRANE_TIER_NAME[crane.tier + 1]}`, craneUpgradeCost(crane.tier), cash, cmd('UpgradeCrane', { crane: c.id })) : ''}
          </div>
          ${moves ? `<div class="row moves"><span class="hint">Move to berth</span>${moves}</div>` : ''}
        </div>`
    })
    .join('')

  const fill = yardCount(berth.yard)
  const fillTone = fill / berth.yard.length > 0.9 ? 'bad' : fill / berth.yard.length > 0.7 ? 'warn' : 'good'
  const deeper = berth.level < MAX_BERTH_LEVEL
  const allowed = berth.level < maxBerthLevelForStage(stage)

  return `<section class="card"><header><h3>Berth ${n}</h3>
      <span class="tag">level ${berth.level}</span><span class="tag dim">${takes}</span></header>${shipHtml}</section>
    <section class="card"><header><h3>Cranes</h3><span class="tag dim">${cranes.length} of ${room}</span></header>
      ${craneRows || '<p class="blurb">No crane on these rails yet.</p>'}
      ${cranes.length < room ? buy('Buy a Mk I crane', CRANE_COST, cash, cmd('BuyCrane', { berth: berth.index }), 'wide primary') : '<p class="hint">Rails full. A deeper berth carries one more crane.</p>'}
    </section>
    <section class="card"><header><h3>Yard</h3><span class="tag dim">${fill} of ${berth.yard.length}</span></header>
      ${bar(fill / Math.max(1, berth.yard.length), fillTone)}
      <p class="hint">Cranes stop when the yard is full. Carriers clear it to the sheds.</p>
      ${
        deeper
          ? allowed
            ? buy(`Deepen to level ${berth.level + 1}`, berthUpgradeCost(berth.level), cash, cmd('UpgradeBerth', { berth: berth.index }), 'wide')
            : '<p class="hint">Deeper berths come with the next charter milestone.</p>'
          : '<p class="hint">As deep as berths go.</p>'
      }
    </section>`
}

function portTab(harbor: Harbor): string {
  const { sim } = harbor
  const labor = sim.port(Labor)
  const gate = sim.port(Gate)
  const orders = sim.port(Orders)
  const port = sim.port(Port)
  const cash = sim.port(Ledger).cash
  const stage = sim.port(Charter).stage
  const now = sim.now()

  const busy = labor.hired - labor.idle.length
  const seg = (n: number, cls: string, label: string): string =>
    n > 0 ? `<i class="${cls}" style="flex:${n}" title="${n} ${label}"></i>` : ''
  const hire = (n: number): string =>
    `<button class="btn ${n > 0 && cash < n * HIRE_COST ? 'poor' : ''}" ${cmd('Hire', { count: n })}>${n > 0 ? '+' : '−'}${Math.abs(n)}</button>`

  const sheds = sim.warehouses.entities
  const capacity = sheds.reduce((n, s) => n + s.Warehouse.capacity, 0)
  const stored = sheds.reduce((n, s) => n + s.Warehouse.stock.length, 0)
  const shedTiles = sheds
    .map((s) => {
      const w = s.Warehouse
      const f = w.stock.length / Math.max(1, w.capacity)
      const refit = !w.cold && stage >= STAGE_REEFER ? cmd('RefitWarehouse', { warehouse: s.id }) : ''
      return `<button class="shed-tile ${w.cold ? 'cold' : ''}" style="--f:${f.toFixed(2)}" ${refit}
        title="Shed ${w.index + 1}${w.cold ? ' (cold store)' : ''}: ${w.stock.length}/${w.capacity}${refit ? ` — click to refit as a cold store, ${money(COLD_REFIT_COST)}` : ''}">${w.cold ? icon('snow') : ''}</button>`
    })
    .join('')

  const hour = hourOfDay(now)
  const open = gate.night || (hour >= GATE_OPENS && hour < GATE_CLOSES)
  const lanesBusy = gate.lanes.filter((until) => until > now).length
  const unlocked = stage >= STAGE_REEFER

  // "All busy" goes in the header tag, not in the hint under the buttons: a sentence that comes and
  // goes every few seconds at 64× would re-wrap the hint and move every button below it.
  const allBusy = busy === labor.hired && labor.hired > 0
  return `<section class="card"><header><h3>${icon('worker')} Workforce</h3><span class="tag ${allBusy ? 'warn' : 'dim'}">${labor.hired} of ${MAX_WORKERS}${allBusy ? ' · all busy' : ''}</span></header>
      <div class="split">${seg(labor.gangs, 'gang', 'in crane gangs')}${seg(labor.hauling, 'haul', 'driving carriers')}${seg(labor.loading, 'load', 'loading trucks')}${seg(labor.idle.length, 'idle', 'idle')}</div>
      <p class="legend"><i class="gang"></i>gangs ${labor.gangs} <i class="haul"></i>carriers ${labor.hauling} <i class="load"></i>gate ${labor.loading} <i class="idle"></i>idle ${labor.idle.length}</p>
      <div class="row">${hire(-10)}${hire(-1)}${hire(1)}${hire(10)}</div>
      <p class="hint">${money(HIRE_COST)} to hire, ${money(WAGE_PER_HOUR)}/h each. A crane needs a gang of four; carriers and gate loaders come from whoever is idle.</p>
    </section>
    <section class="card"><header><h3>${icon('shed')} Sheds</h3><span class="tag dim">${stored} of ${capacity} boxes</span></header>
      <div class="shed-grid">${shedTiles || '<p class="blurb">No sheds: boxes pile up in the yards.</p>'}</div>
      <div class="row">
        ${sheds.length < MAX_WAREHOUSES ? buy('Warehouse', warehouseCost(sheds.length), cash, cmd('BuildWarehouse', {})) : ''}
        ${sheds.length < MAX_WAREHOUSES && unlocked ? buy('Cold store', warehouseCost(sheds.length) + COLD_REFIT_COST, cash, cmd('BuildWarehouse', { cold: true })) : ''}
      </div>
      <p class="hint">Customs holds a box ${Math.round(CARGO[0]!.customs / MIN)} minutes before the gate may release it.${unlocked ? ' Reefers spoil unless they wait in a cold store.' : ''}</p>
    </section>
    <section class="card"><header><h3>${icon('truck')} Gate</h3><span class="tag ${open ? 'good' : 'warn'}">${open ? 'open' : 'closed for the night'}</span></header>
      <label>Truck lanes <span>${lanesBusy} of ${gate.lanes.length} busy</span></label>${bar(gate.lanes.length === 0 ? 0 : lanesBusy / gate.lanes.length, 'good')}
      <div class="row">
        ${gate.lanes.length < MAX_LANES ? buy('Add a lane', LANE_COST, cash, cmd('UpgradeGate', { what: 'lane' })) : '<span class="hint">Every lane built.</span>'}
      </div>
      ${
        gate.night
          ? '<p class="hint">Night gate: trucks call round the clock.</p>'
          : unlocked
            ? `<div class="row">${buy('Night gate', NIGHT_GATE_COST, cash, cmd('UpgradeGate', { what: 'night' }))}</div>`
            : `<p class="hint">Trucks call ${GATE_OPENS}:00 to ${GATE_CLOSES}:00.</p>`
      }
      ${
        gate.rail
          ? `<p class="hint">${icon('train')} Next freight train in ${spanLabel(gate.nextTrain - now)}.</p>`
          : unlocked
            ? `<div class="row">${buy('Rail spur', RAIL_COST, cash, cmd('UpgradeGate', { what: 'rail' }))}</div>`
            : '<p class="hint">A night gate and a rail spur come with the Regional terminal milestone.</p>'
      }
    </section>
    <section class="card"><header><h3>${icon('ship')} Dispatch</h3></header>
      <div class="choices">${DISPATCH_POLICIES.map(
        (p) => `<button class="choice ${port.policy === p.id ? 'on' : ''}" ${cmd('SetPolicy', { policy: p.id })}><b>${p.name}</b><small>${p.blurb}</small></button>`,
      ).join('')}</div>
    </section>
    <section class="card"><header><h3>${icon('wrench')} Standing orders</h3></header>
      <div class="choices">${ORDERS.map(
        (o) => `<button class="choice toggle ${orders[o.id] ? 'on' : ''}" ${cmd('SetOrder', { order: o.id, enabled: !orders[o.id] })}><b>${o.name}</b><small>${o.blurb}</small></button>`,
      ).join('')}</div>
    </section>`
}

const MONEY_LABEL: Record<MoneyKey, string> = {
  fees: 'Handling fees',
  dues: 'Berth dues',
  charters: 'Charter bonuses',
  grants: 'Charter grants',
  wages: 'Wages',
  upkeep: 'Upkeep',
  repairs: 'Service & repairs',
  penalties: 'Demurrage & penalties',
  capital: 'Building & buying',
  interest: 'Overdraft interest',
}

function booksTab(harbor: Harbor): string {
  const { sim } = harbor
  const ledger = sim.port(Ledger)
  const stats = sim.port(Stats)
  const rows = (keys: readonly MoneyKey[], sign: string, tone: string): string =>
    keys
      .map(
        (key) => `<tr><td>${MONEY_LABEL[key]}</td><td class="${tone}">${ledger.today[key] > 0 ? sign + money(ledger.today[key]) : '—'}</td>
          <td class="dim">${ledger.yesterday[key] > 0 ? sign + money(ledger.yesterday[key]) : '—'}</td></tr>`,
      )
      .join('')
  const chart = (values: readonly number[], cls: string): string =>
    values.length > 1
      ? `<svg class="spark ${cls}" viewBox="0 0 260 46" preserveAspectRatio="none"><path d="${sparkline(values, 260, 46)}"/></svg>`
      : '<p class="hint">Not enough history yet.</p>'
  const net = netOf(ledger.today)
  const netBefore = netOf(ledger.yesterday)
  const served = stats.onTime + stats.late
  return `<section class="card"><header><h3>${icon('coin')} Cash</h3><span class="tag ${ledger.cash < 0 ? 'bad' : 'good'}">${money(ledger.cash)}</span></header>
      ${chart(ledger.history, 'cash')}
      <p class="hint">Hourly balance, last two days.${ledger.cash < 0 ? ` <b class="bad">Overdrawn: the bank forecloses at ${money(-OVERDRAFT_LIMIT)}.</b>` : ''}</p>
    </section>
    <section class="card"><header><h3>Today</h3><span class="tag ${net >= 0 ? 'good' : 'bad'}">${net >= 0 ? '+' : ''}${money(net)}</span></header>
      <table class="ledger"><thead><tr><th></th><th>today</th><th>yesterday</th></tr></thead>
        <tbody>${rows(INCOME_KEYS, '+', 'good')}${rows(COST_KEYS, '−', 'bad')}
        <tr class="total"><td>Net</td><td>${money(net)}</td><td class="dim">${money(netBefore)}</td></tr></tbody></table>
    </section>
    <section class="card"><header><h3>${icon('box')} Throughput</h3><span class="tag dim">boxes per hour</span></header>
      ${chart(stats.throughput, 'flow')}
      <dl class="facts">
        <div><dt>Ships served</dt><dd>${stats.departed}</dd></div>
        <div><dt>On time</dt><dd>${served > 0 ? Math.round((stats.onTime / served) * 100) : 100}%</dd></div>
        <div><dt>Gave up waiting</dt><dd>${stats.diverted}</dd></div>
        <div><dt>Boxes landed</dt><dd>${stats.unloaded.toLocaleString('en-US')}</dd></div>
        <div><dt>Delivered</dt><dd>${stats.delivered.toLocaleString('en-US')}</dd></div>
        <div><dt>Spoiled</dt><dd>${stats.spoiled}</dd></div>
      </dl>
    </section>`
}

/**
 * The outlook: a few branches of the live world run ahead (see forecast.ts).
 * It is drawn from the shell's `Forecast` object, not from the world — the
 * branches are other worlds.
 */
function outlookCard(forecast: Forecast | null): string {
  const head = `<header><h3>${icon('clock')} Outlook</h3><span class="tag dim">next ${forecast ? Math.round(forecast.horizon / HOUR) : 6} hours</span></header>`
  if (!forecast) {
    return `<section class="card">${head}
      <p class="blurb">Run the port ahead from this moment in three alternate futures: the same position and no further orders, but different luck with ships, weather and machinery.</p>
      <button class="btn wide" data-action="forecast">Forecast the next 6 hours</button></section>`
  }
  if (forecast.error) {
    return `<section class="card">${head}<p class="blurb bad">The outlook could not be made: ${esc(forecast.error)}</p>
      <button class="btn wide" data-action="forecast">Try again</button></section>`
  }
  if (!forecast.done) {
    return `<section class="card">${head}${bar(forecast.progress)}
      <p class="hint">Running ${forecast.futures.length || 'the'} futures ahead… ${Math.round(forecast.progress * 100)}%</p></section>`
  }
  const futures = forecast.futures
  const paths = sparklines(futures.map((f) => f.points.map((p) => p.cash)), 260, 46)
  const range = (pick: (f: Future) => number, fmt: (n: number) => string): string => {
    const { low, high } = spread(futures, pick)
    const from = fmt(low)
    const to = fmt(high)
    return from === to ? from : `${from} to ${to}`
  }
  const signed = (n: number): string => `${n >= 0 ? '+' : ''}${moneyShort(n)}`
  const count = (n: number): string => Math.round(n).toLocaleString('en-US')
  const at = futures[0]?.points[0]?.step ?? 0
  return `<section class="card">${head}
      <svg class="spark futures" viewBox="0 0 260 46" preserveAspectRatio="none">${paths.map((d, i) => `<path class="f${i}" d="${d}"/>`).join('')}</svg>
      <dl class="facts two">
        <div><dt>Cash</dt><dd>${range((f) => f.cash, signed)}</dd></div>
        <div><dt>Boxes delivered</dt><dd>${range((f) => f.delivered, count)}</dd></div>
        <div><dt>Ships late</dt><dd>${range((f) => f.late + f.diverted, count)}</dd></div>
        <div><dt>Longest queue</dt><dd>${range((f) => f.peakQueue, count)}</dd></div>
      </dl>
      <p class="hint">${futures.length} runs of luck from ${clockLabel(at)}, with no further orders. Each is a branch of the live world: restored from one snapshot, reseeded, and stepped ahead.</p>
      <button class="btn wide" data-action="forecast">Forecast again</button></section>`
}

function charterTab(harbor: Harbor): string {
  const { sim } = harbor
  const charter = sim.port(Charter)
  const stats = sim.port(Stats)
  const port = sim.port(Port)
  const cash = sim.port(Ledger).cash
  if (port.sandbox) {
    return `<section class="card"><header><h3>${icon('flag')} Sandbox</h3></header>
      <p class="blurb">No charter, no bank manager, and ships that wait for ever. This is exemplar #2's stress port: every berth open, ${stats.arrivals} ships arrived so far.</p>
      <button class="btn wide" ${cmd('SummonShip', {})}>Summon another ship</button></section>`
  }
  const goal = (label: string, have: number, want: number, fmt: (n: number) => string = (n) => n.toLocaleString('en-US')): string =>
    `<label>${label} <span class="${have >= want ? 'good' : ''}">${fmt(Math.min(have, want))} / ${fmt(want)}</span></label>${bar(have / want, have >= want ? 'good' : '')}`
  const cards = MILESTONES.map((m, i) => {
    const state = i < charter.stage ? 'done' : i === charter.stage ? 'now' : 'later'
    const g = m.goals
    const goals =
      state !== 'now'
        ? ''
        : (g.delivered !== undefined ? goal('Boxes delivered', stats.delivered, g.delivered) : '') +
          (g.onTime !== undefined ? goal('Ships cleared on time', stats.onTime, g.onTime) : '') +
          (g.berths !== undefined ? goal('Berths open', sim.openBerths(), g.berths) : '') +
          (g.reputation !== undefined ? goal('Reputation', Math.round(port.reputation), g.reputation) : '') +
          (g.cash !== undefined ? goal('Cash in the bank', Math.max(0, cash), g.cash, moneyShort) : '')
    return `<section class="card milestone ${state}">
        <header><h3>${state === 'done' ? icon('check') : `<i class="step">${i + 1}</i>`} ${m.title}</h3>
          ${m.reward > 0 ? `<span class="tag gold">${moneyShort(m.reward)} grant</span>` : ''}</header>
        <p class="blurb">${m.blurb}</p>${goals}
        <p class="hint">Opens: ${m.unlocks.join(' · ')}</p>
      </section>`
  }).join('')
  const verdict = charter.won
    ? `<section class="card verdict good"><h3>${icon('star')} Hub of the coast</h3><p class="blurb">The charter is complete. The port is yours to run.</p></section>`
    : charter.lost
      ? `<section class="card verdict bad"><h3>${icon('alert')} ${charter.lost === 'bankrupt' ? 'Bankrupt' : 'Licence revoked'}</h3></section>`
      : ''
  return verdict + cards
}

function logTab(harbor: Harbor): string {
  const entries = harbor.sim.port(Log).entries
  if (entries.length === 0) return '<section class="card"><p class="blurb">Nothing to report.</p></section>'
  const now = harbor.sim.now()
  let html = ''
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    const age = now - entry.step
    html += `<li class="${entry.tone}"><time>${age < HOUR * 24 ? clockLabel(entry.step) : `day ${dayOf(entry.step)}`}</time><span>${esc(entry.text)}</span></li>`
  }
  return `<section class="card"><header><h3>${icon('book')} Harbour master's log</h3></header><ol class="log">${html}</ol></section>`
}
