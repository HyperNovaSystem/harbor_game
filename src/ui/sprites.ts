/**
 * The artwork: everything on stage is inline SVG or CSS, drawn in the stage's
 * own coordinates (see layout.ts). No image files, no fonts, no network.
 */
import { shipClass } from '../sim/data.js'
import {
  BOOM_Y,
  BOW_LEN,
  DECK_Y,
  HOUSE_W,
  QUAY_TOP,
  STAGE_H,
  STAGE_W,
  WATER_Y,
  houseLeft,
  shipLength,
} from './layout.js'

const svg = (w: number, h: number, body: string, cls = ''): string =>
  `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${body}</svg>`

// ── Ship ────────────────────────────────────────────────────────────────────

/** A container ship in profile, bow to the left, drawn from x = 0 to her length. */
export function shipSvg(klass: number, name: string): string {
  const L = shipLength(klass)
  const { bays } = shipClass(klass)
  const hx = houseLeft(klass)
  const d = DECK_Y
  const keel = WATER_Y + 30
  const hull = `M2 ${d - 9} L${BOW_LEN - 14} ${d} L${L} ${d} L${L} ${keel - 14} Q${L - 2} ${keel} ${L - 16} ${keel} L54 ${keel} Q22 ${keel - 4} 2 ${d - 9} Z`
  // Windows: three decks of the house and the bridge.
  let windows = ''
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 5; col++) {
      windows += `<rect x="${hx + 5 + col * 7}" y="${d - 34 + row * 11}" width="4" height="4" rx=".6"/>`
    }
  }
  // Cell guides: faint posts between bays, so an emptied deck still reads as a deck.
  let guides = ''
  for (let bay = 0; bay <= bays; bay += 2) {
    guides += `<line x1="${BOW_LEN + bay * 17 - 0.5}" y1="${d - 6}" x2="${BOW_LEN + bay * 17 - 0.5}" y2="${d}"/>`
  }
  return svg(
    L,
    STAGE_H,
    `<defs>
      <clipPath id="hull-${klass}"><path d="${hull}"/></clipPath>
      <linearGradient id="hullshade-${klass}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/>
        <stop offset="1" stop-color="#000" stop-opacity=".28"/>
      </linearGradient>
    </defs>
    <g class="ship-house">
      <rect class="funnel" x="${hx + 29}" y="${d - 78}" width="11" height="34" rx="2"/>
      <rect class="funnel-band" x="${hx + 29}" y="${d - 70}" width="11" height="7"/>
      <rect class="house" x="${hx}" y="${d - 40}" width="${HOUSE_W}" height="40" rx="1.5"/>
      <rect class="house" x="${hx + 4}" y="${d - 58}" width="${HOUSE_W - 12}" height="18" rx="1.5"/>
      <rect class="bridge" x="${hx - 3}" y="${d - 66}" width="${HOUSE_W - 2}" height="9" rx="1.5"/>
      <rect class="bridge-glass" x="${hx - 1}" y="${d - 64}" width="${HOUSE_W - 6}" height="4" rx="1"/>
      <line class="mast" x1="${hx + 12}" y1="${d - 66}" x2="${hx + 12}" y2="${d - 92}"/>
      <line class="mast" x1="${hx + 6}" y1="${d - 84}" x2="${hx + 18}" y2="${d - 84}"/>
      <g class="windows">${windows}</g>
    </g>
    <g class="ship-hull">
      <path class="hull" d="${hull}"/>
      <g clip-path="url(#hull-${klass})">
        <rect class="boot" x="0" y="${WATER_Y - 6}" width="${L}" height="60"/>
        <rect class="trim" x="0" y="${d + 9}" width="${L}" height="3.5"/>
        <rect x="0" y="${d - 12}" width="${L}" height="${keel - d + 14}" fill="url(#hullshade-${klass})"/>
      </g>
      <path class="hull-line" d="M2 ${d - 9} L${BOW_LEN - 14} ${d} L${L} ${d}"/>
      <text class="ship-name" x="${BOW_LEN + 6}" y="${d + 26}">${name.toUpperCase()}</text>
      <circle class="anchor-hole" cx="26" cy="${d + 12}" r="2.2"/>
      <g class="guides">${guides}</g>
      <line class="mast" x1="14" y1="${d - 6}" x2="14" y2="${d - 30}"/>
    </g>`,
    'ship-art',
  )
}

