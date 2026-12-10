import { db, type Exercise, type Pattern, type PlanDay, type RoutineItem, type WorkoutsDB } from '../db'
import { newGroupId } from './superset'

/**
 * The hand-off format for programs designed outside the app (by a coach, a spreadsheet, or an AI).
 * Exercise names are matched to the library case-insensitively; unknown ones are created as custom.
 */
export interface ProgramFile {
  name: string
  notes?: string
  /** `true` marks this file as my own plan: the app loads it by itself instead of waiting for a tap. */
  mine?: boolean
  /**
   * The slug of the program that follows this one, for a block that is one phase of something
   * longer: `"next": "cut-5day-block-b"`. When this plan is finished the app offers that block
   * instead of leaving you with nothing active. The target must be a file in `docs/programs`.
   */
  next?: string
  weeks: number
  /** Every Nth week is a deload at 90%. 0 or omitted = none. */
  deloadEvery?: number
  /** On deload weeks, also drop one set from every exercise. */
  deloadDropSet?: boolean
  unit?: 'kg' | 'lb'
  /** In order. The label is optional and only for your own reference; the app numbers workouts itself. */
  days: { label?: string; routine: string | null }[]
  routines: {
    name: string
    notes?: string
    exercises: {
      exercise: string
      sets: number
      /** Target reps, or the top of the rep range when minReps is given. */
      reps: number
      /** Bottom of a rep range: reps climb from here to `reps` before the weight goes up. */
      minReps?: number
      /** Reps fewer on the last working set, for a back-off: 3x6 with 1 is targeted 6, 6, 5. */
      backOffReps?: number
      /** Starting working weight in the file's unit. 0 = set on first session. */
      weight?: number
      /** Added after a session where every set hits the target reps. */
      increment?: number
      restSec?: number
      /** Exercises sharing a superset label alternate set by set. */
      superset?: string
      /** How to do it: attachment, grip, tempo. Shown under the exercise name while you train. */
      cue?: string
      muscle?: string
      equipment?: string
      pattern?: Pattern
    }[]
  }[]
}

export interface ImportResult {
  planId: number
  routineIds: number[]
  createdExercises: string[]
  warnings: string[]
}

/** Validate the shape and explain what is wrong in plain words. */
export function validateProgram(input: unknown): { ok: true; program: ProgramFile } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const p = input as Partial<ProgramFile>
  if (!p || typeof p !== 'object') return { ok: false, errors: ['Not a JSON object.'] }
  if (!p.name || typeof p.name !== 'string') errors.push('Missing "name".')
  if (!Number.isInteger(p.weeks) || (p.weeks as number) < 1 || (p.weeks as number) > 52) errors.push('"weeks" must be a whole number from 1 to 52.')
  if (!Array.isArray(p.days) || p.days.length === 0 || p.days.length > 7) errors.push('"days" must list 1 to 7 days.')
  if (!Array.isArray(p.routines) || p.routines.length === 0) errors.push('"routines" must list at least one routine.')
  if (p.mine !== undefined && typeof p.mine !== 'boolean') errors.push('"mine" must be true or false if given.')
  if (p.next !== undefined && (typeof p.next !== 'string' || !p.next.trim())) errors.push('"next" must be the slug of another program file if given.')
  if (errors.length) return { ok: false, errors }
  const names = new Set(p.routines!.map((r) => r.name))
  p.days!.forEach((d, i) => {
    if (!d || typeof d !== 'object') errors.push(`Day ${i + 1} must be an object with a "routine".`)
    else if (d.label !== undefined && typeof d.label !== 'string') errors.push(`Day ${i + 1}: "label" must be text if given.`)
    if (d && d.routine !== null && !names.has(d.routine)) errors.push(`Day ${i + 1} points at routine "${d.routine}", which is not in "routines".`)
  })
  p.routines!.forEach((r, ri) => {
    if (!r.name) errors.push(`Routine ${ri + 1} needs a "name".`)
    if (!Array.isArray(r.exercises) || r.exercises.length === 0) errors.push(`Routine "${r.name}" has no exercises.`)
    else
      r.exercises.forEach((e, ei) => {
        if (!e.exercise) errors.push(`Routine "${r.name}", exercise ${ei + 1} needs an "exercise" name.`)
        if (!Number.isInteger(e.sets) || e.sets < 1) errors.push(`Routine "${r.name}", ${e.exercise}: "sets" must be a whole number ≥ 1.`)
        if (!Number.isInteger(e.reps) || e.reps < 1) errors.push(`Routine "${r.name}", ${e.exercise}: "reps" must be a whole number ≥ 1.`)
        if (e.minReps !== undefined && (!Number.isInteger(e.minReps) || e.minReps < 1 || e.minReps >= e.reps)) errors.push(`Routine "${r.name}", ${e.exercise}: "minReps" must be a whole number from 1 up to one below "reps".`)
        if (e.cue !== undefined && typeof e.cue !== 'string') errors.push(`Routine "${r.name}", ${e.exercise}: "cue" must be text if given.`)
        if (e.backOffReps !== undefined && (!Number.isInteger(e.backOffReps) || e.backOffReps < 1 || e.reps - e.backOffReps < 1)) errors.push(`Routine "${r.name}", ${e.exercise}: "backOffReps" must be a whole number from 1 up to one below "reps".`)
      })
  })
  return errors.length ? { ok: false, errors } : { ok: true, program: p as ProgramFile }
}

