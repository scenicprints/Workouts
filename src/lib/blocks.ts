import { db, type Plan, type WorkoutsDB } from '../db'
import { importProgram } from './importProgram'
import { nextWorkoutIndex, planPosition } from './progression'
import { nextBlockOf, type BuiltInProgram } from './programs'

/**
 * Programs that run in blocks: a long plan whose exercises change part-way cannot be one plan,
 * because a plan is a fixed list of workouts repeated over N weeks. So each block is its own file,
 * and a file says which one follows it with `"next": "<slug>"`.
 *
 * This is what turns that link into something that happens: when the active plan is finished and
 * the file it came from names a block that exists, the home screen offers it instead of falling
 * back to "no active plan". Nothing loads on its own — finishing a block is a moment to decide.
 */

export interface PendingBlock {
  /** The plan that has just been finished. */
  finished: Plan
  /** The block that follows it. */
  program: BuiltInProgram
}

export interface BlockOptions {
  database?: WorkoutsDB
  /** For tests: stand in for the `next` link in the program files. */
  resolve?: (slug: string | undefined) => BuiltInProgram | null
}

/** True once every workout in every week of the plan has been logged. */
export function planComplete(plan: Plan): boolean {
  return planPosition(plan, nextWorkoutIndex(plan, plan.cursor)).complete
}

/** The block waiting to be started, if the active plan is done and names one. Reads only. */
export async function pendingNextBlock(options: BlockOptions = {}): Promise<PendingBlock | null> {
  const database = options.database ?? db
  const resolve = options.resolve ?? nextBlockOf
  const plan = await database.plans.filter((p) => p.active).first()
  if (!plan?.id || !planComplete(plan)) return null
  const program = resolve(plan.sourceSlug)
  return program ? { finished: plan, program } : null
}

/**
 * Start the next block because I asked for it. The finished plan stays in the library with its
 * history; it is only no longer active.
 */
export async function loadNextBlock(options: BlockOptions & { unit: 'kg' | 'lb' }): Promise<{ planId: number; program: BuiltInProgram } | null> {
  const database = options.database ?? db
  const pending = await pendingNextBlock(options)
  if (!pending) return null
  const result = await importProgram(pending.program.program, { unit: options.unit, database, slug: pending.program.slug })
  return { planId: result.planId, program: pending.program }
}
