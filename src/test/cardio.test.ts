import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkoutsDB, seedIfEmpty } from '../db'
import { cardioFields, cardioMinutes, isCardio, summarizeCardio, usesFloors } from '../lib/cardio'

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

  it('asks a stair machine for floors, never for miles', () => {
    // A stairmaster console has no distance on it, so there is nothing to type in that box.
    expect(fieldsFor('Stair Climber')).toMatchObject({ floors: true, distance: false, speed: false, incline: false, level: true })
    expect(usesFloors({ name: 'Stepper' })).toBe(true)
    expect(usesFloors({ name: 'Stationary Bike' })).toBe(false)
  })

  it('asks a treadmill for speed and incline', () => {
    expect(fieldsFor('Incline Treadmill Walk')).toMatchObject({ distance: true, speed: true, incline: true, floors: false, level: false })
    expect(fieldsFor('Treadmill Run').speed).toBe(true)
  })

  it('asks everything else for distance and a level', () => {
    for (const name of ['Stationary Bike', 'Elliptical', 'Rowing Machine']) {
      expect(fieldsFor(name), name).toMatchObject({ distance: true, level: true, floors: false, speed: false, incline: false })
    }
  })

  it('reads floors back in the summary', () => {
    expect(summarizeCardio({ minutes: 30, floors: 120, level: 8, done: true }, 'lb')).toBe('30 min · 120 floors · level 8')
    expect(summarizeCardio({ minutes: 25, distance: 1.4, speed: 3.2, incline: 12, done: true }, 'lb')).toBe('25 min · 1.4 mi · 3.2 mph · 12%')
  })
})