/** Create the routines and plan. Makes the plan active. */
export async function importProgram(program: ProgramFile, options: { unit: 'kg' | 'lb'; database?: WorkoutsDB; slug?: string } = { unit: 'lb' }): Promise<ImportResult> {
  const database = options.database ?? db
  const warnings: string[] = []
  const createdExercises: string[] = []
  const library = await database.exercises.toArray()
  const byName = new Map(library.map((e) => [e.name.toLowerCase().trim(), e]))
  const fileUnit = program.unit ?? options.unit
  const convert = (v: number | undefined, fallback: number) => {
    if (v === undefined) return fallback
    if (fileUnit === options.unit) return v
    const f = fileUnit === 'kg' ? 2.2046226218 : 1 / 2.2046226218
    return Math.round(v * f * 4) / 4
  }
  const defaultIncrement = options.unit === 'kg' ? 2.5 : 5

  async function resolve(e: ProgramFile['routines'][number]['exercises'][number]): Promise<Exercise> {
    const key = e.exercise.toLowerCase().trim()
    const found = byName.get(key)
    if (found) return found
    const created: Exercise = { name: e.exercise.trim(), muscle: e.muscle ?? 'Other', equipment: e.equipment ?? 'Other', pattern: e.pattern, compound: false, bodyweight: (e.equipment ?? '').toLowerCase() === 'bodyweight', custom: true, createdAt: Date.now() }
    created.id = (await database.exercises.add(created)) as number
    byName.set(key, created)
    createdExercises.push(created.name)
    return created
  }

  const now = Date.now()
  const routineIds = new Map<string, number>()
  const ids: number[] = []
  for (const r of program.routines) {
    const groups = new Map<string, string>()
    const items: RoutineItem[] = []
    for (const e of r.exercises) {
      const ex = await resolve(e)
      let group: string | undefined
      if (e.superset) {
        group = groups.get(e.superset) ?? newGroupId()
        groups.set(e.superset, group)
      }
      items.push({ exerciseId: ex.id!, sets: e.sets, reps: e.reps, minReps: e.minReps, restSec: e.restSec ?? 90, weight: convert(e.weight, 0), increment: convert(e.increment, ex.bodyweight ? 0 : defaultIncrement), group, cue: e.cue?.trim() || undefined, backOffReps: e.backOffReps })
    }
    for (const [label, g] of groups) {
      if (items.filter((i) => i.group === g).length < 2) {
        warnings.push(`Routine "${r.name}": superset "${label}" has only one exercise, so it was ignored.`)
        for (const i of items) if (i.group === g) i.group = undefined
      }
    }
    const id = (await database.routines.add({ name: r.name, notes: r.notes, items, createdAt: now, updatedAt: now })) as number
    routineIds.set(r.name, id)
    ids.push(id)
  }
  // Rest entries are left out: the plan is a sequence of workouts, and rest is whenever you are not training.
  const days: PlanDay[] = program.days
    .filter((d) => d.routine !== null)
    .map((d, i) => ({ label: d.label || `Day ${i + 1}`, routineId: routineIds.get(d.routine as string) ?? null }))
  const others = await database.plans.filter((p) => p.active).toArray()
  for (const o of others) await database.plans.update(o.id!, { active: false })
  const planId = (await database.plans.add({ name: program.name, notes: program.notes, weeks: program.weeks, days, deloadEvery: program.deloadEvery ?? 0, deloadDropSet: !!program.deloadDropSet, sourceSlug: options.slug, active: true, cursor: 0, createdAt: now })) as number
  return { planId, routineIds: ids, createdExercises, warnings }
}

