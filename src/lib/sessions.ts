import { db, type Plan, type Routine, type Session, type SessionEntry, type SessionReadiness, type SetEntry, type Unit } from '../db'
import { hasRepRange, nextTarget, nextWorkoutIndex, planPosition, recentEntriesFor, suggestStartingWeight, workoutCount, type Target } from './progression'
import { assessReadiness, canAssess, type Readiness } from './readiness'
import { formatWeight } from './format'
import { clampToLimits, loggedWeights, resolveStep, snapToGrid, type LoadStep } from './loadStep'
import { entryHasWork, isCardio, newCardioEntry } from './cardio'

/** In-progress sessions store finishedAt = 0 so Dexie can index them. */
export const IN_PROGRESS = 0

export async function activeSession(): Promise<Session | undefined> {
  return db.sessions.where('finishedAt').equals(IN_PROGRESS).first()
}

/** How much lighter each set below the top set is, as a share of the top weight. */
const RAMP_STEP = 0.07

/**
 * The working sets for one exercise, ascending to a top set.
 *
 * Every set at one load reads as the same number over and over, and it is not how the program is
 * written either: the last set is the one that counts. Each set below the top is 7% lighter per
 * step down and one rep longer, so they cost about the same and the heaviest work lands after the
 * movement has been practised twice.
 *
 * Reps stop at the top of the range. A lighter set is a lighter set, not a different exercise, and
 * a target above the range would be judged against a range it never belonged to.
 *
 * A step the equipment cannot make leaves that set on the top weight rather than inventing a
 * number the machine does not have - which is why a 20 lb cable raise on a 5 lb stack still reads
 * straight, and should. `hitAllTargets` judges each set against its own target, and `targetRepsOf`
 * and `bestReps` read the heaviest, so progression follows the top set and nothing else.
 */
function blankSets(count: number, weight: number, reps: number, step: LoadStep, repCeiling: number): SetEntry[] {
  return Array.from({ length: count }, (_, i) => {
    const below = count - 1 - i
    const lighter = clampToLimits(snapToGrid(weight * (1 - RAMP_STEP * below), step.step, step.anchor), step)
    const w = below === 0 || weight <= 0 ? weight : Math.min(lighter, weight)
    const target = Math.min(reps + below, repCeiling)
    return { reps: target, weight: w, done: false, kind: 'work' as const, targetReps: target, targetWeight: w }
  })
}

/** How hard the ramp sets go, as a share of the working weight. The opener takes both. */
const WARMUP_PCT = [0.5, 0.75]

/**
 * The ramp that goes in front of the work sets.
 *
 * Every work set of a lift carries the same load - that is what straight sets are, and the program
 * is built on them - so a lift with nothing in front of it reads as one number three times over.
 * A ramp is also simply what you do: nobody sits down and does their first working set cold.
 *
 * Only the lifts that earn one get it, which is what keeps this from becoming the same noise in a
 * new shape: the session's opener takes two, the first lift of each later muscle group takes one,
 * and anything after that is already warm. A percentage that snaps back onto the working weight is
 * dropped, because a warm-up at the working load is not a warm-up, and so is anything the
 * equipment cannot actually make - bodyweight and cardio have no ramp at all.
 */
export function warmupSets(weight: number, count: number, step: LoadStep): SetEntry[] {
  if (weight <= 0 || count <= 0 || step.step <= 0) return []
  const out: SetEntry[] = []
  for (const pct of WARMUP_PCT.slice(Math.max(0, WARMUP_PCT.length - count))) {
    const w = clampToLimits(snapToGrid(weight * pct, step.step, step.anchor), step)
    if (w <= 0 || w >= weight || out.some((s) => s.weight === w)) continue
    out.push({ reps: pct < 0.6 ? 8 : 5, weight: w, done: false, kind: 'warmup' })
  }
  return out
}

/**
 * One exercise's whole set list: the ramp, then the working sets. The ramp is measured against the
 * FIRST working set rather than the top one, because the working sets already climb - warming up
 * to the top weight would put a warm-up above the set that follows it.
 */
function buildSets(count: number, target: Target, step: LoadStep, repCeiling: number, warmups: number): SetEntry[] {
  const work = blankSets(count, target.weight, target.reps, step, repCeiling)
  return [...warmupSets(work[0]?.weight ?? 0, warmups, step), ...work]
}

export async function startEmptySession(name = 'Workout'): Promise<number> {
  const existing = await activeSession()
  if (existing?.id) return existing.id
  return (await db.sessions.add({ name, startedAt: Date.now(), finishedAt: IN_PROGRESS, entries: [] })) as number
}

export interface StartOptions {
  plan?: Plan
  unit?: Unit
  /** Skip the readiness read (tests, or a user who turned it off). */
  readiness?: Readiness | false
}

const DAY = 86400000

