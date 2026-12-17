import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkoutsDB, seedIfEmpty } from '../db'
import { cardioFields, cardioForMinutes, cardioMinutes, cardioWindow, isCardio, needsVitals, speedAndDistance, summarizeCardio, usesSteps } from '../lib/cardio'

let database: WorkoutsDB
vi.mock('../db', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../db')>()
  return { ...mod, get db() { return database } }
})
const sessions = await import('../lib/sessions')

beforeEach(async () => {
  database = new WorkoutsDB(`cardio-${Math.random().toString(36).slice(2)}`)
  await seedIfEmpty(database)
})

async function routine() {
  const bench = (await database.exercises.where('name').equals('Dumbbell Bench Press').first())!
  const walk = (await database.exercises.where('name').equals('Incline Treadmill Walk').first())!
  const id = await database.routines.add({
    name: 'Push',
    items: [
      { exerciseId: bench.id!, sets: 3, reps: 8, restSec: 120, weight: 50, increment: 5 },
      { exerciseId: walk.id!, sets: 1, reps: 25, restSec: 0, weight: 0, increment: 0 },
    ],
    createdAt: 0,
    updatedAt: 0,
  })
  return (await database.routines.get(id))!
}

describe('cardio', () => {
  it('ships cardio machines in the library', async () => {
    const walk = await database.exercises.where('name').equals('Incline Treadmill Walk').first()
    expect(isCardio(walk)).toBe(true)
    expect(isCardio(await database.exercises.where('name').equals('Bench Press').first())).toBe(false)
  })

  it('starts a cardio block with the routine minutes as its goal and no sets', async () => {
    const id = await sessions.startRoutineSession(await routine(), { unit: 'lb', readiness: false })
    const s = (await database.sessions.get(id))!
    expect(s.entries[1].sets).toEqual([])
    expect(s.entries[1].cardio).toMatchObject({ minutes: 25, targetMinutes: 25, done: false })
  })

  it('keeps finished cardio, drops unfinished cardio, and carries machine settings to next time', async () => {
    const r = await routine()
    const id = await sessions.startRoutineSession(r, { unit: 'lb', readiness: false })
    let s = (await database.sessions.get(id))!
    s.entries[0].sets[0].done = true
    s.entries[1].cardio = { ...s.entries[1].cardio!, minutes: 27, distance: 1.4, speed: 3.1, incline: 12, hrAvg: 128, done: true }
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)
    s = (await database.sessions.get(id))!
    expect(s.entries).toHaveLength(2)
    expect(cardioMinutes([s])).toBe(27)
    expect(summarizeCardio(s.entries[1].cardio!, 'lb')).toBe('27 min · 1.4 mi · 3.1 mph · 12% · 128 bpm')

    const next = (await database.sessions.get(await sessions.startRoutineSession(r, { unit: 'lb', readiness: false })))!
    expect(next.entries[1].cardio).toMatchObject({ minutes: 25, speed: 3.1, incline: 12, done: false })
    expect(next.entries[1].note).toMatch(/^Last time 27 min/)
    await sessions.discardSession(next.id!)

    const skipped = (await database.sessions.get(await sessions.startRoutineSession(r, { unit: 'lb', readiness: false })))!
    skipped.entries[0].sets[0].done = true
    await database.sessions.update(skipped.id!, { entries: skipped.entries })
    await sessions.finishSession(skipped.id!)
    expect((await database.sessions.get(skipped.id!))!.entries).toHaveLength(1)
  })
})

describe('what each machine can tell you', () => {
  const fieldsFor = (name: string) => cardioFields({ name })

  it('asks a stair machine for steps, never for miles', () => {
    // A stairmaster console has no distance on it, so there is nothing to type in that box.
    expect(fieldsFor('Stair Climber')).toMatchObject({ steps: true, distance: false, speed: false, incline: false, level: true })
    expect(usesSteps({ name: 'Stepper' })).toBe(true)
    expect(usesSteps({ name: 'Stationary Bike' })).toBe(false)
  })

  it('asks a treadmill for speed and incline', () => {
    expect(fieldsFor('Incline Treadmill Walk')).toMatchObject({ distance: true, speed: true, incline: true, steps: false, level: false })
    expect(fieldsFor('Treadmill Run').speed).toBe(true)
  })

  it('asks everything else for distance and a level', () => {
    for (const name of ['Stationary Bike', 'Elliptical', 'Rowing Machine']) {
      expect(fieldsFor(name), name).toMatchObject({ distance: true, level: true, steps: false, speed: false, incline: false })
    }
  })

  it('reads steps back in the summary', () => {
    expect(summarizeCardio({ minutes: 30, steps: 1450, level: 8, done: true }, 'lb')).toBe('30 min · 1450 steps · level 8')
    expect(summarizeCardio({ minutes: 25, distance: 1.4, speed: 3.2, incline: 12, done: true }, 'lb')).toBe('25 min · 1.4 mi · 3.2 mph · 12%')
  })
})

