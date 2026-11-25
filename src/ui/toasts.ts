/** The toasts at the foot of the screen: brief news of what the port did, and why it refused. */
import type { Entity } from '@domecs/core'
import type { Tone } from '../sim/components.js'
import { esc } from './dom.js'
import { icon } from './sprites.js'

export interface ToastOptions {
  /** At most this many at once: a taller stack would cover the pipeline strip under the quay. */
  max?: number
  /** How long a toast stays up after its last news, in milliseconds. */
  life?: number
  /** What clicking a toast about an entity does. */
  reveal?: (entity: Entity) => void
}

export type Toast = (tone: Tone, message: string, entity?: Entity) => void

const FADE_MS = 500

export function createToasts(container: HTMLElement, options: ToastOptions = {}): Toast {
  const { max = 3, life = 5_500, reveal } = options
  const timers = new WeakMap<Element, Array<ReturnType<typeof setTimeout>>>()
  const keepUp = (node: HTMLElement): void => {
    for (const id of timers.get(node) ?? []) clearTimeout(id)
    timers.set(node, [setTimeout(() => node.classList.add('gone'), life), setTimeout(() => node.remove(), life + FADE_MS)])
  }

  return (tone, message, entity) => {
    // The same news again (the deputy at 64×, a refused button pressed twice) counts up on the
    // toast already showing it, rather than pushing everything else off the stack.
    const key = JSON.stringify([tone, message, entity ?? null])
    const last = container.lastElementChild as HTMLElement | null
    if (last !== null && last.dataset.key === key && !last.classList.contains('gone')) {
      const times = Number(last.dataset.times ?? '1') + 1
      last.dataset.times = String(times)
      let badge = last.querySelector('.times')
      if (badge === null) {
        badge = document.createElement('b')
        badge.className = 'times'
        last.append(badge)
      }
      badge.textContent = `×${times}`
      keepUp(last)
      return
    }

    const node = document.createElement('div')
    node.className = `toast ${tone}`
    node.dataset.key = key
    node.innerHTML = `${icon(tone === 'good' ? 'check' : tone === 'info' ? 'anchor' : 'alert')}<span>${esc(message)}</span>`
    if (entity !== undefined && reveal !== undefined) {
      node.classList.add('link')
      node.addEventListener('click', () => reveal(entity))
    }
    container.append(node)
    while (container.childElementCount > max) container.firstElementChild!.remove()
    keepUp(node)
  }
}