/**
 * The readiness read for right now, from the last five weeks of Health Connect data and finished
 * sessions. Null when there is not enough data to say anything, in which case nothing is gated.
 */
export async function currentReadiness(unit: Unit, now = Date.now()): Promise<Readiness | null> {
  const [daily, body, sessions] = await Promise.all([
    db.daily.where('date').above(now - 36 * DAY).toArray(),
    db.body.where('date').above(now - 36 * DAY).toArray(),
    db.sessions.where('finishedAt').above(IN_PROGRESS).toArray(),
  ])
  if (!canAssess(daily, body, sessions, now)) return null
  return assessReadiness({ daily, body, sessions, unit, now })
}

/** The one-line explanation of a target that sits under the exercise name during the session. */
export function describeTarget(target: Target, unit: Unit, readiness?: Readiness | null): string {
  const from = target.from ?? 0
  const delta = Math.round((target.weight - from) * 1000) / 1000
  const inc = `+${formatWeight(delta, unit)}`
  switch (target.reason) {
    case 'start':
      return target.weight > 0 ? 'Starting weight' : 'Pick a weight: 3 reps in reserve'
    case 'suggested':
      return 'Suggested from your history'
    case 'increase':
      return delta > 0 ? `${inc} after a clean session` : 'Clean session, nothing to load'
    case 'jump':
      return `${inc}: last time was too easy`
    case 'reps':
      return target.capped ? `Maxed out at ${formatWeight(target.weight, unit)}: reps ${target.reps - 1} → ${target.reps}` : `Reps ${target.reps - 1} → ${target.reps}, same weight`
    case 'held':
      return `Held: ${readiness?.holdReason ?? 'recovery'}`
    case 'repeat':
      return 'Same again: missed last time'
    case 'reset':
      return target.weight < from ? `Back to ${formatWeight(target.weight, unit)} after stalling, build back up` : `Reps back to ${target.reps} after stalling`
    case 'deload': {
      const why = readiness?.rules.deload ? ': two red weeks' : ''
      return target.weight < from ? `Deload to ${formatWeight(target.weight, unit)}${why}` : `Deload${why}: same weight, stop 3 reps shy`
    }
  }
}

/**
 * Start a session from a routine. Targets come from the last time this routine was done:
 * hit every set last time and the weight goes up by the increment, otherwise it repeats
 * (and drops 10% after a stall). Exercises with no starting weight get a suggestion from
 * anything logged for them before. Readiness (watch, scale, recent results) can hold weights,
 * drop a set, or turn the session into a deload; each entry carries a note saying why.
 */
export async function startRoutineSession(routine: Routine, options: StartOptions = {}): Promise<number> {
  const existing = await activeSession()
  if (existing?.id) return existing.id
  const finished = await db.sessions.where('finishedAt').above(IN_PROGRESS).toArray()
  const history = finished.filter((s) => s.routineId === routine.id)
  const unit = options.unit ?? 'kg'
  const readiness = options.readiness === false ? null : (options.readiness ?? (await currentReadiness(unit)))
  const rules = readiness?.rules
  const exercises = new Map((await db.exercises.toArray()).map((e) => [e.id!, e]))
  const gearById = new Map((await db.gear.toArray()).map((g) => [g.id!, g]))
  let planFields: Partial<Session> = {}
  let isDeload = false
  let dropSet = false
  if (options.plan?.id) {
    const pos = planPosition(options.plan, nextWorkoutIndex(options.plan, options.plan.cursor))
    isDeload = pos.isDeload
    dropSet = isDeload && !!options.plan.deloadDropSet
    planFields = { planId: options.plan.id, planWeek: pos.week, planDay: pos.day }
  }
  const earlyDeload = !!rules?.deload && !isDeload
  if (earlyDeload) isDeload = true
  if (rules?.dropSet || earlyDeload) dropSet = true
  // How many earlier rows already used this exercise, so a repeated lift reads its own history.
  const occurrences = new Map<number, number>()
  // Muscle groups already ramped up, so only the lifts that need a warm-up carry one.
  const warmedMuscles = new Set<string>()
  const entries: SessionEntry[] = routine.items.map((item) => {
    const occurrence = occurrences.get(item.exerciseId) ?? 0
    occurrences.set(item.exerciseId, occurrence + 1)
    const [previous, ...older] = recentEntriesFor(history, item.exerciseId, routine.id, 5, occurrence)
    // Cardio has no progression: the routine's reps are its minutes, and last time's machine settings carry over.
    const cardioExercise = exercises.get(item.exerciseId)
    if (isCardio(cardioExercise)) return { ...newCardioEntry(cardioExercise!, item.reps, previous, unit), cue: item.cue }
    const firstReps = hasRepRange(item) ? (item.minReps as number) : item.reps
    const suggestedWeight = !previous && item.weight <= 0 ? suggestStartingWeight(finished, item.exerciseId, firstReps, unit) : undefined
    const exercise = exercises.get(item.exerciseId)
    const compound = !!exercise?.compound
    const opener = warmedMuscles.size === 0
    const muscle = exercise?.muscle ?? ''
    const warmups = opener ? 2 : warmedMuscles.has(muscle) ? 0 : 1
    warmedMuscles.add(muscle)
    // What this equipment moves in: the gear's own numbers, else learned from every weight logged on
    // it (pooled across the exercises that share the gear), else the routine's seed.
    const gear = exercise?.gearId ? gearById.get(exercise.gearId) : undefined
    const pooled = gear ? [item.exerciseId, ...[...exercises.values()].filter((e) => e.gearId === gear.id && e.id !== item.exerciseId).map((e) => e.id!)] : item.exerciseId
    const step = resolveStep(loggedWeights(finished, pooled), item.increment, exercise, unit, gear)
    const target = nextTarget(item, previous, {
      isDeload,
      unit,
      history: older,
      suggestedWeight,
      allowIncrease: rules ? (compound ? rules.increaseCompounds : rules.increaseAccessories) : true,
      allowRepClimb: rules ? rules.climbReps : true,
      cutting: rules?.cutting ?? false,
      step,
    })
    const sets = dropSet ? Math.max(1, item.sets - 1) : item.sets
    return {
      exerciseId: item.exerciseId,
      restSec: item.restSec,
      increment: step.step,
      group: item.group,
      cue: item.cue,
      note: describeTarget(target, unit, readiness),
      sets: buildSets(sets, target, step, Math.max(target.reps, item.reps), warmups),
    }
  })
  // Record what the read actually did here, not what its level usually means, so the finished
  // session still describes itself correctly months later.
  const stored: SessionReadiness | undefined = readiness
    ? { level: readiness.level, score: readiness.score, reasons: readiness.reasons, earlyDeload: earlyDeload || undefined, keptSets: readiness.level === 'red' && !dropSet ? true : undefined }
    : undefined
  return (await db.sessions.add({
    name: routine.name,
    startedAt: Date.now(),
    finishedAt: IN_PROGRESS,
    routineId: routine.id,
    entries,
    readiness: stored,
    ...planFields,
  })) as number
}