// ── Crane ───────────────────────────────────────────────────────────────────

const HINGE_X = 574
const GIRDER_Y = BOOM_Y - 12
const APEX = { x: 612, y: 150 }
const SEA_LEG = 584
const LAND_LEG = 664

/**
 * A ship-to-shore gantry crane in profile, in stage coordinates. The boom is
 * its own group so CSS can raise it (class `boom-up` on the crane element).
 */
export function craneSvg(): string {
  // Lattice along the boom.
  let lattice = ''
  for (let x = 96; x < HINGE_X - 8; x += 24) {
    lattice += `<path d="M${x} ${BOOM_Y} L${x + 12} ${GIRDER_Y} L${x + 24} ${BOOM_Y}"/>`
  }
  return svg(
    STAGE_W,
    STAGE_H,
    `<g class="crane-frame">
      <path class="stay" d="M${APEX.x} ${APEX.y} L${LAND_LEG + 36} ${GIRDER_Y}"/>
      <path class="leg" d="M${SEA_LEG} ${QUAY_TOP} L${SEA_LEG} ${GIRDER_Y} M${LAND_LEG} ${QUAY_TOP} L${LAND_LEG} ${GIRDER_Y}"/>
      <path class="beam" d="M${SEA_LEG} 404 L${LAND_LEG} 404 M${SEA_LEG} 330 L${LAND_LEG} 330"/>
      <path class="brace" d="M${SEA_LEG} 330 L${LAND_LEG} ${GIRDER_Y + 2} M${LAND_LEG} 330 L${SEA_LEG} ${GIRDER_Y + 2}"/>
      <path class="leg" d="M${SEA_LEG} ${GIRDER_Y} L${APEX.x} ${APEX.y} L${LAND_LEG} ${GIRDER_Y}"/>
      <rect class="girder" x="${HINGE_X}" y="${GIRDER_Y}" width="${LAND_LEG + 40 - HINGE_X}" height="12" rx="1.5"/>
      <rect class="machinery" x="${LAND_LEG - 26}" y="${GIRDER_Y - 26}" width="56" height="26" rx="2"/>
      <rect class="machinery-glass" x="${LAND_LEG - 20}" y="${GIRDER_Y - 20}" width="18" height="8" rx="1"/>
      <rect class="bogie" x="${SEA_LEG - 9}" y="${QUAY_TOP - 6}" width="18" height="6" rx="2"/>
      <rect class="bogie" x="${LAND_LEG - 9}" y="${QUAY_TOP - 6}" width="18" height="6" rx="2"/>
      <circle class="beacon" cx="${APEX.x}" cy="${APEX.y - 4}" r="3"/>
    </g>
    <g class="crane-boom">
      <path class="stay" d="M${APEX.x} ${APEX.y} L330 ${GIRDER_Y} M${APEX.x} ${APEX.y} L108 ${GIRDER_Y}"/>
      <g class="lattice">${lattice}</g>
      <path class="chord" d="M90 ${GIRDER_Y} L${HINGE_X} ${GIRDER_Y} M90 ${BOOM_Y} L${HINGE_X} ${BOOM_Y} M90 ${GIRDER_Y} L90 ${BOOM_Y}"/>
    </g>`,
    'crane-art',
  )
}

/** A straddle carrier: tall frame on wheels that drives over a box and lifts it. */
export function carrierSvg(): string {
  return svg(
    30,
    24,
    `<path class="carrier-frame" d="M4 20 L4 3 L26 3 L26 20"/>
    <rect class="carrier-cab" x="1" y="0" width="9" height="6" rx="1.5"/>
    <rect class="carrier-glass" x="2.5" y="1.5" width="4" height="3" rx=".6"/>
    <circle class="wheel" cx="4" cy="21" r="2.6"/><circle class="wheel" cx="26" cy="21" r="2.6"/>
    <circle class="beacon" cx="24" cy="2" r="1.4"/>`,
    'carrier-art',
  )
}

