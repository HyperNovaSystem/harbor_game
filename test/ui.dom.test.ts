// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { validateEventPayload, type Entity } from '@domecs/core'
import { entityOf, mountDOM } from '@domecs/dom'
import {
  Berth,
  Charter,
  Container,
  Focus,
  FocusBerth,
  GANG,
  HOUR,
  LISTED_SHIPS,
  MIN,
  OnStage,
  Port,
  REEFER,
  STAGE_PANAMAX,
  Ship,
  Telemetry,
  createHarbor,
  type Harbor,
  type HarborOptions,
} from '../src/index.js'
import { TABS, offersHint, panelViews, renderPipeline, renderTab } from '../src/ui/panels.js'
import { createStage } from '../src/ui/stage.js'

interface Page {
  h: Harbor
  stage: HTMLElement
  selected: Array<Entity | null>
  frame(): void
  $: (selector: string) => HTMLElement[]
}

function open(options: HarborOptions): Page {
  document.body.innerHTML =
    '<div id="stage"></div><div id="roadstead"></div><div id="offers"></div><div id="quay"></div><div id="hud"></div><div id="status"></div>'
  const byId = (id: string): HTMLElement => document.getElementById(id)!
  const h = createHarbor(options)
  const selected: Array<Entity | null> = []
  const stage = createStage(h, byId('stage'), { select: (id) => selected.push(id) })
  const mounted = mountDOM(h.world, {
    slots: { ...stage.slots, roadstead: byId('roadstead'), offers: byId('offers'), quay: byId('quay'), hud: byId('hud'), status: byId('status') },
    views: [...stage.views, ...panelViews(h)],
  })
  if (!mounted.ok) throw new Error(`mountDOM failed: ${mounted.error.kind}`)
  h.world.signals.tickEnd.subscribe(() => stage.frame())
  h.world.step(0)
  return {
    h,
    stage: byId('stage'),
    selected,
    frame: () => stage.frame(),
    $: (selector) => Array.from(document.querySelectorAll<HTMLElement>(selector)),
  }
}

/** Run until `done` holds, a port minute at a time. */
function until(h: Harbor, done: () => boolean, limit = 600): void {
  for (let i = 0; i < limit && !done(); i++) h.run(MIN)
  expect(done()).toBe(true)
}

