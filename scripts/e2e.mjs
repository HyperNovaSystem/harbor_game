// End-to-end check of the built game in headless Chromium: `npm run e2e`.
//
// Serves dist/ with `vite preview`, plays through the interface as a person
// would — buttons, refusals, berth promises, hotkeys, tooltips, the outlook,
// save and reload, the deputy, a new game — and exits non-zero if any check
// fails or the page logs an error.
//
// Needs a Chromium that playwright-core can find (`npx playwright-core install
// chromium`), or CHROMIUM_PATH pointing at one. `--shots <dir>` keeps
// screenshots of each stage.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const PORT = Number(process.env.E2E_PORT ?? 4174)
const URL = `http://127.0.0.1:${PORT}/`
const shotsAt = process.argv.indexOf('--shots')
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null
if (shots) mkdirSync(shots, { recursive: true })

// Anything already answering on the port would be tested in place of this build.
if (await fetch(URL).then(() => true, () => false)) {
  throw new Error(`Something is already serving ${URL}: stop it, or set E2E_PORT.`)
}
// vite itself, not through npx: killing npx would leave its vite child serving the port.
// (globalThis.URL, because URL in this file is the page's address.)
const vite = fileURLToPath(new globalThis.URL('../node_modules/vite/bin/vite.js', import.meta.url))
const server = spawn(process.execPath, [vite, 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  stdio: 'ignore',
})
let exited = null
server.on('exit', (code) => {
  exited = code
})
const stop = () => server.kill()
process.on('exit', stop)
for (let i = 0; ; i++) {
  if (exited !== null) throw new Error(`vite preview exited (${exited}) before it was up — run "npm run build" first`)
  try {
    if ((await fetch(URL)).ok) break
  } catch {
    // not up yet
  }
  if (i > 60) throw new Error(`vite preview did not come up on ${URL} — run "npm run build" first`)
  await new Promise((resolve) => setTimeout(resolve, 250))
}