/**
 * Clear out plans nobody has trained on, so a newly loaded program starts clean. Every plan except
 * `keepPlanId` with no session logged against it is deleted, along with the routines that belonged
 * to those plans, unless a workout was logged on the routine or a remaining plan still uses it.
 * Exercises and history are never touched.
 */
export async function removeUntrainedPlans(keepPlanId: number, database: WorkoutsDB = db): Promise<{ plans: string[]; routines: string[] }> {
  return database.transaction('rw', database.plans, database.routines, database.sessions, async () => {
    const sessions = await database.sessions.toArray()
    const trainedPlans = new Set(sessions.map((s) => s.planId).filter((id): id is number => id !== undefined))
    const trainedRoutines = new Set(sessions.map((s) => s.routineId).filter((id): id is number => id !== undefined))
    const plans = await database.plans.toArray()
    const drop = plans.filter((p) => p.id !== keepPlanId && !trainedPlans.has(p.id!))
    const kept = plans.filter((p) => !drop.includes(p))
    const stillUsed = new Set(kept.flatMap((p) => p.days.map((d) => d.routineId)))
    const candidates = new Set(drop.flatMap((p) => p.days.map((d) => d.routineId)).filter((id): id is number => id !== null))
    const routines = (await database.routines.bulkGet([...candidates])).filter((r) => r && !trainedRoutines.has(r.id!) && !stillUsed.has(r.id!))
    await database.plans.bulkDelete(drop.map((p) => p.id!))
    await database.routines.bulkDelete(routines.map((r) => r!.id!))
    return { plans: drop.map((p) => p.name), routines: routines.map((r) => r!.name) }
  })
}

/**
 * Delete one plan, but only if nothing has been trained on it. Used when a program file changes and
 * the copy the app loaded last time is replaced. Routines go too, unless a workout was logged on
 * them or another plan still uses them. Sessions, exercises and history are never touched.
 * Returns true when the plan was removed.
 */
export async function removePlanIfUntrained(planId: number, database: WorkoutsDB = db): Promise<boolean> {
  return database.transaction('rw', database.plans, database.routines, database.sessions, async () => {
    const plan = await database.plans.get(planId)
    if (!plan) return false
    const sessions = await database.sessions.toArray()
    if (sessions.some((s) => s.planId === planId)) return false
    const trainedRoutines = new Set(sessions.map((s) => s.routineId).filter((id): id is number => id !== undefined))
    const others = (await database.plans.toArray()).filter((p) => p.id !== planId)
    const stillUsed = new Set(others.flatMap((p) => p.days.map((d) => d.routineId)))
    const mine = plan.days.map((d) => d.routineId).filter((id): id is number => id !== null)
    const drop = mine.filter((id) => !trainedRoutines.has(id) && !stillUsed.has(id))
    await database.plans.delete(planId)
    await database.routines.bulkDelete(drop)
    return true
  })
}