describe('the stage', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('draws the focused berth and nothing else', () => {
    const page = open({
      scenario: 'bare', sandbox: true, berths: [1, 1], cranes: [2, 1], workers: 40, warehouses: 2,
      ships: [{ teu: 30 }, { teu: 20 }],
    })
    const { h, $ } = page
    until(h, () => h.shipIds.every((id) => h.world.getComponent(id, Ship)!.state === 'berthed'))
    expect($('#stage .ship')).toHaveLength(1)
    expect($('#stage .crane')).toHaveLength(2)
    const first = h.sim.berthAt(0)!.berth
    const ship = h.world.getComponent(first.ship!, Ship)!
    const drawn = $('#stage .box').length
    expect(drawn).toBeGreaterThan(10)
    expect(drawn).toBeLessThanOrEqual(ship.total)

    h.act(FocusBerth, { index: 1 })
    expect($('#stage .ship')).toHaveLength(1)
    expect($('#stage .crane')).toHaveLength(1)
    expect($('#stage .ship')[0]!.dataset.entity).toBe(String(h.sim.berthAt(1)!.berth.ship))
    expect($('#stage .berth-sign')[0]!.textContent).toBe('BERTH 2')
  })

  it('carries each box inside whatever is holding it', () => {
    const page = open({
      // one carrier for a whole crane: boxes queue in the yard, so every state is on view
      scenario: 'bare', berths: [1], cranes: [1], workers: GANG + 1, warehouses: 1, ships: [{ teu: 14 }],
    })
    const { h, $ } = page
    const holderOf = (id: number): string => {
      const node = $(`#stage .box[data-entity="${id}"]`)[0]
      return node?.parentElement?.className ?? '(not drawn)'
    }
    const seen = new Set<string>()
    for (let i = 0; i < 3 * HOUR && seen.size < 4; i += 3) {
      h.run(3, 3)
      // every box tagged for the stage is drawn, and drawn inside its holder
      for (const id of h.world.listEntities([OnStage, Container])) {
        const box = h.world.getComponent(id, Container)!
        const where = holderOf(id)
        if (box.state === 'aboard' || box.state === 'claimed') expect(where).toBe('deck')
        else if (box.state === 'lifted') expect(where).toBe('spreader')
        else if (box.state === 'yard') expect(where).toBe('layer')
        else if (box.state === 'hauled') expect(where).toBe('bed')
        else continue
        seen.add(box.state === 'claimed' ? 'aboard' : box.state)
      }
    }
    expect([...seen].sort()).toEqual(['aboard', 'hauled', 'lifted', 'yard'])
    // boxes that went to the sheds are no longer drawn at all
    h.run(4 * HOUR)
    expect($('#stage .box')).toHaveLength(0)
  })

  it('keeps a hub of 20,000 entities down to a few hundred nodes', () => {
    const page = open({ scenario: 'hub', seed: 2 })
    const { h, $ } = page
    h.run(40 * MIN, 16)
    expect(h.port(Telemetry).entities).toBeGreaterThan(18_000)
    const nodes = $('#stage [data-entity]').length
    expect(nodes).toBeGreaterThan(40)
    expect(nodes).toBeLessThan(400)
    expect($('#roadstead .ship-row')).toHaveLength(LISTED_SHIPS)
    expect($('#quay .berth-tile')).toHaveLength(8)
    // and the count the status bar shows is the count of tagged entities
    expect($('#status .telemetry')[0]!.textContent).toContain(`${h.port(Telemetry).staged} on stage`)
  })

  it('reports clicks on the stage as selections', () => {
    const page = open({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, ships: [{ teu: 8 }] })
    const { h, $ } = page
    until(h, () => h.world.getComponent(h.shipIds[0]!, Ship)!.state === 'berthed')
    $('#stage .ship')[0]!.click()
    expect(page.selected.at(-1)).toBe(h.shipIds[0])
    // a box selects the thing holding it
    $('#stage .deck .box')[0]!.click()
    expect(page.selected.at(-1)).toBe(h.shipIds[0])
    page.stage.click()
    expect(page.selected.at(-1)).toBeNull()
  })

  it('follows the sky through the day and the weather', () => {
    const page = open({ scenario: 'bare', calm: false })
    const { h, stage } = page
    h.run(MIN)
    expect(stage.dataset.weather).toBe('clear')
    expect(stage.classList.contains('sun-up')).toBe(true)
    const dawn = Number(stage.style.getPropertyValue('--night'))
    expect(dawn).toBeGreaterThan(0) // 06:00: the night is still lifting
    expect(dawn).toBeLessThan(1)
    h.run(6 * HOUR, HOUR) // to noon
    expect(Number(stage.style.getPropertyValue('--night'))).toBe(0)
    h.run(12 * HOUR, HOUR) // to midnight
    expect(Number(stage.style.getPropertyValue('--night'))).toBe(1)
    expect(stage.classList.contains('moon-up')).toBe(true)
    expect(stage.classList.contains('sun-up')).toBe(false)
  })

  it("says in a reefer's tip when it spoils, or that it has", () => {
    const page = open({ scenario: 'bare', berths: [1], cranes: [1], workers: GANG, ships: [{ teu: 8 }] })
    const { h, $ } = page
    until(h, () => h.world.getComponent(h.shipIds[0]!, Ship)!.state === 'berthed')
    const node = $('#stage .deck .box')[0]!
    const box = h.world.getComponent(entityOf(node)!, Container)!
    box.kind = REEFER
    const tip = (): string => {
      node.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      return $('#stage .tip')[0]!.textContent ?? ''
    }
    box.spoilAt = h.sim.now() + 2 * HOUR
    expect(tip()).toMatch(/spoils in 2h 00m/)
    box.spoilAt = h.sim.now() - MIN
    expect(tip()).toMatch(/spoiled/)
    expect(tip()).not.toMatch(/spoils in/)
  })
})