const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
})
const page = await (await browser.newContext({ viewport: { width: 1600, height: 960 } })).newPage()
const problems = []
page.on('console', (m) => {
  if (m.type() === 'error') problems.push(`console: ${m.text()}`)
})
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}
const shot = async (name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` })
}
/** What the test needs to know about the port, read through the handle the game leaves on window. */
const state = () =>
  page.evaluate(() => {
    const h = window.harbor
    const type = (name) => h.world.lookupComponent(name)
    const port = (name) => h.world.getComponent(h.portId, type(name))
    return {
      now: h.sim.now(),
      scale: h.world.time.scale,
      cash: port('Ledger').cash,
      hired: port('Labor').hired,
      cranes: h.craneIds.length,
      open: h.sim.openBerths(),
      focus: h.world.getResource(h.world.lookupResource('Focus')),
      ships: h.shipIds.map((id) => {
        const s = h.world.getComponent(id, type('Ship'))
        return { id, state: s.state, pin: s.pin }
      }),
      tab: document.querySelector('#tabs .on')?.dataset.tab,
      modal: !document.getElementById('modal').hidden,
      toasts: [...document.querySelectorAll('.toast span')].map((n) => n.textContent),
    }
  })
/** Advance the port without waiting for wall-clock time. */
const run = (minutes) => page.evaluate((m) => window.harbor.runMinutes(m), minutes)
const dismiss = () =>
  page.evaluate(() => {
    document.getElementById('modal').hidden = true
  })
/** Back to the Port tab, wherever the game has got to. */
const onPortTab = async () => {
  await dismiss()
  if ((await state()).tab !== 'port') await page.click('[data-tab="port"]')
}

// A new browser context has no storage, so this is a first visit.
await page.goto(URL, { waitUntil: 'load' })
await page.waitForTimeout(500)

// First run.
let s = await state()
check('first run opens the how-to-play sheet', s.modal && !s.toasts.some((t) => /Welcome back/.test(t)))
await shot('01-help')
await page.click('#modal [data-action="close"]')
check('the sheet closes', !(await state()).modal)
check('a new career starts with ships in the roads', s.ships.length >= 2)

// Buying and refusing.
await page.click('[data-tab="port"]')
const hired = (await state()).hired
await page.click('#panel button:has-text("+10")')
s = await state()
check('+10 hires ten workers', s.hired === hired + 10, `${hired} -> ${s.hired}`)

await page.click('#quay .berth-tile:nth-child(2)')
s = await state()
check('a quay tile focuses its berth and opens the Berth tab', s.focus.berth === 1 && s.tab === 'berth')
const cranes = s.cranes
const cash = s.cash
await page.click('#panel button:has-text("Buy a Mk I crane")')
s = await state()
check('buying a crane adds one and takes its price', s.cranes === cranes + 1 && s.cash < cash - 50_000)

await page.click('#quay .berth-tile:nth-child(3)')
await page.click('#panel button:has-text("Open this berth")')
check('opening a berth works', (await state()).open === 3)
let refused = false
for (let i = 0; i < 6 && !refused; i++) {
  const buy = page.locator('#panel button:has-text("Buy a Mk I crane")')
  if ((await buy.count()) === 0) break
  await buy.click()
  await page.waitForTimeout(80)
  refused = (await state()).toasts.some((t) => /Not enough cash/.test(t))
}
check('a purchase the port cannot afford is refused, with the reason', refused, (await state()).toasts.at(-1))
await shot('02-refused')

// A promise to a waiting ship.
for (let i = 0; i < 150; i++) {
  if ((await page.locator('#roadstead .ship-row[data-state="anchored"]').count()) > 0) break
  await run(2)
  await page.waitForTimeout(50)
}
await dismiss()
const row = page.locator('#roadstead .ship-row[data-state="anchored"]').first()
check('a waiting ship is listed in the roadstead', (await row.count()) > 0)
if ((await row.count()) > 0) {
  const id = Number(await row.getAttribute('data-entity'))
  await page.evaluate(() => window.harbor.issue('SetSpeed', { scale: 0 }))
  await row.click()
  await page.waitForTimeout(150)
  const chips = row.locator('.acts .chip:not(.danger)')
  check('selecting her shows the berths that can take her', (await chips.count()) >= 2, `${await chips.count()} berths`)
  await chips.nth(1).click()
  await page.waitForTimeout(120)
  const pin = (await state()).ships.find((x) => x.id === id)?.pin
  check('promising a berth pins the ship to it', pin !== null && pin !== undefined)
  await shot('03-promise')
  await page.evaluate(() => window.harbor.issue('SetSpeed', { scale: 1 }))
}

// Hotkeys: taps with no hold time, which is what an automated driver sends.
await page.mouse.click(700, 300)
await page.keyboard.press('Space')
await page.waitForTimeout(150)
check('Space pauses', (await state()).scale === 0)
await page.keyboard.press('Space')
await page.waitForTimeout(150)
check('Space resumes', (await state()).scale === 1)
await page.keyboard.press('Digit3')
await page.waitForTimeout(150)
check('3 sets 16×', (await state()).scale === 16)
await page.keyboard.press('Digit1')
const at = (await state()).focus.berth
await page.keyboard.press('ArrowRight')
await page.waitForTimeout(150)
check('→ looks at the next berth', (await state()).focus.berth === (at + 1) % 8)
await page.keyboard.press('KeyE')
await page.waitForTimeout(150)
check('E opens the Books tab', (await state()).tab === 'books')

// The pipeline strip leads to the tab where each stage is dealt with.
await page.click('#pipeline .pipe-cell:has-text("Sheds")')
check('a pipeline stage opens the tab that deals with it', (await state()).tab === 'port')

// Clicks at the speed of a hand, while the panel repaints under the pointer. (A driver's own
// click has no time between press and release, and would pass whatever the page did.)
const policy = () => page.evaluate(() => window.harbor.port(window.harbor.world.lookupComponent('Port')).policy)
await page.evaluate(() => window.harbor.issue('SetSpeed', { scale: 64 }))
let landed = 0
let tried = 0
for (let i = 0; i < 16 && tried < 10; i++) {
  const [label, id] = tried % 2 === 0 ? ['Quick turns', 'smallest'] : ['First come', 'fifo']
  await onPortTab()
  const box = await page.locator(`#panel button.choice:has(b:text-is("${label}"))`).boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(120)
  await page.mouse.up()
  await page.waitForTimeout(40)
  if ((await state()).modal) continue // a milestone sheet came up under the pointer: not a fair try
  tried++
  if ((await policy()) === id) landed++
}
check('clicks land while the panel repaints at 64×', tried === 10 && landed === tried, `${landed} of ${tried}`)

