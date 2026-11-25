// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Entity } from '@domecs/core'
import { createToasts } from '../src/ui/toasts.js'

describe('toasts', () => {
  let box: HTMLElement
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = '<div id="toasts"></div>'
    box = document.getElementById('toasts')!
  })
  afterEach(() => vi.useRealTimers())

  /** What a player reads: each toast's message, and its count when it has one. */
  const shown = (): string[] =>
    Array.from(box.children).map((n) => n.querySelector('span')!.textContent! + (n.querySelector('.times')?.textContent ?? ''))
  const entity = (n: number): Entity => n as unknown as Entity

  it('shows at most three at a time, newest last, so the strip under the quay stays visible', () => {
    const toast = createToasts(box)
    for (const message of ['a', 'b', 'c', 'd', 'e']) toast('info', message)
    expect(shown()).toEqual(['c', 'd', 'e'])
  })

  it('counts a repeated message on the toast already up, and keeps that toast up', () => {
    const toast = createToasts(box)
    toast('info', 'Deputy: lay off idle hands.')
    vi.advanceTimersByTime(4_000)
    toast('info', 'Deputy: lay off idle hands.')
    toast('info', 'Deputy: lay off idle hands.')
    expect(shown()).toEqual(['Deputy: lay off idle hands.×3'])
    vi.advanceTimersByTime(4_000) // eight seconds after the first, four after the last
    expect(box.children).toHaveLength(1)
    expect(box.firstElementChild!.classList.contains('gone')).toBe(false)
    vi.advanceTimersByTime(2_100)
    expect(box.children).toHaveLength(0)
  })

  it('does not fold in a different tone, a fading toast, or one about another entity', () => {
    const revealed: Entity[] = []
    const toast = createToasts(box, { reveal: (e) => revealed.push(e) })
    toast('info', 'x')
    toast('warn', 'x')
    expect(shown()).toEqual(['x', 'x'])

    toast('good', 'Ship sailed.', entity(7))
    toast('good', 'Ship sailed.', entity(8))
    expect(shown()).toEqual(['x', 'Ship sailed.', 'Ship sailed.'])
    ;(box.lastElementChild as HTMLElement).click()
    expect(revealed).toEqual([entity(8)])
    toast('good', 'Ship sailed.', entity(8))
    expect(shown().at(-1)).toBe('Ship sailed.×2')

    box.innerHTML = ''
    toast('info', 'z')
    vi.advanceTimersByTime(5_600) // fading out
    toast('info', 'z')
    expect(shown()).toEqual(['z', 'z'])
    vi.advanceTimersByTime(500)
    expect(shown()).toEqual(['z'])
  })

  it('shows a message as text, never as markup', () => {
    const toast = createToasts(box)
    toast('bad', '<b>Not enough cash</b>')
    expect(shown()).toEqual(['<b>Not enough cash</b>'])
    expect(box.querySelector('span b')).toBeNull()
  })
})