describe('the panels', () => {
  it("put a charter ship's penalty on her Turn away", () => {
    // No crane, so both ships wait at anchor with their rows open to orders.
    const page = open({ scenario: 'bare', berths: [1], cranes: [0], ships: [{ teu: 8 }, { teu: 8, charter: true }] })
    const { h, $ } = page
    const [plain, charter] = h.shipIds
    h.world.getComponent(charter!, Ship)!.charterPenalty = 1_400
    const turnAway = (id: Entity): string => {
      h.world.setResource(Focus, { ...h.world.getResource(Focus)!, selected: id })
      h.run(MIN)
      const row = $('#roadstead .ship-row').find((r) => r.dataset.select === String(id))!
      return row.querySelector('.acts .danger')!.textContent!.trim()
    }
    expect(turnAway(plain!)).toBe('Turn away')
    expect(turnAway(charter!)).toBe('Turn away · −$1,400')
  })

  it('list waiting ships in queue order and berths along the quay', () => {
    const page = open({
      scenario: 'bare', sandbox: true, berths: [1, 2, 0], cranes: [1, 1],
      ships: [{ teu: 30 }, { teu: 12 }, { teu: 70, klass: 1 }, { teu: 20 }],
    })
    const { h, $ } = page
    h.run(MIN)
    const rows = $('#roadstead .ship-row').sort((a, b) => Number(a.style.order) - Number(b.style.order))
    expect(rows.length).toBeGreaterThanOrEqual(2)
    expect(rows.every((row) => row.dataset.state === 'anchored')).toBe(true)
    const tiles = $('#quay .berth-tile')
    expect(tiles.map((t) => t.dataset.state)).toEqual(['reserved', 'reserved', 'closed', 'closed', 'closed', 'closed', 'closed', 'closed'])
    expect(tiles[2]!.textContent).toContain('$') // a closed berth shows what it costs to open
    expect(tiles[0]!.classList.contains('focused')).toBe(true)
  })

  it('keep the top bar in step with the port', () => {
    const page = open({ seed: 4, calm: true })
    const { h, $ } = page
    h.run(MIN)
    const read = (cls: string): string => $(`#hud .${cls} b`)[0]!.textContent ?? ''
    expect(read('clock')).toBe('06:01')
    expect(read('cash')).toMatch(/^\$17\d,\d{3}$/)
    expect(read('rep')).toBe('50 reputation')
    h.run(3 * HOUR)
    expect(read('clock')).toBe('09:01')
    expect($('#hud .clock small')[0]!.textContent).toBe('Day 1')
  })

  it('only ever offer buttons the port understands', () => {
    const scenes: HarborOptions[] = [
      { seed: 3, calm: true },
      { scenario: 'hub', seed: 3 },
      { scenario: 'bare', stage: 2, cash: 5_000_000, berths: [3, 0], cranes: [1], workers: 10, warehouses: 2, lanes: 1 },
    ]
    let buttons = 0
    for (const options of scenes) {
      const page = open(options)
      const { h } = page
      h.run(2 * HOUR, 5 * MIN)
      for (const index of [0, 1]) {
        h.act(FocusBerth, { index })
        for (const tab of TABS) {
          const host = document.createElement('div')
          host.innerHTML = renderTab(h, tab.id)
          document.body.appendChild(host)
        }
      }
      for (const node of page.$('[data-cmd]')) {
        const { type, payload } = JSON.parse(node.dataset.cmd!) as { type: string; payload: unknown }
        const event = h.world.lookupEvent(type)
        expect(event, `unknown command ${type}`).toBeDefined()
        expect(validateEventPayload(event!, payload), `${type} ${node.dataset.cmd}`).toBeNull()
        buttons += 1
      }
    }
    expect(buttons).toBeGreaterThan(60)
  })

  it('sum the port up as a pipeline and flag the stage that is holding it up', () => {
    // A fast crane, a gang and nothing else: no carriers free, no sheds. The yard must fill.
    const page = open({
      scenario: 'bare', berths: [1], cranes: [1], craneTier: 3, workers: GANG, lanes: 1,
      ships: [{ teu: 44 }, { teu: 44 }],
    })
    const { h } = page
    h.run(3 * HOUR)
    const host = document.createElement('div')
    host.innerHTML = renderPipeline(h)
    const cells = Array.from(host.querySelectorAll<HTMLElement>('.pipe-cell'))
    expect(cells.map((c) => c.querySelector('header span')!.textContent)).toEqual([
      'Roadstead', 'Cranes', 'Yards', 'Carriers', 'Sheds', 'Gate',
    ])
    const cell = (title: string): HTMLElement => cells.find((c) => c.querySelector('header span')!.textContent === title)!
    expect(cell('Yards').querySelector('strong')!.textContent).toBe('48 of 48')
    expect(cell('Yards').classList.contains('bad')).toBe(true)
    expect(cell('Cranes').classList.contains('warn')).toBe(true) // held up by the yard
    expect(cell('Cranes').querySelector('strong')!.textContent).toBe('0 of 1')
    expect(cell('Cranes').querySelector('small')!.textContent).toBe('lifting · 1 held up')
    expect(cell('Sheds').classList.contains('bad')).toBe(true) // none built
    // the first ship has sailed and the second is alongside, stuck behind the full yard
    expect(cell('Roadstead').querySelector('strong')!.textContent).toBe('0 waiting')
    expect(h.shipIds).toHaveLength(1)
    // every stage leads to the tab where it can be dealt with
    for (const c of cells) expect(TABS.map((t) => t.id)).toContain(c.dataset.tab)
  })

  it('say whether rush charters are on their way when none is on offer', () => {
    const h = createHarbor({ scenario: 'bare', berths: [1], cranes: [1] })
    expect(offersHint(h)).toBe('Lines offer charters once the harbour licence is won.')
    h.sim.port(Charter).stage = STAGE_PANAMAX
    expect(offersHint(h)).toBe('No charter on offer. Lines send one every 4 to 9 hours.')
    h.sim.port(Port).sandbox = true
    expect(offersHint(h)).toBe('No rush charters in the sandbox.')
  })

  it('show what the focused berth is doing', () => {
    const page = open({ scenario: 'bare', berths: [1, 0], cranes: [1], workers: GANG, ships: [{ teu: 18 }] })
    const { h } = page
    until(h, () => h.world.getComponent(h.shipIds[0]!, Ship)!.state === 'berthed')
    h.run(5 * MIN)
    const name = h.world.getComponent(h.shipIds[0]!, Ship)!.name
    const html = renderTab(h, 'berth')
    expect(html).toContain(name)
    expect(html).toContain('Crane 1')
    expect(html).toContain('Lifting')
    expect(html).toContain('Buy a Mk I crane')
    h.act(FocusBerth, { index: 1 })
    expect(renderTab(h, 'berth')).toContain('Open this berth')
    expect(h.world.getComponent(h.sim.berthAt(1)!.id, Berth)!.level).toBe(0)
    for (const tab of TABS) expect(renderTab(h, tab.id).length).toBeGreaterThan(40)
  })
})