describe('the third number works itself out', () => {
  it('turns a distance into the speed it took', () => {
    expect(speedAndDistance(25, 'distance', 1.4)).toEqual({ distance: 1.4, speed: 3.36 })
    expect(speedAndDistance(60, 'distance', 3)).toEqual({ distance: 3, speed: 3 })
  })

  it('turns a speed into the distance it covers', () => {
    expect(speedAndDistance(25, 'speed', 3.4)).toEqual({ speed: 3.4, distance: 1.42 })
    expect(speedAndDistance(30, 'speed', 4)).toEqual({ speed: 4, distance: 2 })
  })

  it('never rounds the number that was typed in', () => {
    // 1.37 at 25 min is 3.288 mph. The speed rounds; the distance he entered does not.
    expect(speedAndDistance(25, 'distance', 1.37)).toEqual({ distance: 1.37, speed: 3.29 })
  })

  it('clears the pair when one of them is cleared', () => {
    expect(speedAndDistance(25, 'distance', 0)).toEqual({ distance: undefined, speed: undefined })
  })

  it('holds the typed number when there is no time to divide by', () => {
    expect(speedAndDistance(0, 'speed', 3.4)).toEqual({ speed: 3.4 })
  })

  it('redoes the calculated half when the minutes change, not the typed half', () => {
    const log = { minutes: 25, distance: 1.4, speed: 3.36, done: false }
    expect(cardioForMinutes(log, 30, 'distance')).toEqual({ minutes: 30, distance: 1.4, speed: 2.8 })
    expect(cardioForMinutes(log, 30, 'speed')).toEqual({ minutes: 30, speed: 3.36, distance: 1.68 })
  })

  it('uses a speed carried over from last time when neither has been touched', () => {
    expect(cardioForMinutes({ minutes: 0, speed: 3.2, done: false }, 30, null)).toEqual({ minutes: 30, speed: 3.2, distance: 1.6 })
    expect(cardioForMinutes({ minutes: 0, done: false }, 30, null)).toEqual({ minutes: 30 })
  })
})

describe('the window to ask the watch about', () => {
  const MIN = 60000

  it('uses the timer when there was one', () => {
    expect(cardioWindow({ minutes: 30, startedAt: 1000, endedAt: 1000 + 28 * MIN, done: true })).toEqual({ start: 1000, end: 1000 + 28 * MIN })
  })

  it('counts the minutes back from when it was logged, for a block that was never timed', () => {
    expect(cardioWindow({ minutes: 25, loggedAt: 100 * MIN, done: true })).toEqual({ start: 75 * MIN, end: 100 * MIN })
  })

  it('has nothing to ask for without a clock of any kind', () => {
    expect(cardioWindow({ minutes: 25, done: true })).toBeNull()
    expect(cardioWindow({ minutes: 0, loggedAt: 100 * MIN, done: true })).toBeNull()
  })

  it('ignores a timer that ran backwards', () => {
    expect(cardioWindow({ minutes: 20, startedAt: 90 * MIN, endedAt: 90 * MIN, loggedAt: 90 * MIN, done: true })).toEqual({ start: 70 * MIN, end: 90 * MIN })
  })
})

describe('whether a block is still waiting on the watch', () => {
  it('waits while it is logged and has neither figure', () => {
    expect(needsVitals({ minutes: 30, done: true })).toBe(true)
  })

  it('does not wait on a block that has not been logged', () => {
    expect(needsVitals({ minutes: 30, done: false })).toBe(false)
  })

  it('leaves a figure that is already there alone', () => {
    expect(needsVitals({ minutes: 30, hrAvg: 131, done: true })).toBe(false)
    expect(needsVitals({ minutes: 30, calories: 240, done: true })).toBe(false)
  })
})
