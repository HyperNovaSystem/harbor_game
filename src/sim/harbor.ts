/**
 * Assembling a harbor.
 *
 * `installHarbor(world)` registers the types and systems and spawns nothing,
 * which makes it a `WorldSetup`: the same function builds the live world, a
 * replay world and a forecast branch. `createHarbor(options)` is the usual
 * entry point — a world, the sim installed, the stage tagging attached and a
 * port founded.
 */
import {
  createWorld,
  definePlugin,
  type ActionResult,
  type ComponentType,
  type Entity,
  type EventType,
  type World,
} from '@domecs/core'
import {
  Berth,
  COMMANDS,
  COMPONENTS,
  Container,
  Crane,
  Focus,
  REPORTS,
  Rejected,
  Ship,
  Warehouse,
  Worker,
} from './components.js'
import { registerCommands } from './commands.js'
import { foundPort, type FoundOptions } from './found.js'
import { registerOrders } from './orders.js'
import { createSim, type Sim } from './sim.js'
import { createStageSync, type StageSync } from './stage.js'
import { registerSystems } from './systems.js'
import { MIN, STEP_HZ } from './time.js'

export const FIXED_STEP = 1 / STEP_HZ
export const DEFAULT_SEED = 0x0ceb00da

export interface HarborOptions extends FoundOptions {
  seed?: number
  /** Headless worlds are stepped by hand; the browser shell passes false. */
  headless?: boolean
}

/** Register every type and system of the sim on `world`. Spawns nothing. */
export function installHarbor(world: World): Sim {
  const registered = world.register(...COMPONENTS, ...COMMANDS, ...REPORTS, Focus)
  if (!registered.ok) {
    throw new Error(`harbor: ${registered.error.registry} name "${registered.error.name}" is already taken in this world`)
  }
  const sim = createSim(world)
  registerCommands(sim)
  registerSystems(sim)
  registerOrders(sim)
  return sim
}

/**
 * Tag what the harbour master is looking at, once per rendered frame and
 * before the DOM renderer commits (plugins render in install order, so attach
 * this before `mountDOM`). A plugin hook rather than a `tick` system because
 * it has to keep working while the clock is stopped.
 */
export function installStage(world: World, sim: Sim): StageSync {
  const stage = createStageSync(sim)
  const used = world.use(
    definePlugin({
      name: 'harbor:stage',
      install: () => ({ onRender: () => stage.sync() }),
    }),
  )
  if (!used.ok) throw new Error(`harbor: could not attach the stage (${used.error.kind})`)
  return stage
}

export function createHarborWorld(options: { seed?: number; headless?: boolean } = {}): World {
  return createWorld({
    seed: options.seed ?? DEFAULT_SEED,
    fixedStep: FIXED_STEP,
    idle: false,
    headless: options.headless ?? true,
  })
}

export interface Harbor {
  readonly world: World
  readonly sim: Sim
  readonly stage: StageSync
  readonly portId: Entity
  /** Live id lists, read from the world on every access (ascending id). */
  readonly berthIds: Entity[]
  readonly craneIds: Entity[]
  readonly warehouseIds: Entity[]
  readonly workerIds: Entity[]
  readonly shipIds: Entity[]
  readonly containerIds: Entity[]
  /** A component of the port singleton. */
  port<T>(type: ComponentType<T>): T
  /**
   * Issue a command and report whether the port carried it out. This is
   * `world.action` with the verdict read from the {@link Rejected} report.
   */
  act<T>(type: EventType<T>, payload: T): ActionResult
  /** Advance `steps` fixed steps, `chunk` to a tick (commands and notices are delivered per tick). */
  run(steps: number, chunk?: number): void
  /** Advance whole port minutes. */
  runMinutes(minutes: number): void
}

/** Wrap an installed, founded (or restored) world in the convenience API. */
export function harborOf(world: World, sim: Sim, stage: StageSync): Harbor {
  return {
    world,
    sim,
    stage,
    get portId() {
      return sim.portId()
    },
    get berthIds() {
      return world.listEntities([Berth])
    },
    get craneIds() {
      return world.listEntities([Crane])
    },
    get warehouseIds() {
      return world.listEntities([Warehouse])
    },
    get workerIds() {
      return world.listEntities([Worker])
    },
    get shipIds() {
      return world.listEntities([Ship])
    },
    get containerIds() {
      return world.listEntities([Container])
    },
    port: (type) => sim.port(type),
    act(type, payload) {
      return world.action(type, payload, {
        resolve: ({ events }) => {
          const refusal = events.find((e) => e.type === Rejected)
          return refusal
            ? { accepted: false, reason: (refusal.payload as { reason: string }).reason }
            : { accepted: true }
        },
      })
    },
    run(steps, chunk = MIN) {
      let left = Math.max(0, Math.round(steps))
      while (left > 0) {
        const n = Math.min(chunk, left)
        world.step(n * FIXED_STEP)
        left -= n
      }
    },
    runMinutes(minutes) {
      this.run(minutes * MIN)
    },
  }
}

export function createHarbor(options: HarborOptions = {}): Harbor {
  const world = createHarborWorld(options)
  const sim = installHarbor(world)
  const stage = installStage(world, sim)
  foundPort(sim, options)
  return harborOf(world, sim, stage)
}
