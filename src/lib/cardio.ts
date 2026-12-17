import type { Exercise, SessionEntry, Unit } from '../db'

/**
 * Cardio in a workout: the treadmill walk at the end of a session, the bike, the rower. A cardio
 * exercise is any exercise whose equipment is "Cardio". Its entry in a session carries a `cardio`
 * log (time, distance, speed or level, heart rate) instead of sets, so volume, progression and
 * PRs never count it.
 */
export interface CardioLog {
  /** Minutes done. Filled from the clock when the timer was used, editable either way. */
  minutes: number
  /** Minutes the routine asked for. */
  targetMinutes?: number
  /** Miles for lb users, kilometres for kg users. Not every machine reports one. */
  distance?: number
  /** Steps climbed, for a stair machine - which counts steps, not distance. */
  steps?: number
  /** mph or km/h, as the machine shows it. */
  speed?: number
  /** Treadmill incline, percent. */
  incline?: number
  /** Resistance level on a bike, elliptical, rower or stair machine. */
  level?: number
  /** From the watch for the timed window when available, else typed in. */
  hrAvg?: number
  hrMax?: number
  calories?: number
  /** Set when the timer was started and stopped. */
  startedAt?: number
  endedAt?: number
  /** When "Logged" was tapped. Untimed cardio has no other clock, and a later read needs one. */
  loggedAt?: number
  done: boolean
}

/**
 * The stretch of time to ask the watch about. The timer's own window when there was one; failing
 * that, the minutes entered, counted back from the moment it was logged. Null when neither is
 * known, which means there is nothing honest to ask for.
 */
export function cardioWindow(log: CardioLog): { start: number; end: number } | null {
  if (log.startedAt && log.endedAt && log.endedAt > log.startedAt) return { start: log.startedAt, end: log.endedAt }
  const end = log.endedAt ?? log.loggedAt
  if (!end || !(log.minutes > 0)) return null
  return { start: end - log.minutes * 60000, end }
}

/**
 * Whether this block is still waiting on the watch. Logging reads Health Connect straight away,
 * but a watch usually pushes its workout minutes later, so the first read comes back empty and
 * the numbers have to be picked up on a later sync. A figure typed by hand is never overwritten.
 */
export function needsVitals(log: CardioLog): boolean {
  return log.done && log.hrAvg === undefined && log.calories === undefined
}

export function isCardio(exercise: { equipment?: string } | undefined): boolean {
  return exercise?.equipment?.trim().toLowerCase() === 'cardio'
}

/** Treadmills and walks get speed and incline; machines with resistance get a level. */
export function usesIncline(exercise: { name: string } | undefined): boolean {
  return /treadmill|walk|run|jog/i.test(exercise?.name ?? '')
}

/** A stair machine counts the steps you climb. It has no distance to report, so none is asked for. */
export function usesSteps(exercise: { name: string } | undefined): boolean {
  return /stair|stepmill|stepper/i.test(exercise?.name ?? '')
}

export interface CardioFields {
  distance: boolean
  steps: boolean
  speed: boolean
  incline: boolean
  level: boolean
}

/**
 * Which numbers this machine can actually give you. Asking a stair climber for miles is asking
 * for something its console never shows, so the field is not there to be filled in.
 */
export function cardioFields(exercise: { name: string } | undefined): CardioFields {
  if (usesSteps(exercise)) return { distance: false, steps: true, speed: false, incline: false, level: true }
  if (usesIncline(exercise)) return { distance: true, steps: false, speed: true, incline: true, level: false }
  return { distance: true, steps: false, speed: false, incline: false, level: true }
}

/**
 * Minutes, distance and speed are two independent numbers and a third that follows from them.
 * Given the one just typed, work out its partner: 1.4 miles in 25 minutes is 3.36 mph, and
 * 3.4 mph for 25 minutes is 1.42 miles. The typed number comes back untouched - only its partner
 * is calculated, so nothing entered by hand gets rounded out from under it.
 */
export function speedAndDistance(minutes: number, typed: 'distance' | 'speed', value: number): Pick<CardioLog, 'distance' | 'speed'> {
  // Clearing one of the pair clears the other: a speed with no distance behind it is a leftover.
  if (!(value > 0)) return { distance: undefined, speed: undefined }
  const hours = minutes / 60
  if (!(hours > 0)) return typed === 'distance' ? { distance: value } : { speed: value }
  const round = (n: number) => Math.round(n * 100) / 100
  return typed === 'distance' ? { distance: value, speed: round(value / hours) } : { speed: value, distance: round(value * hours) }
}

/**
 * The time changed, so the derived half of the pair is stale. `typed` is the half entered by
 * hand, which is never the one recalculated. With neither touched yet, a speed carried over from
 * last time stands in, so putting the minutes in fills in the distance that implies.
 */
export function cardioForMinutes(log: CardioLog, minutes: number, typed: 'distance' | 'speed' | null): Partial<CardioLog> {
  const source = typed ?? (log.speed && !log.distance ? 'speed' : log.distance && !log.speed ? 'distance' : null)
  const value = source === 'distance' ? log.distance : source === 'speed' ? log.speed : undefined
  if (!source || !value) return { minutes }
  return { minutes, ...speedAndDistance(minutes, source, value) }
}

export const distanceUnit = (unit: Unit) => (unit === 'kg' ? 'km' : 'mi')
export const speedUnit = (unit: Unit) => (unit === 'kg' ? 'km/h' : 'mph')

/** A new cardio entry, carrying last time's settings so the machine can be set the same way. */
export function newCardioEntry(exercise: Exercise, targetMinutes: number, previous: SessionEntry | undefined, unit: Unit): SessionEntry {
  const last = previous?.cardio
  return {
    exerciseId: exercise.id!,
    restSec: 0,
    increment: 0,
    sets: [],
    cardio: { minutes: targetMinutes, targetMinutes, speed: last?.speed, incline: last?.incline, level: last?.level, done: false },
    note: last ? `Last time ${summarizeCardio(last, unit)}` : undefined,
  }
}

function num(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100)
}

/** "25 min · 1.4 mi · 3.2 mph · 12% · 128 bpm" */
export function summarizeCardio(c: CardioLog, unit: Unit = 'lb'): string {
  return [
    `${num(c.minutes)} min`,
    c.distance ? `${num(c.distance)} ${distanceUnit(unit)}` : null,
    c.steps ? `${num(c.steps)} steps` : null,
    c.speed ? `${num(c.speed)} ${speedUnit(unit)}` : null,
    c.incline ? `${num(c.incline)}%` : null,
    c.level ? `level ${num(c.level)}` : null,
    c.hrAvg ? `${Math.round(c.hrAvg)} bpm` : null,
    c.calories ? `${Math.round(c.calories)} kcal` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** An entry has work in it: a completed set, or finished cardio. */
export function entryHasWork(e: SessionEntry): boolean {
  return e.cardio ? e.cardio.done : e.sets.some((s) => s.done)
}
/** An entry still has something to do. */
export function entryUnfinished(e: SessionEntry): boolean {
  return e.cardio ? !e.cardio.done : e.sets.some((s) => !s.done)
}

/** Minutes of finished cardio across sessions. */
export function cardioMinutes(sessions: { entries: SessionEntry[] }[]): number {
  return sessions.reduce((a, s) => a + s.entries.reduce((b, e) => b + (e.cardio?.done ? e.cardio.minutes : 0), 0), 0)
}
