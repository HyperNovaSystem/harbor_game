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
// hands. Setting innerHTML each time loses the click on the button under the
// pointer (a quarter of clicks at 64×, measured) and the focus on every
// repaint. `paint` patches the DOM that is there and `watchPresses` holds it
// back while a button is held down; both are @domecs/dom's now (engine H-7),
// moved there from this file.
export { paint, watchPresses } from '@domecs/dom'

/** A quick shake of the head, for a control that has just been refused. */
export function shake(node: HTMLElement): void {
  // An animation rather than a class: `paint` owns the classes of what it painted.
  if (typeof node.animate !== 'function' || node.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  node.animate(
    [0, -4, 4, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
    { duration: 320, easing: 'ease-out' },
  )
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
