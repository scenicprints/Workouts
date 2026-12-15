import type { Plan, RoutineItem, Session, SessionEntry, SetEntry, Unit } from '../db'
import { clampToLimits, dropToGrid, repBuffer, snapToGrid, stepShare, type LoadStep } from './loadStep'

/** Epley estimated one-rep max. Returns 0 for empty sets. */
export function estimate1RM(weight: number, reps: number): number {
  if (reps <= 0 || weight <= 0) return 0
  if (reps === 1) return weight
  return weight * (1 + reps / 30)
}

/** Round to the nearest plate-friendly step for the unit. */
export function roundToPlate(weight: number, unit: Unit): number {
  const step = unit === 'kg' ? 2.5 : 5
  return Math.round(weight / step) * step
}

export function convertWeight(value: number, from: Unit, to: Unit): number {
  if (from === to) return value
  const converted = from === 'kg' ? value * 2.2046226218 : value / 2.2046226218
  return Math.round(converted * 100) / 100
}

/** True when every completed set reached the target reps and at least one set was completed. */
export function hitAllTargets(sets: SetEntry[]): boolean {
  const done = sets.filter((s) => s.done && s.kind !== 'warmup')
  if (done.length === 0) return false
  return done.every((s) => s.reps >= (s.targetReps ?? 0))
}

/** The heaviest weight used on a completed set, or null if nothing was completed. */
export function workingWeight(sets: SetEntry[]): number | null {
  const done = sets.filter((s) => s.done && s.kind !== 'warmup')
  if (done.length === 0) return null
  return Math.max(...done.map((s) => s.weight))
}

export interface Target {
  weight: number
  reps: number
  reason: 'start' | 'suggested' | 'repeat' | 'increase' | 'jump' | 'reps' | 'held' | 'reset' | 'deload'
  /** The working weight last time, when there was one. */
  from?: number
  /** The step the equipment moves in, as used for this target. */
  step?: number
  /** The weight is at the equipment's ceiling, so reps climb instead. */
  capped?: boolean
}

/** Total reps across completed work sets. */
export function totalReps(sets: SetEntry[]): number {
  return sets.filter((s) => s.done && s.kind !== 'warmup').reduce((a, s) => a + s.reps, 0)
}

/** True when every completed work set beat its target by `margin` or more: the weight was plainly too light. */
export function overshot(sets: SetEntry[], margin = 2): boolean {
  const done = sets.filter((s) => s.done && s.kind !== 'warmup' && s.targetReps !== undefined)
  if (done.length === 0) return false
  return done.every((s) => s.reps >= (s.targetReps as number) + margin)
}

/**
 * The set an exercise is judged on: the heaviest completed work set, and among equally heavy ones
 * the best of them. Working sets ascend to a top set, so the lightest set of the lift is also the
 * one carrying the most reps - reading "the best set" as the most reps anywhere would let a long
 * opening set cover for a top set that was missed. With straight sets every weight is the same
 * and this is the most reps, exactly as it was.
 */
function topSet(sets: SetEntry[]): SetEntry | undefined {
  const done = sets.filter((s) => s.done && s.kind !== 'warmup')
  if (done.length === 0) return undefined
  const heaviest = Math.max(...done.map((s) => s.weight))
  return done.filter((s) => s.weight === heaviest).reduce((a, s) => (s.reps > a.reps ? s : a))
}

/** The reps on the top set, or 0 when nothing was completed. */
export function bestReps(sets: SetEntry[]): number {
  return topSet(sets)?.reps ?? 0
}

/** The rep target the last session was working to: the target of its heaviest work set. */
export function targetRepsOf(entry: SessionEntry | undefined): number | undefined {
  if (!entry) return undefined
  const work = entry.sets.filter((s) => s.kind !== 'warmup' && s.targetReps !== undefined)
  if (work.length === 0) return undefined
  const heaviest = Math.max(...work.map((s) => s.targetWeight ?? 0))
  return Math.max(...work.filter((s) => (s.targetWeight ?? 0) === heaviest).map((s) => s.targetReps as number))
}

