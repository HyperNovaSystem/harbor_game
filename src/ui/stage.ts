/**
 * The stage: the focused berth as a diorama.
 *
 * Every element here is a `@domecs/dom` view over entities that carry the
 * transient `OnStage` tag — a few hundred of the port's thousands. Things
 * that move (ships, cranes, carriers) are redrawn every frame from schedules
 * the sim already stores (`since`, `until`, `t0`, `doneAt`), interpolated with
 * the fixed-step remainder (`world.time.alpha`), so motion is smooth at 60 Hz
 * although the port only ticks at 15. Containers are change-gated: a box is
 * touched only when it changes hands.
 *
 * A container belongs *to* something — a ship's deck, a crane's spreader, a
 * carrier's bed, by its state — and should ride along with it. The engine's
 * nested views (`ViewDef.parent`) hang a view's elements in *one* other view,
 * so the box view re-parents its element itself (see `place`), which also
 * keeps the element, and its landing animation, from one holder to the next.
 *
 * Mounted elements carry `data-entity` (`@domecs/dom`); the pointer handlers
 * read it back with `entityOf`.
 */
import type { Entity } from '@domecs/core'
import { defineView, entityOf, type ViewDef } from '@domecs/dom'
import {
  Berth,
  Container,
  Crane,
  Focus,
  OnStage,
  Ship,
  Weather,
  Worker,
  type ContainerData,
  type ShipData,
} from '../sim/components.js'
import { CRANE_TIER_NAME, LINES, WEATHER_LABEL, cargo, shipClass } from '../sim/data.js'
import type { Harbor } from '../sim/harbor.js'
import { spoiled } from '../sim/sim.js'
import { MIN, hourOfDay, spanLabel } from '../sim/time.js'
import { el, esc, setClass, setData, setVar } from './dom.js'
import {
  BOOM_Y,
  DEPTH_DX,
  DEPTH_DY,
  DROP_X,
  QUAY_TOP,
  STAGE_H,
  STAGE_W,
  carrierPose,
  cranePose,
  deckSlot,
  houseLeft,
  shipLeft,
  shipOffset,
  skyAt,
  yardSlot,
  yardWidth,
} from './layout.js'
import { backdropSvg, carrierSvg, craneSvg, shipSvg, workerSvg } from './sprites.js'

export interface Stage {
  readonly slots: Record<string, HTMLElement>
  readonly views: ViewDef[]
  /** Once per rendered frame: sky, weather, and boxes whose holder was not drawn yet. */
  frame(): void
}

interface Parts {
  root: HTMLElement
  deck?: HTMLElement
  spreader?: HTMLElement
  bed?: HTMLElement
  lights?: HTMLElement
}

const px = (n: number): string => `${Math.round(n * 10) / 10}px`
const translate = (x: number, y: number): string => `translate(${px(x)},${px(y)})`

