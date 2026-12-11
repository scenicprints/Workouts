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
  /** Floors or flights, for a stair machine - which measures climbing, not distance. */
  floors?: number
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
  done: boolean
}

export function isCardio(exercise: { equipment?: string } | undefined): boolean {
  return exercise?.equipment?.trim().toLowerCase() === 'cardio'
}

/** Treadmills and walks get speed and incline; machines with resistance get a level. */
export function usesIncline(exercise: { name: string } | undefined): boolean {
  return /treadmill|walk|run|jog/i.test(exercise?.name ?? '')
}

/** A stair machine counts floors climbed. It has no distance to report, so none is asked for. */
export function usesFloors(exercise: { name: string } | undefined): boolean {
  return /stair|stepmill|stepper/i.test(exercise?.name ?? '')
}

export interface CardioFields {
  distance: boolean
  floors: boolean
  speed: boolean
  incline: boolean
  level: boolean
}

/**
 * Which numbers this machine can actually give you. Asking a stair climber for miles is asking
 * for something its console never shows, so the field is not there to be filled in.
 */
export function cardioFields(exercise: { name: string } | undefined): CardioFields {
  if (usesFloors(exercise)) return { distance: false, floors: true, speed: false, incline: false, level: true }
  if (usesIncline(exercise)) return { distance: true, floors: false, speed: true, incline: true, level: false }
  return { distance: true, floors: false, speed: false, incline: false, level: true }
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
    c.floors ? `${num(c.floors)} floors` : null,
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
