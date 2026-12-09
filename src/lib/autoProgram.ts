import { db, getSetting, setSetting, type WorkoutsDB } from '../db'
import { importProgram, removePlanIfUntrained } from './importProgram'
import { blocksAfter, myProgram, type BuiltInProgram } from './programs'

/**
 * Keeps the plan marked `"mine": true` in `docs/programs` loaded on the phone, so a program
 * designed for me arrives with an app update instead of sitting in the repo waiting to be imported.
 *
 * It will never overwrite a plan I am actually using. It loads on its own only when there is no
 * active plan, or when the active plan is its own earlier copy and nothing has been logged against
 * it. In every other case it reports back and the home screen offers a one-tap load instead.
 */

const KEY = 'program.auto'

interface AutoState {
  slug: string
  hash: string
  planId: number
}

export type AutoReason = 'active-plan' | 'trained'

export type AutoStatus =
  /** No file is marked mine, or the copy it loaded was deleted on purpose. Nothing to do. */
  | { state: 'none' }
  /** Already on the phone and up to date with the file. */
  | { state: 'loaded'; program: BuiltInProgram; planId: number }
  /** Just imported it. `replaced` is true when an earlier untrained copy was cleared away. */
  | { state: 'imported'; program: BuiltInProgram; planId: number; replaced: boolean }
  /** Not loaded, and loading it would disturb something. The home screen asks first. */
  | { state: 'ask'; program: BuiltInProgram; reason: AutoReason }

type Decision = { act: 'none' } | { act: 'loaded'; planId: number } | { act: 'import'; previousPlanId?: number } | { act: 'ask'; reason: AutoReason }

async function planTrained(planId: number, database: WorkoutsDB): Promise<boolean> {
  return (await database.sessions.filter((s) => s.planId === planId).count()) > 0
}

/** Read-only: works out what should happen without changing anything. */
async function decide(mine: BuiltInProgram, database: WorkoutsDB): Promise<Decision> {
  const state = await getSetting<AutoState | null>(KEY, null, database)
  const plans = await database.plans.toArray()
  const previous = state && state.slug === mine.slug ? plans.find((p) => p.id === state.planId) : undefined

  if (state && state.slug === mine.slug && state.hash === mine.hash) {
    // Up to date. If the plan is gone it was deleted deliberately, so leave it alone.
    return previous ? { act: 'loaded', planId: previous.id! } : { act: 'none' }
  }

  const active = plans.find((p) => p.active)
  // Training a later block of the same program is not "a different plan": leave it alone.
  if (active?.sourceSlug && blocksAfter(mine.slug).includes(active.sourceSlug)) return { act: 'none' }
  if (active && !(previous && active.id === previous.id)) return { act: 'ask', reason: 'active-plan' }
  if (previous && (await planTrained(previous.id!, database))) return { act: 'ask', reason: 'trained' }
  return { act: 'import', previousPlanId: previous?.id }
}

export interface AutoOptions {
  unit: 'kg' | 'lb'
  database?: WorkoutsDB
  /** For tests: stand in for the file marked mine. */
  program?: BuiltInProgram | null
}

/** Run at startup. Imports only when it is safe to; otherwise reports what it wants to do. */
export async function syncMyProgram(options: AutoOptions): Promise<AutoStatus> {
  const database = options.database ?? db
  const mine = options.program === undefined ? myProgram() : options.program
  if (!mine) return { state: 'none' }

  const decision = await decide(mine, database)
  if (decision.act === 'none') return { state: 'none' }
  if (decision.act === 'loaded') return { state: 'loaded', program: mine, planId: decision.planId }
  if (decision.act === 'ask') return { state: 'ask', program: mine, reason: decision.reason }

  const result = await importProgram(mine.program, { unit: options.unit, database, slug: mine.slug })
  const replaced = decision.previousPlanId !== undefined ? await removePlanIfUntrained(decision.previousPlanId, database) : false
  await setSetting(KEY, { slug: mine.slug, hash: mine.hash, planId: result.planId } satisfies AutoState, database)
  return { state: 'imported', program: mine, planId: result.planId, replaced }
}

/** What the home screen should offer, if anything. Reads only. */
export async function pendingMyProgram(options: { database?: WorkoutsDB; program?: BuiltInProgram | null } = {}): Promise<{ program: BuiltInProgram; reason: AutoReason } | null> {
  const database = options.database ?? db
  const mine = options.program === undefined ? myProgram() : options.program
  if (!mine) return null
  const decision = await decide(mine, database)
  return decision.act === 'ask' ? { program: mine, reason: decision.reason } : null
}

/**
 * Load my plan because I asked for it on the home screen. Unlike the import page this deletes
 * nothing I have trained on: the plan that was active stays in the library, just no longer active.
 */
export async function loadMyProgram(options: AutoOptions): Promise<AutoStatus> {
  const database = options.database ?? db
  const mine = options.program === undefined ? myProgram() : options.program
  if (!mine) return { state: 'none' }
  const state = await getSetting<AutoState | null>(KEY, null, database)
  const previousId = state && state.slug === mine.slug ? state.planId : undefined
  const result = await importProgram(mine.program, { unit: options.unit, database, slug: mine.slug })
  const replaced = previousId !== undefined ? await removePlanIfUntrained(previousId, database) : false
  await setSetting(KEY, { slug: mine.slug, hash: mine.hash, planId: result.planId } satisfies AutoState, database)
  return { state: 'imported', program: mine, planId: result.planId, replaced }
}
