/**
 * Balance read-out: `npm run balance` plays the career with the deputy
 * harbour master (and once with nobody at the helm) and prints a day-by-day
 * table. Not a test — a tool for tuning src/sim/data.ts.
 */
import { it } from 'vitest'
import {
  Charter, DAY, Gate, HOUR, Labor, Ledger, MILESTONES, MIN, Port, Stats, createHarbor, runDeputy, dayOf,
  type Harbor,
} from '../src/index.js'

function row(h: Harbor): string {
  const s = h.port(Stats)
  const l = h.port(Ledger)
  const y = l.yesterday
  const income = y.fees + y.dues + y.charters + y.grants
  const costs = y.wages + y.upkeep + y.repairs + y.penalties + y.interest
  const open = h.sim.openBerths()
  const pad = (v: string | number, n: number) => String(v).padStart(n)
  return [
    pad(dayOf(h.sim.now()) - 1, 3), pad(h.port(Charter).stage, 2), pad(Math.round(l.cash / 1000) + 'k', 7),
    pad(Math.round(income / 1000) + 'k', 6), pad(Math.round(costs / 1000) + 'k', 6), pad(Math.round(y.capital / 1000) + 'k', 6),
    pad(h.port(Port).reputation.toFixed(0), 4), pad(open, 3), pad(h.craneIds.length, 3), pad(h.port(Labor).hired, 4),
    pad(h.warehouseIds.length, 3), pad(h.port(Gate).lanes.length, 2), pad(s.arrivals, 5), pad(s.onTime, 5), pad(s.late, 4),
    pad(s.diverted, 3), pad(s.delivered, 6), pad(s.spoiled, 4),
  ].join(' ')
}
const HEAD = 'day st    cash income  costs  capex  rep brt crn  wrk shd ln  arr  onTm late div  deliv spld'

function campaign(label: string, seed: number, days: number, deputy: boolean): void {
  const h = createHarbor({ seed })
  console.log(`\n=== ${label} (seed ${seed}) ===\n${HEAD}`)
  const reached: string[] = []
  let stage = 0
  for (let day = 0; day < days; day++) {
    for (let hour = 0; hour < 24; hour++) {
      if (deputy) for (let k = 0; k < 4; k++) { runDeputy(h, 2); h.run(15 * MIN, 5 * MIN) }
      else h.run(HOUR, 5 * MIN)
      const now = h.port(Charter).stage
      if (now !== stage) { reached.push(`${MILESTONES[now - 1]!.title}: day ${dayOf(h.sim.now())} ${Math.floor((h.sim.now() % DAY) / HOUR)}h`); stage = now }
    }
    if (day < 12 || day % 3 === 2) console.log(row(h))
    if (h.port(Charter).lost !== '') { console.log(`LOST: ${h.port(Charter).lost} on day ${day + 1}`); break }
    if (h.port(Charter).won) { console.log(row(h)); console.log(`WON on day ${day + 1}`); break }
  }
  console.log(reached.join(' | ') || 'no milestone reached')
}

it('balance', () => {
  const seeds = (process.env.SEEDS ?? '1,2').split(',').map(Number)
  const days = Number(process.env.DAYS ?? 40)
  for (const seed of seeds) campaign('deputy', seed, days, true)
  campaign('nobody at the helm', seeds[0]!, 6, false)
}, 600_000)