export async function finishSession(id: number): Promise<void> {
  const session = await db.sessions.get(id)
  if (!session) return
  // Drop sets that were never completed so history only shows real work.
  // Cardio stays when it was finished.
  const entries = session.entries
    .map((e) => ({ ...e, sets: e.sets.filter((s) => s.done) }))
    .filter(entryHasWork)
  await db.sessions.update(id, { finishedAt: Date.now(), entries })
  if (session.planId) {
    const plan = await db.plans.get(session.planId)
    if (plan) await db.plans.update(plan.id!, { cursor: Math.min(nextWorkoutIndex(plan, plan.cursor) + 1, plan.days.length * plan.weeks), startedAt: plan.startedAt ?? session.startedAt })
  }
}

export async function discardSession(id: number): Promise<void> {
  await db.sessions.delete(id)
}

export interface NextWorkout {
  plan: Plan
  routine: Routine | null
  week: number
  day: number
  label: string
  isDeload: boolean
  complete: boolean
  index: number
  total: number
}

/**
 * Next workout for the active plan, or null when there is no active plan. The plan is a sequence,
 * not a calendar: rest steps are passed over, and the label is the place in the week ("Workout 3 of 5").
 */
export async function nextPlanWorkout(): Promise<NextWorkout | null> {
  const plan = await db.plans.filter((p) => p.active).first()
  if (!plan?.id) return null
  const index = nextWorkoutIndex(plan, plan.cursor)
  const pos = planPosition(plan, index)
  const total = plan.days.length * plan.weeks
  if (pos.complete) return { plan, routine: null, week: pos.week, day: pos.day, label: 'Plan complete', isDeload: false, complete: true, index, total }
  const dayDef = plan.days[pos.day - 1]
  const routine = dayDef?.routineId ? ((await db.routines.get(dayDef.routineId)) ?? null) : null
  const count = workoutCount(plan, index)
  return { plan, routine, week: pos.week, day: pos.day, label: `Workout ${count.inWeek} of ${count.perWeek}`, isDeload: pos.isDeload, complete: false, index, total }
}

/** Move past the next workout without logging anything. You decide, the app does not. */
export async function skipPlanDay(plan: Plan): Promise<void> {
  const total = plan.days.length * plan.weeks
  await db.plans.update(plan.id!, { cursor: Math.min(nextWorkoutIndex(plan, plan.cursor) + 1, total), startedAt: plan.startedAt ?? Date.now() })
}

/** Jump the plan to any day index (0-based across weeks). */
export async function jumpPlanTo(plan: Plan, index: number): Promise<void> {
  const total = plan.days.length * plan.weeks
  await db.plans.update(plan.id!, { cursor: Math.max(0, Math.min(index, total)) })
}