/** A docker in a hi-vis vest, five pixels wide. */
export function workerSvg(): string {
  return svg(
    7,
    13,
    `<circle class="hat" cx="3.5" cy="2.2" r="2.2"/><rect class="vest" x="1" y="4.5" width="5" height="5" rx="1"/>
    <rect class="legs" x="1.5" y="9.5" width="1.6" height="3.5"/><rect class="legs" x="3.9" y="9.5" width="1.6" height="3.5"/>`,
    'worker-art',
  )
}

// ── Scenery ─────────────────────────────────────────────────────────────────

/** The fixed backdrop: headland and lighthouse out to sea, sheds and gate ashore. */
export function backdropSvg(): string {
  const shed = (x: number, w: number, h: number, n: number): string => {
    const base = 392
    let panes = ''
    for (let i = 0; i < Math.floor((w - 16) / 14); i++) {
      panes += `<rect x="${x + 10 + i * 14}" y="${base - h + 12}" width="7" height="5" rx="1"/>`
    }
    return `<g class="shed">
      <path class="shed-wall" d="M${x} ${base} L${x} ${base - h + 6} L${x + w / 2} ${base - h - 12} L${x + w} ${base - h + 6} L${x + w} ${base} Z"/>
      <path class="shed-roof" d="M${x - 3} ${base - h + 7} L${x + w / 2} ${base - h - 13} L${x + w + 3} ${base - h + 7}"/>
      <rect class="shed-door" x="${x + w / 2 - 13}" y="${base - 26}" width="26" height="26" rx="1"/>
      <g class="panes">${panes}</g>
      <text class="shed-no" x="${x + w / 2}" y="${base - 32}">${n}</text>
    </g>`
  }
  const lamp = (x: number): string =>
    `<g class="lamp"><line x1="${x}" y1="392" x2="${x}" y2="318"/><line x1="${x - 7}" y1="318" x2="${x + 7}" y2="318"/>
     <circle cx="${x - 7}" cy="320" r="2"/><circle cx="${x + 7}" cy="320" r="2"/>
     <path class="glow" d="M${x - 7} 320 L${x - 40} 392 L${x + 40} 392 L${x + 7} 320 Z"/></g>`
  return svg(
    STAGE_W,
    STAGE_H,
    `<defs>
      <linearGradient id="beam" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#fff6c8" stop-opacity=".85"/><stop offset="1" stop-color="#fff6c8" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <g class="far">
      <path class="hill hill-far" d="M0 ${WATER_Y - 44} Q70 ${WATER_Y - 96} 150 ${WATER_Y - 64} T300 ${WATER_Y - 58} T460 ${WATER_Y - 40} L560 ${WATER_Y - 34} L560 ${WATER_Y} L0 ${WATER_Y} Z"/>
      <path class="hill hill-near" d="M0 ${WATER_Y - 46} Q22 ${WATER_Y - 60} 60 ${WATER_Y - 40} Q120 ${WATER_Y - 20} 190 ${WATER_Y - 12} L240 ${WATER_Y} L0 ${WATER_Y} Z"/>
      <g class="lighthouse" transform="translate(20 ${WATER_Y - 52})">
        <g class="beam"><path d="M0 -54 L260 -84 L260 -24 Z" fill="url(#beam)"/></g>
        <path class="tower" d="M-7 0 L-4.5 -46 L4.5 -46 L7 0 Z"/>
        <path class="band" d="M-6.2 -14 L-5.4 -28 L5.4 -28 L6.2 -14 Z"/>
        <rect class="gallery" x="-7" y="-50" width="14" height="4" rx="1"/>
        <rect class="lantern" x="-4" y="-60" width="8" height="10" rx="1"/>
        <path class="cap" d="M-5.5 -60 L0 -68 L5.5 -60 Z"/>
      </g>
      <g class="far-port">
        <path d="M330 ${WATER_Y - 40} l0 -30 l-22 0 l0 -5 l50 0 l0 5 l-22 0 l0 30 z M392 ${WATER_Y - 38} l0 -36 l-26 0 l0 -5 l58 0 l0 5 l-26 0 l0 36 z M456 ${WATER_Y - 36} l0 -26 l-18 0 l0 -5 l42 0 l0 5 l-18 0 l0 26 z"/>
      </g>
    </g>
    <g class="shore">
      ${shed(872, 92, 58, 1)}${shed(972, 104, 70, 2)}${shed(1084, 96, 62, 3)}
      ${lamp(860)}${lamp(1076)}
      <g class="gatehouse" transform="translate(1168 392)">
        <rect class="gate-post" x="-4" y="-46" width="8" height="46"/>
        <rect class="gate-arm" x="-40" y="-40" width="44" height="4" rx="2"/>
      </g>
    </g>`,
    'backdrop-art',
  )
}

