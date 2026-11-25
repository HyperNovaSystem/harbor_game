/** Small DOM helpers for the shell. Nothing here knows about the game. */

export function must<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`harbor: the page has no #${id}`)
  return el as T
}

/** `el('div', 'box k1', { title: 'x' })` */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  attrs: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  return node
}

// ── Painting ────────────────────────────────────────────────────────────────
//
// Panels are rebuilt as strings several times a second, under the player's
// hands. Setting innerHTML each time would be simpler and is wrong three ways:
// the button under the pointer is destroyed between press and release, so the
// click never fires (a quarter of clicks at 64×, measured); a focused control
// loses the focus, so the keyboard is useless while the clock runs; and :hover
// and transitions restart. So `paint` patches the DOM that is there, and
// `watchPresses` holds even that back while a button is held down.

const painted = new WeakMap<Element, string>()
/** The element the primary button went down on, until it comes back up. */
let pressed: Element | null = null
/** Markup asked for during that press, by the element it is waiting for. */
const held = new Map<Element, string>()

/**
 * Make an element's content match the markup, keeping every node that is
 * already right. Nothing is touched when the markup is the same as last time,
 * and nothing while a press is under way inside the element (see
 * `watchPresses`). True when the DOM was changed.
 */
export function paint(target: Element, html: string): boolean {
  if (painted.get(target) === html) {
    held.delete(target)
    return false
  }
  if (pressed !== null && target.contains(pressed)) {
    held.set(target, html)
    return false
  }
  painted.set(target, html)
  const want = target.ownerDocument.createElement('template')
  want.innerHTML = html
  morph(target, want.content)
  return true
}

/**
 * Keep `paint` off whatever the player is pressing. What was under the pointer
 * when the button went down is still there, unchanged, when it comes up: the
 * click lands, and lands on what was aimed at rather than on what a list has
 * since moved into its place. Markup asked for meanwhile is painted once the
 * click has been dealt with. Returns a function that stops watching.
 */
export function watchPresses(root: Document): () => void {
  const down = (ev: Event): void => {
    if ((ev as PointerEvent).button > 0) return // only the primary button ends in a click
    pressed = ev.target instanceof Element ? ev.target : null
  }
  const release = (): void => {
    pressed = null
    const waiting = [...held]
    held.clear()
    for (const [target, html] of waiting) paint(target, html)
  }
  // The click that ends a press is dispatched after pointerup, in the same task, and reaches the
  // window last: by then every handler has read what was pressed, and the page can catch up
  // before the next frame. The timer is for a press that ends without a click.
  const up = (): void => void setTimeout(release, 0)
  const view = root.defaultView
  root.addEventListener('pointerdown', down, true)
  root.addEventListener('pointerup', up, true)
  root.addEventListener('pointercancel', up, true)
  view?.addEventListener('click', release)
  view?.addEventListener('blur', up)
  return () => {
    root.removeEventListener('pointerdown', down, true)
    root.removeEventListener('pointerup', up, true)
    root.removeEventListener('pointercancel', up, true)
    view?.removeEventListener('click', release)
    view?.removeEventListener('blur', up)
    release()
  }
}

/** A quick shake of the head, for a control that has just been refused. */
export function shake(node: HTMLElement): void {
  // An animation rather than a class: `paint` owns the classes of what it painted.
  if (typeof node.animate !== 'function' || node.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  node.animate(
    [0, -4, 4, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
    { duration: 320, easing: 'ease-out' },
  )
}

/** Bring `live`'s children into line with `want`'s, position by position, reusing what matches. */
function morph(live: Node, want: Node): void {
  let have = live.firstChild
  let next = want.firstChild
  while (next !== null) {
    const after = next.nextSibling
    if (have !== null && have.nodeType === next.nodeType && have.nodeName === next.nodeName) {
      if (have.nodeType === 1 /* an element */) {
        attributes(have as Element, next as Element)
        morph(have, next)
      } else if (have.nodeValue !== next.nodeValue) {
        have.nodeValue = next.nodeValue
      }
      have = have.nextSibling
    } else {
      live.insertBefore(next, have) // a different kind of node belongs here: take the wanted one whole
    }
    next = after
  }
  while (have !== null) {
    const gone = have
    have = have.nextSibling
    live.removeChild(gone)
  }
}

function attributes(live: Element, want: Element): void {
  for (const name of live.getAttributeNames()) {
    if (!want.hasAttribute(name)) live.removeAttribute(name)
  }
  for (const name of want.getAttributeNames()) {
    const value = want.getAttribute(name)!
    if (live.getAttribute(name) !== value) live.setAttribute(name, value)
  }
}

/** Set text without touching the DOM when it is already right. */
export function text(target: Element, value: string): void {
  if (target.textContent !== value) target.textContent = value
}

export function setClass(target: Element, name: string, on: boolean): void {
  if (target.classList.contains(name) !== on) target.classList.toggle(name, on)
}

export function setData(target: HTMLElement, key: string, value: string): void {
  if (target.dataset[key] !== value) target.dataset[key] = value
}

export function setVar(target: HTMLElement, name: string, value: string): void {
  if (target.style.getPropertyValue(name) !== value) target.style.setProperty(name, value)
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (value: string): string => value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch)

export const money = (n: number): string => {
  const rounded = Math.round(n)
  return `${rounded < 0 ? '−' : ''}$${Math.abs(rounded).toLocaleString('en-US')}`
}

/** "$182k", "$1.24M" — for tight spaces. */
export const moneyShort = (n: number): string => {
  const abs = Math.abs(n)
  const sign = n < 0 ? '−' : ''
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`
  if (abs >= 10_000) return `${sign}$${Math.round(abs / 1000)}k`
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`
}

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
/** Smooth start and stop. */
export const ease = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

/** A command attached to a button: `<button ${cmd('BuyCrane', { berth: 2 })}>`. */
export function cmd(type: string, payload: Record<string, unknown> = {}): string {
  return `data-cmd="${esc(JSON.stringify({ type, payload }))}"`
}

/** One path per series, all drawn to the same scale, in a `w`×`h` box. */
export function sparklines(series: ReadonlyArray<readonly number[]>, w: number, h: number): string[] {
  let lo = Infinity
  let hi = -Infinity
  for (const values of series) {
    for (const v of values) {
      lo = Math.min(lo, v)
      hi = Math.max(hi, v)
    }
  }
  const span = hi - lo || 1
  return series.map((values) => {
    if (values.length < 2) return ''
    const step = w / (values.length - 1)
    return values
      .map((v, i) => `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${(h - 2 - ((v - lo) / span) * (h - 4)).toFixed(1)}`)
      .join(' ')
  })
}

/** A sparkline path over `values`, in a `w`×`h` box. */
export function sparkline(values: readonly number[], w: number, h: number): string {
  if (values.length < 2) return ''
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  const span = hi - lo || 1
  const step = w / (values.length - 1)
  return values
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${(h - 2 - ((v - lo) / span) * (h - 4)).toFixed(1)}`)
    .join(' ')
}