// The keyboard: a focused button keeps the focus through those repaints, and Enter presses it.
await onPortTab()
await page.locator('#panel button.choice:has(b:text-is("Big ships"))').focus()
await page.evaluate(() => {
  window.focused = document.activeElement
})
await page.waitForTimeout(700)
check(
  'a focused button keeps the focus while the panel repaints',
  await page.evaluate(() => window.focused.isConnected && document.activeElement === window.focused),
)
await page.keyboard.press('Enter')
await page.waitForTimeout(80)
check(
  'Enter presses it, and the focus stays for the next key',
  (await policy()) === 'largest' && (await page.evaluate(() => document.activeElement === window.focused)),
)
await page.evaluate(() => {
  window.focused.blur()
  window.harbor.issue('SetSpeed', { scale: 1 })
})

// The outlook.
await dismiss()
await page.click('[data-tab="books"]')
await page.click('#panel [data-action="forecast"]')
let forecast = false
for (let i = 0; i < 120 && !forecast; i++) {
  await page.waitForTimeout(250)
  forecast = await page.evaluate(() => /Forecast again/.test(document.getElementById('panel').textContent))
}
const lines = await page.locator('#panel .spark.futures path').count()
check('the outlook runs three futures ahead and draws them', forecast && lines === 3, `${lines} futures`)
await shot('04-outlook')
await page.keyboard.press('ArrowLeft')
await page.keyboard.press('KeyQ')

// The stage.
await page.evaluate(() => window.harbor.issue('FocusBerth', { index: 0 }))
await page.waitForTimeout(300)
const crane = page.locator('#stage .crane .crane-art .machinery').first()
if ((await crane.count()) > 0) {
  await crane.hover({ force: true })
  await page.waitForTimeout(150)
  const tip = await page.evaluate(() => {
    const t = document.querySelector('#stage .tip')
    return t.hidden ? '' : t.textContent
  })
  check('hovering a crane shows its tip', /Crane \d/.test(tip))
  await crane.click({ force: true })
  await page.waitForTimeout(150)
  check('clicking a crane selects it', (await state()).focus.selected !== null)
}
const drawn = await page.evaluate(() => ({
  // every staged entity has one node; the berth's own (its painted ground) is not selectable
  nodes: document.querySelectorAll('#stage [data-entity], #stage .berth-ground').length,
  staged: Number(/(\d+) on stage/.exec(document.getElementById('status-sim').textContent)?.[1] ?? -1),
}))
check('the stage draws exactly the entities tagged for it', drawn.nodes === drawn.staged, JSON.stringify(drawn))
await shot('05-stage')

// Save, reload, restored.
await run(45)
await dismiss()
const before = await state()
await page.keyboard.press('Escape')
await page.click('[data-action="save"]')
await page.waitForTimeout(150)
check('Save reports success', (await state()).toasts.some((t) => /Port saved/.test(t)))
// An outlook is of the port it was made from: loading another drops it.
const panelText = () => page.evaluate(() => document.getElementById('panel').textContent)
await page.click('[data-tab="books"]')
await page.click('[data-action="forecast"]')
await page.waitForFunction(() => /Forecast again/.test(document.getElementById('panel').textContent), null, { timeout: 30_000 })
await page.click('[data-action="load"]')
await page.waitForTimeout(150)
check('a load drops the outlook made of the port before it', /Forecast the next 6 hours/.test(await panelText()))
await page.reload({ waitUntil: 'load' })
await page.waitForTimeout(600)
const after = await state()
check(
  'a reload restores the port where it was',
  Math.abs(after.now - before.now) < 60 * (await page.evaluate(() => window.harbor.MIN)) && after.cranes === before.cranes && after.open === before.open,
  `step ${before.now} -> ${after.now}`,
)
check('…and says so', after.toasts.some((t) => /Welcome back/.test(t)))
check('the how-to-play sheet does not come back', !after.modal)

// A player of the 0.1 build (on Pages before this one) comes back with its
// autosave: a plain snapshot under the same key, with no format. Plant one
// after the shell's own save on the way out, and reload.
await page.evaluate(() => {
  const legacy = JSON.stringify({ ...window.harbor.world.snapshot(), version: 3, meta: { savedAt: 1 } })
  const plant = () => localStorage.setItem('harbor-authority:autosave', legacy)
  document.addEventListener('visibilitychange', plant)
  window.addEventListener('pagehide', plant)
})
await page.reload({ waitUntil: 'load' })
await page.waitForTimeout(600)
const upgraded = await state()
check(
  'a 0.1 autosave is refused at boot, saying why, and a new port opens',
  upgraded.toasts.some((t) => /early version of Harbor Authority/.test(t)) && upgraded.now < before.now,
  `step ${upgraded.now}; ${upgraded.toasts.join(' | ')}`,
)