// ── Icons ───────────────────────────────────────────────────────────────────

const ICONS: Record<string, string> = {
  anchor: '<path d="M12 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 0v15m-8-7a8 8 0 0 0 16 0M8 10h8"/>',
  box: '<path d="M3 8l9-4 9 4v9l-9 4-9-4V8Zm0 0 9 4 9-4m-9 4v9"/>',
  crane: '<path d="M5 21V8m0 0L19 5v3M5 8l4-5m6 5v6m-2 0h4v3h-4zM3 21h6"/>',
  worker: '<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0M7 7h10"/>',
  shed: '<path d="M3 21V10l9-6 9 6v11M9 21v-7h6v7"/>',
  truck: '<path d="M2 16V6h11v10M13 9h4l4 4v3h-8M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm11 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"/>',
  train: '<path d="M6 3h12a2 2 0 0 1 2 2v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2Zm-2 8h16M8 21l2-3m6 3-2-3M8.5 14.5h.01M15.5 14.5h.01"/>',
  coin: '<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm3-12c-.6-1-1.700-1.500-3-1.500-1.700 0-3 .9-3 2.200 0 3 6 1.300 6 4.300 0 1.300-1.300 2.200-3 2.200-1.300 0-2.400-.5-3-1.500M12 6v1.500m0 9V18"/>',
  star: '<path d="m12 3 2.700 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8L12 3Z"/>',
  clock: '<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3 2"/>',
  sun: '<path d="M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-14v2m0 16v2M4.900 4.900l1.400 1.400m11.400 11.400 1.400 1.400M2 12h2m16 0h2M4.900 19.100l1.400-1.400M17.700 6.300l1.400-1.400"/>',
  moon: '<path d="M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500Z"/>',
  rain: '<path d="M7 16a4 4 0 0 1 .5-8 5.500 5.500 0 0 1 10.600 1.500A3.500 3.500 0 0 1 17.500 16M8 19l-1 2m5-2-1 2m5-2-1 2"/>',
  fog: '<path d="M7 13a4 4 0 0 1 .5-8 5.500 5.500 0 0 1 10.600 1.500A3.500 3.500 0 0 1 17.500 13M4 17h16M6 20.500h12"/>',
  storm: '<path d="M7 15a4 4 0 0 1 .5-8 5.500 5.500 0 0 1 10.600 1.500A3.500 3.500 0 0 1 17.500 15M13 12l-3 5h4l-3 5"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="M7 4.500v15l12-7.500-12-7.500Z"/>',
  wrench: '<path d="M14.500 6.500a4 4 0 0 0 5 5L11 20a2.100 2.100 0 0 1-3-3l8.500-8.500a4 4 0 0 0-2-2Zm0 0L18 3"/>',
  alert: '<path d="M12 3 2 20h20L12 3Zm0 6v5m0 3v.01"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  ship: '<path d="M3 15l2 5h14l2-5-9-3-9 3Zm3-1V8h12v6M9 8V4h6v4M12 12v8"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  flag: '<path d="M5 21V4m0 0h12l-2 4 2 4H5"/>',
  book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Zm0 13a3 3 0 0 1 3-3h11"/>',
  save: '<path d="M5 3h11l4 4v14H4V3h1Zm3 0v6h8V3M8 21v-7h8v7"/>',
  help: '<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.400-1 1-1 1.700M12 17v.01"/>',
  robot: '<path d="M12 3v3M7 6h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm2 6h.01M15 12h.01M9 16h6M3 12v3m18-3v3"/>',
  snow: '<path d="M12 2v20M4 7l16 10M20 7 4 17M9 4l3 3 3-3M9 20l3-3 3 3"/>',
  move: '<path d="M4 12h16m0 0-4-4m4 4-4 4"/>',
  up: '<path d="M12 20V4m0 0-6 6m6-6 6 6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
}

/** An inline stroke icon, sized by its font. */
export function icon(name: string, cls = ''): string {
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ''}</svg>`
}