/** True when the item uses a rep range (double progression) rather than a fixed rep target. */
export function hasRepRange(item: Pick<RoutineItem, 'reps' | 'minReps'>): boolean {
  return item.minReps !== undefined && item.minReps > 0 && item.minReps < item.reps
}

export interface NextTargetOptions {
  isDeload?: boolean
  unit?: Unit
  /** The entry before `previous`, used to spot two misses in a row. Superseded by `history` when given. */
  earlier?: SessionEntry
  /** Entries before `previous`, newest first, for counting a run of misses. */
  history?: SessionEntry[]
  /** Used when the routine has no starting weight (0) and there is no history yet. */
  suggestedWeight?: number
  /** Readiness says the weight may go up after a clean session. Default true. */
  allowIncrease?: boolean
  /** Readiness says reps may climb within a range. Default true. */
  allowRepClimb?: boolean
  /**
   * Bodyweight is trending down. Holding a weight is then a win, so a reset needs reps to fall
   * between two misses, or four misses in a row, rather than two misses of any kind.
   */
  cutting?: boolean
  /**
   * What the equipment moves in, learned from logged weights (see `lib/loadStep.ts`). Every target
   * lands on this grid. Without it, the increment stored on the previous entry or the routine item
   * is taken as the step, anchored on the last weight.
   */
  step?: Pick<LoadStep, 'step' | 'anchor' | 'min' | 'max'>
}

/**
 * Decide the next target for a routine item given the most recent entries for that exercise.
 * - No history: the routine's starting weight, or a suggestion when that is 0, snapped to the grid.
 * - Hit every set: add one step. With a rep range, reps climb first and the weight goes up only
 *   once every set hits the top of the range; reps then drop back to the bottom.
 * - One step is a big jump at this load (over 10%): reps climb above the routine's top target first,
 *   two extra reps over 10%, four over 20%, so a 10 lb stack on a light pulldown is not an 11% leap.
 * - Beat every set by two or more reps: the weight was too light, so add two steps when two steps
 *   stay within 10% of the load, else one.
 * - Readiness can hold the weight (and the reps) in place after a clean session.
 * - Missed: repeat the same weight and reps.
 * - Missed twice in a row at the same weight: drop to the grid weight nearest 90% instead of
 *   repeating a third time. While cutting, only when reps fell between the two misses, when the
 *   best set could not reach the bottom of the rep range, or after four misses in a row. When the
 *   equipment is too coarse to drop, reps go back to the bottom.
 * - Deload week: the grid weight nearest 90% of what it would otherwise be.
 */
