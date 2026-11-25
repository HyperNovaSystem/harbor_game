// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FocusBerth, MIN, createHarbor, runDeputy } from '../src/index.js'
import { paint, watchPresses } from '../src/ui/dom.js'
import { TABS, renderPipeline, renderTab } from '../src/ui/panels.js'

/** What the markup parses to: the standard `paint` is held to. */
function parsed(html: string): HTMLElement {
  const fresh = document.createElement('div')
  fresh.innerHTML = html
  return fresh
}

function host(): HTMLElement {
  const node = document.createElement('div')
  document.body.append(node)
  return node
}

const press = (target: Element, type: string): void => {
  target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, button: 0 }) as unknown as Event)
}
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('paint', () => {
  let unwatch = (): void => {}
  beforeEach(() => {
    document.body.innerHTML = ''
    unwatch = watchPresses(document)
  })
  afterEach(() => unwatch())

  it('makes an element match the markup, whatever was there', () => {
    // The yardstick first: it has to be able to tell markup apart.
    expect(parsed('<p class="a">x</p>').isEqualNode(parsed('<p class="a">x</p>'))).toBe(true)
    expect(parsed('<p class="a">x</p>').isEqualNode(parsed('<p class="b">x</p>'))).toBe(false)
    expect(parsed('<p class="a">x</p>').isEqualNode(parsed('<p class="a">y</p>'))).toBe(false)
    expect(parsed('<p>x</p>').isEqualNode(parsed('<p>x</p><i></i>'))).toBe(false)

    const node = host()
    const steps = [
      '<p class="a">one</p>',
      '<p class="b" title="t">two</p><button data-x="1">go</button>',
      'bare text <b>then bold</b> then more',
      '<button data-x="2" class="btn">go</button>',
      '<ul><li>1</li><li>2</li><li>3</li></ul><span></span>',
      '<ul><li>2</li><li>3</li></ul>',
      '<svg class="icon" viewBox="0 0 24 24"><path d="M1 2h3"></path></svg><em>x</em>',
      '',
      '<div><div><i style="flex:3"></i></div></div>',
    ]
    for (const html of steps) {
      expect(paint(node, html)).toBe(true)
      expect(node.isEqualNode(parsed(html)), html).toBe(true)
      expect(paint(node, html)).toBe(false) // nothing to do the second time
    }
  })

  it('keeps the elements that are still wanted, and so the focus', () => {
    const node = host()
    const card = (condition: number, cash: string): string =>
      `<section><h3>Crane 1 <span class="tag">${condition}%</span></h3>` +
      `<span class="bar"><i style="width:${condition}%"></i></span>` +
      `<button class="btn" data-cmd='{"type":"ServiceCrane"}'><span>Service</span><em>${cash}</em></button></section>`
    paint(node, card(99, '$3,000'))
    const button = node.querySelector('button')!
    const bar = node.querySelector<HTMLElement>('.bar i')!
    button.focus()
    expect(document.activeElement).toBe(button)

    paint(node, card(42, '$3,000'))
    expect(node.querySelector('button')).toBe(button) // the same element, not a copy
    expect(node.querySelector('.bar i')).toBe(bar) // so its width can animate
    expect(bar.getAttribute('style')).toBe('width:42%')
    expect(node.querySelector('.tag')!.textContent).toBe('42%')
    expect(document.activeElement).toBe(button)

    // Something new above it does not cost the button its place either.
    paint(node, `<p class="hint">Rails full.</p>${card(41, '$3,000')}`)
    expect(node.querySelector('button')).toBe(button)
    expect(document.activeElement).toBe(button)
  })

  it('drops attributes and children that are no longer wanted', () => {
    const node = host()
    paint(node, '<button class="btn poor" title="too dear" disabled>Buy<small>now</small></button><i></i>')
    const button = node.querySelector('button')!
    paint(node, '<button class="btn">Buy</button>')
    expect(node.querySelector('button')).toBe(button)
    expect(button.getAttributeNames()).toEqual(['class'])
    expect(button.className).toBe('btn')
    expect(button.childNodes).toHaveLength(1)
    expect(node.children).toHaveLength(1)
  })

  it('ends where a fresh render would, through a working day of every panel', () => {
    const h = createHarbor({ scenario: 'career', seed: 7 })
    const pipeline = host()
    const tabs = TABS.map((t) => ({ id: t.id, node: host() }))
    const shared = host() // the real panel: one element, whichever tab is showing
    let checked = 0
    for (let i = 0; i < 96; i++) {
      h.run(5 * MIN)
      if (i % 4 === 0) runDeputy(h, 2) // buys, builds and hires, so the panels change shape
      if (i % 6 === 0) h.act(FocusBerth, { index: (i / 6) % 3 })
      for (const tab of tabs) {
        const html = renderTab(h, tab.id)
        paint(tab.node, html)
        expect(tab.node.isEqualNode(parsed(html)), `${tab.id} tab at step ${i}`).toBe(true)
        checked++
      }
      const html = renderTab(h, tabs[i % tabs.length]!.id)
      paint(shared, html)
      expect(shared.isEqualNode(parsed(html)), `shared panel at step ${i}`).toBe(true)
      const strip = renderPipeline(h)
      paint(pipeline, strip)
      expect(pipeline.isEqualNode(parsed(strip)), `pipeline at step ${i}`).toBe(true)
    }
    expect(checked).toBe(96 * TABS.length)
  })

  it('leaves an element alone while a button in it is held down', async () => {
    const node = host()
    const other = host()
    const view = (n: number): string => `<p>${n} idle</p><button data-cmd='{"type":"Hire"}'>+10</button>`
    paint(node, view(1))
    paint(other, view(1))
    const button = node.querySelector('button')!

    press(button, 'pointerdown')
    expect(paint(node, '<p>the button is gone</p>')).toBe(false)
    expect(button.isConnected).toBe(true) // still there to be clicked
    expect(node.querySelector('p')!.textContent).toBe('1 idle')
    expect(paint(other, view(2))).toBe(true) // nothing is held down in this one
    expect(paint(node, view(3))).toBe(false)

    press(button, 'pointerup')
    // The click follows the release in the same task, and still finds the button it pressed…
    expect(button.isConnected).toBe(true)
    expect(node.querySelector('p')!.textContent).toBe('1 idle')
    let seen = ''
    document.addEventListener('click', () => {
      seen = node.querySelector('p')!.textContent! // …as does the page's own click handler,
      paint(node, view(5)) // whose repaint waits its turn like the others
    }, { once: true })
    press(button, 'click')
    expect(seen).toBe('1 idle')
    // Once the click has been everywhere, the page catches up at once: no frame goes by stale.
    expect(node.querySelector('p')!.textContent).toBe('5 idle') // the latest markup asked for
    expect(node.querySelector('button')).toBe(button)

    // …and painting carries on as usual afterwards.
    await nextTask()
    expect(node.querySelector('p')!.textContent).toBe('5 idle')
    expect(paint(node, view(6))).toBe(true)
    expect(node.querySelector('p')!.textContent).toBe('6 idle')
  })

  it('does not hold anything for the right mouse button, or once a press ends without a click', async () => {
    const node = host()
    paint(node, '<button>a</button>')
    const button = node.querySelector('button')!
    button.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 2 }) as unknown as Event)
    expect(paint(node, '<button>b</button>')).toBe(true)

    for (const ending of ['pointercancel', 'pointerup']) {
      press(button, 'pointerdown')
      expect(paint(node, `<button>${ending}</button>`)).toBe(false)
      press(button, ending) // dragged off the button, say: no click comes
      expect(node.textContent).toBe('b')
      await nextTask()
      expect(node.textContent).toBe(ending)
      paint(node, '<button>b</button>')
    }
  })
})