export function createStage(
  harbor: Harbor,
  root: HTMLElement,
  hooks: { select(id: Entity | null): void },
): Stage {
  const { world, sim } = harbor

  // ── Fixed scenery ─────────────────────────────────────────────────────────
  root.style.width = `${STAGE_W}px`
  root.style.height = `${STAGE_H}px`
  root.innerHTML = `
    <div class="sky"></div>
    <div class="stars"></div>
    <div class="sun"></div>
    <div class="clouds"><i></i><i></i><i></i><i></i><i></i></div>
    <div class="gulls"><i></i><i></i><i></i></div>
    <div class="backdrop">${backdropSvg()}</div>
    <div class="sea sea-far"></div>
    <div class="coaster"></div>
    <div class="buoy"></div>
    <div class="layer" data-layer="ships"></div>
    <div class="sea sea-near"></div>
    <div class="quay-wall"><i></i><i></i><i></i><i></i></div>
    <div class="quay-deck"></div>
    <div class="apron"></div>
    <div class="layer" data-layer="berth"></div>
    <div class="layer" data-layer="yard"></div>
    <div class="layer" data-layer="cranes"></div>
    <div class="layer" data-layer="people"></div>
    <div class="night"></div>
    <div class="lights">
      <div class="moon"></div>
      <div class="lamp-glow" style="left:860px"></div><div class="lamp-glow" style="left:1076px"></div>
      <div class="shed-lights"></div>
      <div class="flood" data-depth="0"></div><div class="flood" data-depth="1"></div>
      <div class="flood" data-depth="2"></div><div class="flood" data-depth="3"></div>
      <div class="layer" data-layer="ship-lights"></div>
    </div>
    <div class="rain"></div>
    <div class="fog"></div>
    <div class="flash"></div>
    <div class="layer boxes-limbo" data-layer="boxes"></div>
    <div class="tip" hidden></div>`
  const layer = (name: string): HTMLElement => root.querySelector<HTMLElement>(`[data-layer="${name}"]`)!
  const slots = {
    ships: layer('ships'),
    berth: layer('berth'),
    cranes: layer('cranes'),
    people: layer('people'),
    boxes: layer('boxes'),
  }
  const yardLayer = layer('yard')
  const shipLights = layer('ship-lights')
  const tip = root.querySelector<HTMLElement>('.tip')!
  // The same artwork again, of which the stylesheet shows only what glows at night.
  root.querySelector<HTMLElement>('.shed-lights')!.innerHTML = backdropSvg()

  const parts = new Map<Entity, Parts>()
  const boxEls = new Map<Entity, HTMLElement>()
  /** Boxes whose holder had no element yet; retried next frame. */
  const orphans = new Set<Entity>()

  /** Steps, with the fraction of the step in progress (the engine's `alpha`): what a frame should draw. */
  const drawTime = (): number => sim.now() + world.time.alpha

  // Which crane stands where along the quay (0 = nearest), rebuilt once per tick.
  let depthTick = -1
  const depths = new Map<Entity, number>()
  const depthOf = (craneId: Entity): number => {
    if (depthTick !== world.time.tick) {
      depthTick = world.time.tick
      depths.clear()
      const here = sim.berthAt(world.getResource(Focus)!.berth)?.id
      let k = 0
      for (const e of sim.cranes.entities) if (e.Crane.berth === here) depths.set(e.id, k++)
      setData(root, 'cranes', String(k))
    }
    return depths.get(craneId) ?? 0
  }
  /** A ship rides higher as she empties. */
  const rise = (ship: ShipData): number => (1 - (ship.hold.length + ship.inFlight) / Math.max(1, ship.total)) * 7

  // ── Views ─────────────────────────────────────────────────────────────────
  const shipView = defineView({
    slot: 'ships',
    query: [OnStage, Ship] as const,
    changedOn: { mode: 'legacy' },
    create(e) {
      const ship = e.Ship
      const line = LINES[ship.line % LINES.length]!
      const node = el('div', 'ship')
      setVar(node, '--hull', line.hull)
      setVar(node, '--trim', line.trim)
      setVar(node, '--funnel-x', px(houseLeft(ship.klass) + 29))
      node.innerHTML = `<div class="ship-body">${shipSvg(ship.klass, ship.name)}<div class="deck"></div>
        <div class="smoke"><i></i><i></i><i></i></div></div>`
      const lights = el('div', 'ship-light')
      lights.innerHTML = `<div class="ship-body">${shipSvg(ship.klass, ship.name)}</div>`
      shipLights.appendChild(lights)
      parts.set(e.id, { root: node, deck: node.querySelector<HTMLElement>('.deck')!, lights })
      return node
    },
    update(node, e) {
      const ship = e.Ship
      const x = shipLeft(ship.klass) + shipOffset(ship.state, ship.since, ship.until, drawTime())
      const transform = translate(x, -rise(ship))
      if (node.style.transform !== transform) {
        node.style.transform = transform
        const lights = parts.get(e.id)?.lights
        if (lights) lights.style.transform = transform
      }
      setData(node, 'state', ship.state)
    },
    destroy(_node, e) {
      parts.get(e.id)?.lights?.remove()
      parts.delete(e.id)
    },
  })

  const craneView = defineView({
    slot: 'cranes',
    query: [OnStage, Crane] as const,
    changedOn: { mode: 'legacy' },
    create(e) {
      const node = el('div', 'crane')
      node.innerHTML = `${craneSvg()}<div class="trolley"><div class="cable"></div><div class="spreader"></div></div>
        <div class="crane-tag"></div>`
      parts.set(e.id, { root: node, spreader: node.querySelector<HTMLElement>('.spreader')! })
      return node
    },
    update(node, e) {
      const crane = e.Crane
      const k = depthOf(e.id)
      const dx = k * DEPTH_DX
      const dy = k * DEPTH_DY
      setData(node, 'depth', String(k))
      setData(node, 'state', crane.state)
      setData(node, 'tier', String(crane.tier))
      const at = translate(dx, dy)
      if (node.style.transform !== at) node.style.transform = at

      // The deck slot being worked, in stage space, for the ship alongside.
      let source = { x: DROP_X, y: QUAY_TOP }
      const berth = world.getComponent(crane.berth, Berth)
      const ship = berth?.ship != null ? world.getComponent(berth.ship, Ship) : undefined
      if (ship) {
        const slot = deckSlot(ship.klass, crane.fromSlot)
        source = { x: shipLeft(ship.klass) + slot.x, y: slot.y - rise(ship) }
      }
      const pose = cranePose(crane, drawTime(), source)
      setClass(node, 'boom-up', !pose.boomDown)
      const trolley = node.children[1] as HTMLElement
      // Trolley and hoist are drawn in the crane's own frame, which sits at (dx, dy).
      trolley.style.transform = `translateX(${px(pose.x - dx)})`
      setVar(trolley, '--drop', px(Math.max(0, pose.y - dy - BOOM_Y)))
    },
    destroy(_node, e) {
      parts.delete(e.id)
    },
  })

  const workerView = defineView({
    slot: 'people',
    query: [OnStage, Worker] as const,
    changedOn: { mode: 'legacy' },
    create(e) {
      const node = el('div', 'worker')
      node.innerHTML = `<div class="docker">${workerSvg()}</div><div class="carrier">${carrierSvg()}<div class="bed"></div></div>`
      parts.set(e.id, { root: node, bed: node.querySelector<HTMLElement>('.bed')! })
      return node
    },
    update(node, e) {
      const worker = e.Worker
      setData(node, 'job', worker.job)
      if (worker.job === 'gang') {
        const crane = worker.target !== null ? world.getComponent(worker.target, Crane) : undefined
        const k = worker.target !== null ? depthOf(worker.target) : 0
        const place = crane ? Math.max(0, crane.gang.indexOf(e.id)) : 0
        node.style.transform = translate(594 + k * DEPTH_DX + place * 9, QUAY_TOP - 13 + k * DEPTH_DY)
        node.style.display = ''
        return
      }
      const box = worker.target !== null ? world.getComponent(worker.target, Container) : undefined
      const pickX = box ? yardSlot(box.slot).x - 7 : DROP_X
      const pose = carrierPose(e.id, worker, drawTime(), pickX)
      node.style.display = pose.visible ? '' : 'none'
      node.style.transform = translate(pose.x, pose.y)
      setClass(node, 'homeward', !pose.outbound)
    },
    destroy(_node, e) {
      parts.delete(e.id)
    },
  })

  const berthView = defineView({
    slot: 'berth',
    query: [OnStage, Berth] as const,
    changedOn: { mode: 'explicit', types: [Berth] },
    create() {
      const node = el('div', 'berth-ground')
      node.innerHTML = '<div class="yard-ground"></div><div class="yard-ground back"></div><div class="berth-sign"></div>'
      return node
    },
    update(node, e) {
      const berth = e.Berth
      const width = px(yardWidth(berth.yard.length) + 10)
      for (const ground of node.querySelectorAll<HTMLElement>('.yard-ground')) ground.style.width = width
      const sign = node.querySelector<HTMLElement>('.berth-sign')!
      const label = berth.level > 0 ? `BERTH ${berth.index + 1}` : `BERTH ${berth.index + 1} · NOT BUILT`
      if (sign.textContent !== label) sign.textContent = label
      setData(root, 'level', String(berth.level))
    },
  })

  /** Put a box where its holder is. Returns false when the holder has no element yet. */
  function place(node: HTMLElement, id: Entity, box: ContainerData): boolean {
    let parent: HTMLElement | undefined
    let x = 0
    let y = 0
    switch (box.state) {
      case 'aboard':
      case 'claimed': {
        const ship = world.getComponent(box.holder, Ship)
        parent = parts.get(box.holder)?.deck
        if (ship) ({ x, y } = deckSlot(ship.klass, box.slot))
        break
      }
      case 'lifted':
        parent = parts.get(box.holder)?.spreader
        y = 3
        break
      case 'yard':
        parent = yardLayer
        ;({ x, y } = yardSlot(box.slot))
        break
      case 'hauled':
        parent = parts.get(box.holder)?.bed
        break
      default:
        break
    }
    if (!parent) {
      node.style.display = 'none'
      return box.state === 'stored' || box.state === 'gate'
    }
    const landing = box.state === 'yard' && node.parentElement?.classList.contains('spreader') === true
    const to = translate(x, y)
    if (landing && world.time.scale <= 4) {
      // FLIP: start the box where the spreader let go of it, then let it settle into its stack.
      const from = node.getBoundingClientRect()
      parent.appendChild(node)
      node.style.transition = 'none'
      node.style.transform = to
      const now = node.getBoundingClientRect()
      const zoom = root.getBoundingClientRect().width / STAGE_W || 1
      node.style.transform = translate(x + (from.left - now.left) / zoom, y + (from.top - now.top) / zoom)
      void node.offsetWidth
      node.style.transition = ''
      node.style.transform = to
    } else {
      if (node.parentElement !== parent) parent.appendChild(node)
      if (node.style.transform !== to) node.style.transform = to
    }
    node.style.display = ''
    return true
  }

  const boxView = defineView({
    slot: 'boxes',
    query: [OnStage, Container] as const,
    changedOn: { mode: 'explicit', types: [Container] },
    create(e) {
      const box = e.Container
      const node = el('div', `box k${box.kind}`)
      const line = LINES[box.line % LINES.length]!
      setVar(node, '--c', line.boxes[box.livery % 3]!)
      boxEls.set(e.id, node)
      return node
    },
    update(node, e) {
      if (place(node, e.id, e.Container)) orphans.delete(e.id)
      else orphans.add(e.id)
    },
    destroy(_node, e) {
      boxEls.delete(e.id)
      orphans.delete(e.id)
    },
  })

  // ── Pointer: tips and selection ───────────────────────────────────────────
  const describe = (id: Entity): string => {
    const ship = world.getComponent(id, Ship)
    if (ship) {
      const klass = shipClass(ship.klass)
      const left = ship.laytime - sim.waited(ship)
      return `<b>${esc(ship.name)}</b> · ${klass.name} · ${LINES[ship.line % LINES.length]!.name}<br>
        ${ship.hold.length + ship.inFlight} of ${ship.total} boxes aboard<br>
        ${left >= 0 ? `${spanLabel(left)} of laytime left` : `<span class="bad">${spanLabel(-left)} over laytime</span>`}`
    }
    const crane = world.getComponent(id, Crane)
    if (crane) {
      return `<b>Crane ${crane.index + 1}</b> · ${CRANE_TIER_NAME[crane.tier]}<br>${crane.state} · condition ${Math.round(crane.condition * 100)}%<br>${crane.moves} lifts`
    }
    const box = world.getComponent(id, Container)
    if (box) {
      const kind = cargo(box.kind)
      const now = sim.now()
      const perishing = spoiled(box, now)
        ? '<br><span class="bad">spoiled: the gate will take no fee</span>'
        : box.spoilAt > 0
          ? `<br>spoils in ${spanLabel(box.spoilAt - now)}`
          : ''
      return `<b>${kind.name} box</b> · ${LINES[box.line % LINES.length]!.name}<br>${box.state} for ${spanLabel(now - box.since)} · fee $${kind.fee}${perishing}`
    }
    const worker = world.getComponent(id, Worker)
    if (worker) return worker.job === 'gang' ? '<b>Docker</b><br>crane gang' : '<b>Straddle carrier</b><br>yard to sheds'
    return ''
  }
  root.addEventListener('pointermove', (ev) => {
    const id = entityOf(ev.target)
    const html = id !== undefined ? describe(id) : ''
    if (!html) {
      tip.hidden = true
      return
    }
    tip.innerHTML = html
    tip.hidden = false
    const box = root.getBoundingClientRect()
    const zoom = box.width / STAGE_W || 1
    const x = (ev.clientX - box.left) / zoom
    const y = (ev.clientY - box.top) / zoom
    tip.style.transform = translate(Math.min(x + 14, STAGE_W - 230), Math.max(8, y - 64))
  })
  root.addEventListener('pointerleave', () => {
    tip.hidden = true
  })
  root.addEventListener('click', (ev) => {
    const id = entityOf(ev.target)
    // A box selects what holds it; clicking open water clears the selection.
    const box = id !== undefined ? world.getComponent(id, Container) : undefined
    hooks.select(box ? box.holder : (id ?? null))
  })

  // ── Per frame: sky and weather ────────────────────────────────────────────
  let lastMinute = -1
  let lastWeather = ''
  function frame(): void {
    for (const id of orphans) {
      const node = boxEls.get(id)
      const box = world.getComponent(id, Container)
      if (!node || !box || place(node, id, box)) orphans.delete(id)
    }
    const now = sim.now()
    const minute = Math.floor(now / MIN)
    if (minute !== lastMinute) {
      lastMinute = minute
      const sky = skyAt(hourOfDay(now))
      setVar(root, '--sky-top', sky.top)
      setVar(root, '--sky-bottom', sky.bottom)
      setVar(root, '--night', sky.night.toFixed(3))
      setVar(root, '--sun-x', `${(sky.sun.x * 100).toFixed(1)}%`)
      setVar(root, '--sun-y', `${(8 + sky.sun.y * 62).toFixed(1)}%`)
      setVar(root, '--moon-x', `${(sky.moon.x * 100).toFixed(1)}%`)
      setVar(root, '--moon-y', `${(8 + sky.moon.y * 62).toFixed(1)}%`)
      setClass(root, 'sun-up', sky.sun.up)
      setClass(root, 'moon-up', sky.moon.up)
    }
    const weather = sim.port(Weather).kind
    if (weather !== lastWeather) {
      lastWeather = weather
      setData(root, 'weather', weather)
      root.setAttribute('aria-label', `Berth view, ${WEATHER_LABEL[weather].toLowerCase()} weather`)
    }
    setClass(root, 'paused', world.time.scale === 0)
    setClass(root, 'rushing', world.time.scale > 4)
    const selected = world.getResource(Focus)!.selected
    setData(root, 'selected', selected === null ? '' : String(selected))
  }

  // Selection outline follows the Focus resource without a view of its own.
  let outlined: HTMLElement | null = null
  const frameWithSelection = (): void => {
    frame()
    const selected = world.getResource(Focus)!.selected
    const node = selected !== null ? parts.get(selected)?.root ?? null : null
    if (node !== outlined) {
      outlined?.classList.remove('selected')
      node?.classList.add('selected')
      outlined = node
    }
  }

  return {
    slots,
    views: [berthView, shipView, craneView, workerView, boxView] as ViewDef[],
    frame: frameWithSelection,
  }
}
