import { beforeEach, describe, expect, it } from 'vitest'
import { WorkoutsDB, seedIfEmpty } from '../db'
import { importProgram, removeUntrainedPlans, validateProgram, type ProgramFile } from '../lib/importProgram'
import fatLoss from '../../docs/programs/fat-loss-upper-lower-12wk.json'

let database: WorkoutsDB
beforeEach(async () => {
  database = new WorkoutsDB(`import-${Math.random().toString(36).slice(2)}`)
  await seedIfEmpty(database)
})

const program: ProgramFile = {
  name: 'Test block',
  weeks: 4,
  deloadEvery: 4,
  unit: 'kg',
  days: [
    { label: 'Mon', routine: 'A' },
    { label: 'Wed', routine: null },
    { label: 'Fri', routine: 'A' },
  ],
  routines: [
    {
      name: 'A',
      exercises: [
        { exercise: 'bench press', sets: 4, reps: 6, weight: 80, increment: 2.5 },
        { exercise: 'Lateral Raise', sets: 3, reps: 15, minReps: 12, weight: 8, superset: 'S1' },
        { exercise: 'Face Pull', sets: 3, reps: 15, weight: 20, superset: 'S1' },
        { exercise: 'Banded Pull-Apart', sets: 2, reps: 20, muscle: 'Shoulders', equipment: 'Band' },
      ],
    },
  ],
}

describe('validateProgram', () => {
  it('accepts a good file', () => expect(validateProgram(program).ok).toBe(true))
  it('rejects a bad rep range', () => {
    const v = validateProgram({ ...program, routines: [{ name: 'A', exercises: [{ exercise: 'Bench Press', sets: 3, reps: 8, minReps: 8 }] }] })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.errors.join(' ')).toMatch(/minReps/)
  })
  it('accepts the fat-loss program a coach AI produced', () => expect(validateProgram(fatLoss)).toMatchObject({ ok: true }))
  it('explains problems', () => {
    const v = validateProgram({ ...program, days: [{ label: 'Monday', routine: 'B' }] })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.errors.join(' ')).toMatch(/routine "B"/)
  })
  it('takes any label, or none', () => {
    expect(validateProgram({ ...program, days: [{ label: 'Heavy day', routine: 'A' }, { routine: 'A' }] }).ok).toBe(true)
  })
  it('rejects a cue that is not text', () => {
    const v = validateProgram({ ...program, routines: [{ name: 'A', exercises: [{ exercise: 'Bench Press', sets: 3, reps: 8, cue: 7 }] }] })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.errors.join(' ')).toMatch(/"cue" must be text/)
  })
  it('rejects a back-off that would empty the last set', () => {
    const withBackOff = (backOffReps: unknown) => validateProgram({ ...program, routines: [{ name: 'A', exercises: [{ exercise: 'Leg Press', sets: 3, reps: 6, backOffReps }] }] })
    expect(withBackOff(1).ok).toBe(true)
    expect(withBackOff(5).ok).toBe(true)
    expect(withBackOff(6).ok).toBe(false) // nothing left to do
    expect(withBackOff(0).ok).toBe(false)
    expect(withBackOff(1.5).ok).toBe(false)
  })
  it('rejects a "next" that is not a slug', () => {
    expect(validateProgram({ ...program, next: '' }).ok).toBe(false)
    expect(validateProgram({ ...program, next: 7 }).ok).toBe(false)
    expect(validateProgram({ ...program, next: 'block-b' }).ok).toBe(true)
  })
})

describe('exercise cues', () => {
  const cued: ProgramFile = {
    name: 'Cued',
    weeks: 1,
    days: [{ routine: 'A' }],
    routines: [
      {
        name: 'A',
        exercises: [
          { exercise: 'Lat Pulldown', sets: 3, reps: 10, weight: 100, cue: '  Long wide bar, pronated, lean back 20 degrees.  ' },
          { exercise: 'Cable Curl', sets: 3, reps: 12, weight: 40, cue: '   ' },
          { exercise: 'Face Pull', sets: 3, reps: 15, weight: 30 },
        ],
      },
    ],
  }

  it('carries the back-off onto the item', async () => {
    const r = await importProgram({ ...program, routines: [{ name: 'A', exercises: [
      { exercise: 'Leg Press', sets: 3, reps: 8, minReps: 6, backOffReps: 1, weight: 100 },
      { exercise: 'Leg Extension', sets: 3, reps: 12, weight: 50 },
    ] }], days: [{ routine: 'A' }] }, { unit: 'lb', database })
    const items = (await database.routines.get(r.routineIds[0]))!.items
    expect(items[0].backOffReps).toBe(1)
    expect(items[1].backOffReps).toBeUndefined()
  })

  it('keeps the cue on the item, trimmed, and drops an empty one', async () => {
    const r = await importProgram(cued, { unit: 'lb', database })
    const routine = (await database.routines.get(r.routineIds[0]))!
    expect(routine.items[0].cue).toBe('Long wide bar, pronated, lean back 20 degrees.')
    expect(routine.items[1].cue).toBeUndefined()
    expect(routine.items[2].cue).toBeUndefined()
  })
})