// The deputy.
await page.click('[data-action="deputy"]')
await page.evaluate(() => window.harbor.issue('SetSpeed', { scale: 16 }))
await page.waitForTimeout(4000)
check('the deputy takes the con and acts', (await state()).toasts.some((t) => /[Dd]eputy/.test(t)))
await shot('06-deputy')

// A new port. Pause first: at 16× with the deputy a milestone sheet can open
// at any moment, over the button about to be clicked.
await page.evaluate(() => window.harbor.issue('SetSpeed', { scale: 0 }))
await dismiss()
await page.click('[data-action="new"]')
await page.waitForTimeout(150)
await page.click('#modal [data-action="new-hub"]')
await page.waitForLoadState('load')
await page.waitForTimeout(900)
const hub = await page.evaluate(() => ({
  ships: window.harbor.shipIds.length,
  boxes: window.harbor.containerIds.length,
  rows: document.querySelectorAll('#roadstead .ship-row').length,
  nodes: document.querySelectorAll('#stage [data-entity]').length,
}))
check('New → Hub sandbox founds the 20,000-entity port', hub.ships >= 190 && hub.boxes > 15_000, JSON.stringify(hub))
check('…of which the page draws a few hundred', hub.nodes > 40 && hub.nodes < 400 && hub.rows <= 24, JSON.stringify(hub))
await page.evaluate(() => window.harbor.issue('SetSpeed', { scale: 64 }))
await page.waitForTimeout(3000)
await shot('07-hub')
const fast = await page.evaluate(() => ({
  loop: document.getElementById('status-loop').textContent,
  now: window.harbor.sim.now(),
  hour: 60 * window.harbor.MIN,
}))
// Three seconds at 64× is about three port hours; the hub opened at 06:00.
check('it runs at 64× without an engine fault', !/faults/.test(fast.loop) && fast.now > 7 * fast.hour, JSON.stringify(fast))

// The verdict reaches the shell in the same tick as a player's command (the sim emitted it a
// step before). The shell pauses for it without a tick of its own, so the command is still heard;
// at once, so no step of the frame that brings it runs past the closing time on the sheet; and
// again once the tick's commands have run, so a speed sent with the verdict cannot restart it.
const verdict = await page.evaluate(() => {
  const h = window.harbor
  const over = () => h.world.emit(h.world.lookupEvent('GameOver'), { won: false, reason: 'Closed by the e2e' })
  const withVerdict = (type, payload) => {
    over()
    const r = h.act(h.world.lookupEvent(type), payload)
    return { accepted: r.accepted, reason: r.reason ?? '', scale: h.world.time.scale }
  }
  const focus = withVerdict('FocusBerth', { index: 1 })
  const speed = withVerdict('SetSpeed', { scale: 4 })
  h.world.setScale(16)
  const before = h.world.time.fixedTick
  over()
  h.world.step(0.1) // a frame with steps due: 1.6 port seconds at 16×
  const frame = { steps: h.world.time.fixedTick - before, scale: h.world.time.scale }
  return { focus, speed, frame, sheet: document.querySelector('#modal:not([hidden]) h2')?.textContent ?? '' }
})
check(
  'a command in the tick the game ends is still heard, and the port pauses',
  verdict.focus.accepted && verdict.focus.scale === 0 && /Closed by the e2e/.test(verdict.sheet),
  JSON.stringify(verdict),
)
check(
  '…and a speed sent in that tick does not start the clock behind the sheet',
  verdict.speed.accepted && verdict.speed.scale === 0,
  JSON.stringify(verdict.speed),
)
check(
  '…and no step of the frame that brings the verdict runs past it',
  verdict.frame.steps === 0 && verdict.frame.scale === 0,
  JSON.stringify(verdict.frame),
)

const passed = results.filter(Boolean).length
console.log(`\n${passed}/${results.length} checks passed`)
if (problems.length) console.log(`page errors:\n${problems.slice(0, 15).join('\n')}`)
await browser.close()
stop()
process.exit(passed === results.length && problems.length === 0 ? 0 : 1)