export function nextTarget(item: RoutineItem, previous: SessionEntry | undefined, options: NextTargetOptions = {}): Target {
  const allowIncrease = options.allowIncrease ?? true
  const allowRepClimb = options.allowRepClimb ?? true
  const last = previous ? workingWeight(previous.sets) : null
  const step = options.step?.step ?? (previous ? previous.increment || item.increment : item.increment)
  const anchor = options.step?.anchor ?? last ?? item.weight
  const limits = { min: options.step?.min, max: options.step?.max }
  const buffer = last !== null ? repBuffer(step, last) : 0
  // At the equipment's ceiling there is nowhere for the weight to go, so reps climb without end.
  const atMax = last !== null && limits.max !== undefined && last >= limits.max
  const ranged = hasRepRange(item) || buffer > 0 || atMax
  const bottom = hasRepRange(item) ? (item.minReps as number) : item.reps
  const top = atMax ? Infinity : item.reps + buffer
  let weight = item.weight
  let reps = bottom
  let reason: Target['reason'] = 'start'
  let capped = false
  if (previous && last !== null) {
    const lastReps = Math.min(Math.max(targetRepsOf(previous) ?? bottom, bottom), top)
    if (hitAllTargets(previous.sets)) {
      if (!allowIncrease && (!ranged || lastReps >= top || !allowRepClimb)) {
        weight = last
        reps = lastReps
        reason = 'held'
      } else if (overshot(previous.sets) && allowIncrease && !atMax) {
        const steps = stepShare(step * 2, last) <= 0.1 ? 2 : 1
        weight = clampToLimits(last + step * steps, limits)
        reason = steps === 2 && weight === last + step * 2 ? 'jump' : 'increase'
      } else if (ranged && lastReps < top) {
        weight = last
        reps = lastReps + 1
        reason = 'reps'
        capped = atMax
      } else {
        weight = clampToLimits(last + step, limits)
        reason = 'increase'
      }
    } else {
      weight = last
      reps = lastReps
      reason = 'repeat'
      const sameTarget = (e: SessionEntry) => !hitAllTargets(e.sets) && workingWeight(e.sets) === last && (targetRepsOf(e) ?? bottom) === lastReps
      const older = options.history ?? (options.earlier ? [options.earlier] : [])
      let misses = 1
      for (const e of older) {
        if (!sameTarget(e)) break
        misses++
      }
      const fell = older.length > 0 && sameTarget(older[0]) && totalReps(previous.sets) < totalReps(older[0].sets)
      // Short of the bottom of the range on the BEST set is the load being wrong, not a bad day:
      // the patience that cutting buys is for reps drifting inside the range, not for a weight
      // that no longer supports it. Judged on the best set, so one tired closing set is still
      // just a miss, and a routine comes round weekly - four misses is a month of the same ask.
      const belowRange = bestReps(previous.sets) < bottom
      const reset = options.cutting ? (misses >= 2 && (fell || belowRange)) || misses >= 4 : misses >= 2
      if (reset) {
        weight = dropBelow(last, step, anchor, limits)
        reps = bottom
        reason = 'reset'
      }
    }
  } else if (weight <= 0 && options.suggestedWeight) {
    weight = clampToLimits(snapToGrid(options.suggestedWeight, step, anchor), limits)
    reason = 'suggested'
  } else if (weight > 0) {
    weight = clampToLimits(weight, limits)
  }
  let from = last ?? undefined
  if (options.isDeload) {
    from ??= weight
    weight = dropBelow(weight, step, anchor, limits)
    reason = 'deload'
  }
  weight = Math.round(weight * 1000) / 1000
  return { weight, reps, reason, from, step, capped: capped || undefined }
}

/** About 90% of `weight` on the grid, never under the equipment's floor; `weight` itself when it cannot drop. */
function dropBelow(weight: number, step: number, anchor: number, limits: Pick<LoadStep, 'min' | 'max'>): number {
  const dropped = dropToGrid(weight, 0.9, step, anchor)
  if (limits.min !== undefined && dropped < limits.min) return limits.min <= weight ? limits.min : weight
  return dropped
}

/**
 * The most recent finished entries for an exercise, newest first, optionally scoped to a routine.
 *
 * `occurrence` picks which one when a routine does the same exercise more than once - a heavy top
 * row and a lighter back-off row, say. Row 0 reads the session's first entry for that exercise,
 * row 1 its second, so each row follows its own history instead of all of them reading the first
 * and dragging the lighter rows up to the heaviest one's weight. An entry that was not trained
 * gives that row nothing for that session, and the search carries on into older ones.
 */
export function recentEntriesFor(sessions: Session[], exerciseId: number, routineId?: number, count = 2, occurrence = 0): SessionEntry[] {
  const finished = sessions
    .filter((s) => s.finishedAt && (routineId === undefined || s.routineId === routineId))
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
  const out: SessionEntry[] = []
  for (const s of finished) {
    const entry = s.entries.filter((e) => e.exerciseId === exerciseId)[occurrence]
    if (entry && (entry.cardio ? entry.cardio.done : entry.sets.some((x) => x.done))) out.push(entry)
    if (out.length >= count) break
  }
  return out
}

/** Find the latest finished session entry for an exercise, optionally scoped to a routine. */
export function latestEntryFor(sessions: Session[], exerciseId: number, routineId?: number, occurrence = 0): SessionEntry | undefined {
  return recentEntriesFor(sessions, exerciseId, routineId, 1, occurrence)[0]
}