describe('importProgram', () => {
  it('creates routines, exercises and an active plan, converting units', async () => {
    const r = await importProgram(program, { unit: 'lb', database })
    expect(r.createdExercises).toEqual(['Banded Pull-Apart'])
    expect(r.warnings).toEqual([])
    const plan = (await database.plans.get(r.planId))!
    expect(plan).toMatchObject({ active: true, cursor: 0, weeks: 4, deloadEvery: 4 })
    expect(plan.days).toHaveLength(2) // the rest entry is left out
    expect(plan.days[0].routineId).toBe(r.routineIds[0])
    expect(plan.days[0].label).toBe('Mon')
    const routine = (await database.routines.get(r.routineIds[0]))!
    expect(routine.items).toHaveLength(4)
    expect(routine.items[0].weight).toBeCloseTo(176.25, 1) // 80 kg → lb, plate-rounded
    expect(routine.items[1].minReps).toBe(12)
    expect(routine.items[0].minReps).toBeUndefined()
    expect(routine.items[1].group).toBeDefined()
    expect(routine.items[1].group).toBe(routine.items[2].group)
    expect(routine.items[3].group).toBeUndefined()
    expect(routine.items[3].increment).toBe(5)
  })
  it('imports the fat-loss program: 5 routines, 2 custom exercises, supersets intact', async () => {
    const r = await importProgram({ ...(fatLoss as ProgramFile), deloadDropSet: true }, { unit: 'lb', database })
    expect(r.createdExercises.sort()).toEqual(['Barbell Curl', 'Dumbbell Squat'])
    expect(r.warnings).toEqual([])
    expect(r.routineIds).toHaveLength(5)
    const plan = (await database.plans.get(r.planId))!
    expect(plan).toMatchObject({ weeks: 12, deloadEvery: 4, deloadDropSet: true })
    expect(plan.days.map((d) => d.routineId === null)).toEqual([false, false, false, false, false])
    const upperA = (await database.routines.get(r.routineIds[0]))!
    const groups = upperA.items.map((i) => i.group)
    expect(groups.filter(Boolean)).toHaveLength(2)
    expect(groups[5]).toBe(groups[6])
  })
  it('numbers workouts that come without a label', async () => {
    const r = await importProgram({ ...program, days: [{ routine: 'A' }, { routine: 'A' }] }, { unit: 'kg', database })
    expect((await database.plans.get(r.planId))!.days.map((d) => d.label)).toEqual(['Day 1', 'Day 2'])
  })
  it('drops a one-member superset with a warning', async () => {
    const r = await importProgram({ ...program, routines: [{ name: 'A', exercises: [{ exercise: 'Bench Press', sets: 3, reps: 5, superset: 'solo' }] }] }, { unit: 'kg', database })
    expect(r.warnings[0]).toMatch(/only one exercise/)
  })
})

describe('the fat-loss program as shipped', () => {
  const p = fatLoss as ProgramFile
  it('has no barbell squats or Bulgarian split squats', () => {
    const names = p.routines.flatMap((r) => r.exercises.map((e) => e.exercise.toLowerCase()))
    expect(names.filter((n) => /back squat|front squat|bulgarian/.test(n))).toEqual([])
  })
  it('has biceps on cable, dumbbell and barbell', async () => {
    await importProgram(p, { unit: 'lb', database })
    const curls = (await database.exercises.toArray()).filter((e) => ['Cable Curl', 'Hammer Curl', 'Barbell Curl'].includes(e.name))
    expect(curls.map((e) => e.equipment).sort()).toEqual(['Barbell', 'Cable', 'Dumbbell'])
  })
  it('lets the app run the deloads', () => expect(p).toMatchObject({ deloadEvery: 4, deloadDropSet: true }))
  it('names no weekdays', () => expect(JSON.stringify(p)).not.toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|Tuesday/))
})

describe('removeUntrainedPlans', () => {
  it('removes untrained plans and their routines, keeping anything trained, shared or loose', async () => {
    const add = (name: string) => database.routines.add({ name, items: [], createdAt: 0, updatedAt: 0 }) as Promise<number>
    const [push, pull, legs] = [await add('Push'), await add('Pull'), await add('Legs')]
    await add('Loose')
    const plan = (name: string, ids: number[]) => database.plans.add({ name, weeks: 1, deloadEvery: 0, active: false, cursor: 0, createdAt: 0, days: ids.map((id, i) => ({ label: `Day ${i + 1}`, routineId: id })) }) as Promise<number>
    const strength = await plan('Strength', [push, pull, legs])
    const trained = await plan('Trained', [legs])
    const keep = await plan('New', [push])
    await database.sessions.add({ name: 'Legs', startedAt: 1, finishedAt: 2, entries: [], routineId: legs, planId: trained })
    const gone = await removeUntrainedPlans(keep, database)
    expect(gone).toEqual({ plans: ['Strength'], routines: ['Pull'] })
    expect(await database.plans.get(strength)).toBeUndefined()
    expect((await database.routines.toArray()).map((r) => r.name).sort()).toEqual(['Legs', 'Loose', 'Push'])
  })
})