/**
 * A starting weight for an exercise the routine leaves at 0, from anything logged for it before
 * (any routine). Same rep target as last time: reuse that weight. Otherwise 90% of the weight the
 * best recent set predicts for the target reps, rounded to a plate. Undefined with no history.
 *
 * The 10% haircut is there because an estimate carried into an unfamiliar rep range should err
 * light, but it must not undo the estimate itself: asking for FEWER reps than he already managed
 * at a weight cannot mean less weight, so his own load is the floor in that direction.
 */
export function suggestStartingWeight(sessions: Session[], exerciseId: number, reps: number, unit: Unit): number | undefined {
  const [latest] = recentEntriesFor(sessions, exerciseId, undefined, 1)
  if (!latest) return undefined
  const done = latest.sets.filter((s) => s.done && s.kind !== 'warmup' && s.weight > 0)
  if (done.length === 0) return undefined
  const heaviest = done.reduce((a, b) => (b.weight > a.weight ? b : a))
  if ((targetRepsOf(latest) ?? heaviest.reps) === reps) return heaviest.weight
  const best = Math.max(...done.map((s) => estimate1RM(s.weight, s.reps)))
  const atReps = reps <= 1 ? best : best / (1 + reps / 30)
  let suggested = roundToPlate(atReps * 0.9, unit)
  if (reps <= heaviest.reps) suggested = Math.max(suggested, heaviest.weight)
  return suggested > 0 ? suggested : undefined
}

export interface PlanPosition {
  week: number
  day: number
  index: number
  isDeload: boolean
  complete: boolean
}

/**
 * Where the user is in a plan, based on how many plan sessions they have finished.
 * Weeks and days are 1-based for display.
 */
export function planPosition(plan: Plan, finishedPlanSessions: number): PlanPosition {
  const perWeek = Math.max(plan.days.length, 1)
  const total = perWeek * plan.weeks
  const index = finishedPlanSessions
  if (index >= total) {
    return { week: plan.weeks, day: perWeek, index, isDeload: false, complete: true }
  }
  const week = Math.floor(index / perWeek) + 1
  const day = (index % perWeek) + 1
  const isDeload = plan.deloadEvery > 0 && week % plan.deloadEvery === 0
  return { week, day, index, isDeload, complete: false }
}

/** First plan index at or after `from` that holds a workout. Rest steps are passed over; returns the total when none is left. */
export function nextWorkoutIndex(plan: Plan, from: number): number {
  const perWeek = plan.days.length
  const total = perWeek * plan.weeks
  for (let i = Math.max(0, from); i < total; i++) if (plan.days[i % perWeek].routineId) return i
  return total
}

export interface WorkoutCount {
  /** 1-based place of this workout within its week, counting workouts only. */
  inWeek: number
  /** Workouts in each week. */
  perWeek: number
  /** Workouts before this one across the whole plan. */
  before: number
  /** Workouts in the whole plan. */
  total: number
}

/** Where a plan index sits when only workouts count, for "Workout 3 of 5". */
export function workoutCount(plan: Plan, index: number): WorkoutCount {
  const slots = plan.days.length
  const perWeek = plan.days.filter((d) => d.routineId).length
  const week = slots ? Math.floor(index / slots) : 0
  const inWeekBefore = plan.days.slice(0, slots ? index % slots : 0).filter((d) => d.routineId).length
  return { inWeek: inWeekBefore + 1, perWeek, before: week * perWeek + inWeekBefore, total: perWeek * plan.weeks }
}

export function sessionVolume(session: Session): number {
  return session.entries.reduce(
    (sum, e) => sum + e.sets.filter((s) => s.done && s.kind !== 'warmup').reduce((a, s) => a + s.reps * s.weight, 0),
    0,
  )
}

export function sessionSetCount(session: Session): number {
  return session.entries.reduce((sum, e) => sum + e.sets.filter((s) => s.done && s.kind !== 'warmup').length, 0)
}
