import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkoutsDB, seedIfEmpty, exportAll, importAll, topUpLibrary } from '../db'

/** Working sets only: the auto warm-up ramp is not what these tests are measuring. */
const noWarm = (s: { kind?: string }) => s.kind !== 'warmup'

// The sessions module uses the shared `db` singleton; point it at a fresh database per test.
let database: WorkoutsDB
vi.mock('../db', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../db')>()
  return { ...mod, get db() { return database } }
})

const sessions = await import('../lib/sessions')

beforeEach(async () => {
  database = new WorkoutsDB(`test-${Math.random().toString(36).slice(2)}`)
  await seedIfEmpty(database)
})

async function makeRoutine(cue?: string) {
  const squat = (await database.exercises.where('name').equals('Back Squat').first())!
  const id = await database.routines.add({
    name: 'A',
    items: [{ exerciseId: squat.id!, sets: 3, reps: 5, restSec: 120, weight: 60, increment: 2.5, cue }],
    createdAt: 0,
    updatedAt: 0,
  })
  return (await database.routines.get(id))!
}

describe('the warm-up ramp', () => {
  async function ramped(items: { name: string; sets?: number; weight: number; increment: number }[]) {
    const resolved = await Promise.all(items.map(async (x) => (await database.exercises.where('name').equals(x.name).first())!))
    const id = await database.routines.add({
      name: 'Upper',
      items: items.map((x, i) => ({ exerciseId: resolved[i].id!, sets: x.sets ?? 3, reps: 8, restSec: 90, weight: x.weight, increment: x.increment })),
      createdAt: 0,
      updatedAt: 0,
    })
    const started = await sessions.startRoutineSession((await database.routines.get(id))!)
    return (await database.sessions.get(started))!
  }
  const warm = (e: { sets: { kind?: string; weight: number; reps: number }[] }) => e.sets.filter((x) => x.kind === 'warmup').map((x) => [x.weight, x.reps])

  it('ramps the opener, the first lift of each new muscle, and nothing already warm', async () => {
    // Back Squat and Leg Press are both Legs; Bench Press is Chest.
    const s = await ramped([
      { name: 'Back Squat', weight: 60, increment: 2.5 },
      { name: 'Leg Press', weight: 200, increment: 10 },
      { name: 'Bench Press', weight: 80, increment: 5 },
    ])
    // Measured against the FIRST working set (52.5 and 70), not the top set the lift climbs to.
    expect(warm(s.entries[0])).toEqual([[27.5, 8], [40, 5]])
    expect(warm(s.entries[1])).toEqual([])
    expect(warm(s.entries[2])).toEqual([[55, 5]])
  })

  it('hands over to the working sets without going above them', async () => {
    const s = await ramped([{ name: 'Back Squat', weight: 60, increment: 2.5 }])
    expect(s.entries[0].sets.filter(noWarm).map((x) => [x.targetWeight, x.targetReps])).toEqual([[52.5, 8], [55, 8], [60, 8]])
    const all = s.entries[0].sets.map((x) => x.weight)
    expect(all).toEqual([...all].sort((a, b) => a - b))
  })

  it('has no ramp to build without a weight to ramp to', async () => {
    const s = await ramped([{ name: 'Back Squat', weight: 0, increment: 2.5 }])
    expect(warm(s.entries[0])).toEqual([])
  })

  it('skips a ramp the equipment cannot make lighter than the work set', async () => {
    // One step is the whole load: every percentage snaps back onto 10 kg, and a warm-up at the
    // working weight is the wall of identical numbers this is meant to break up.
    const s = await ramped([{ name: 'Back Squat', weight: 10, increment: 10 }])
    expect(warm(s.entries[0])).toEqual([])
  })
})

describe('working sets climb to a top set', () => {
  async function climbRoutine(sets = 3, reps = 6, backOffReps = 1, minReps?: number) {
    const press = (await database.exercises.where('name').equals('Leg Press').first())!
    const id = await database.routines.add({
      name: 'Heavy',
      items: [{ exerciseId: press.id!, sets, reps, minReps, restSec: 150, weight: 200, increment: 10, backOffReps }],
      createdAt: 0,
      updatedAt: 0,
    })
    return (await database.routines.get(id))!
  }
  const shapeOf = async (routine: Awaited<ReturnType<typeof climbRoutine>>) => {
    const id = await sessions.startRoutineSession(routine)
    const s = (await database.sessions.get(id))!
    return s.entries[0].sets.filter(noWarm).map((x) => [x.targetWeight, x.targetReps])
  }

  it('steps each set below the top down by 7%, on the grid', async () => {
    expect(await shapeOf(await climbRoutine())).toEqual([[170, 6], [190, 6], [200, 6]])
  })

  it('stretches the reps of the lighter sets, up to the top of the range', async () => {
    // A 6-8 range opening at 6: the lighter sets are worth more reps, but never more than 8.
    expect(await shapeOf(await climbRoutine(3, 8, 0, 6))).toEqual([[170, 8], [190, 7], [200, 6]])
  })

  it('ignores backOffReps, which the climb replaces', async () => {
    expect(await shapeOf(await climbRoutine(3, 6, 0))).toEqual(await shapeOf(await climbRoutine(3, 6, 2)))
  })

  it('has nothing to climb on a single set', async () => {
    expect(await shapeOf(await climbRoutine(1))).toEqual([[200, 6]])
  })

  it('climbs reps on the top set, and the rest follow it', async () => {
    const routine = await climbRoutine(3, 8, 0, 6)
    const first = await sessions.startRoutineSession(routine)
    const s = (await database.sessions.get(first))!
    s.entries[0].sets = s.entries[0].sets.map((x) => ({ ...x, reps: x.targetReps as number, done: true }))
    await database.sessions.update(first, { entries: s.entries })
    await sessions.finishSession(first)

    // The top set asked for 6 and got 6, so the top set asks for 7 next time - not the opening
    // set, which did 8 only because it was lighter.
    const next = await sessions.startRoutineSession(routine)
    const n = (await database.sessions.get(next))!
    expect(n.entries[0].sets.filter(noWarm).map((x) => [x.targetWeight, x.targetReps])).toEqual([[170, 8], [190, 8], [200, 7]])
  })

  it('adds weight once the top set reaches the top of the range, and the climb comes with it', async () => {
    const routine = await climbRoutine(3, 7, 0, 6) // a 6-7 range
    /** Train it exactly to target and finish, then report the next session's targets. */
    async function cleanSession() {
      const id = await sessions.startRoutineSession(routine)
      const s = (await database.sessions.get(id))!
      s.entries[0].sets = s.entries[0].sets.map((x) => ({ ...x, reps: x.targetReps as number, done: true }))
      await database.sessions.update(id, { entries: s.entries })
      await sessions.finishSession(id)
      return s.entries[0].sets.filter(noWarm).map((x) => [x.targetWeight, x.targetReps])
    }
    expect(await cleanSession()).toEqual([[170, 7], [190, 7], [200, 6]])
    // The top set climbs to the top of the range first.
    expect(await cleanSession()).toEqual([[170, 7], [190, 7], [200, 7]])
    // Only then does the weight go up, reps drop back to the bottom, and the whole climb moves.
    expect(await cleanSession()).toEqual([[180, 7], [200, 7], [210, 6]])
  })
})

describe('exercise cues', () => {
  it('copies the routine cue onto the session entry, where the workout screen shows it', async () => {
    const routine = await makeRoutine('Heels on a plate, as deep as you can.')
    const id = await sessions.startRoutineSession(routine)
    const s = (await database.sessions.get(id))!
    expect(s.entries[0].cue).toBe('Heels on a plate, as deep as you can.')
    // The app's own note about the target is separate, so a cue never overwrites it.
    expect(s.entries[0].note).toBeTruthy()
  })

  it('leaves it unset when the routine has none', async () => {
    const id = await sessions.startRoutineSession(await makeRoutine())
    expect((await database.sessions.get(id))!.entries[0].cue).toBeUndefined()
  })

  it('carries a cue onto a cardio entry too', async () => {
    const bike = (await database.exercises.where('name').equals('Stationary Bike').first())!
    const rid = await database.routines.add({
      name: 'C',
      items: [{ exerciseId: bike.id!, sets: 1, reps: 30, restSec: 0, weight: 0, increment: 0, cue: 'Zone 2, keep it conversational.' }],
      createdAt: 0,
      updatedAt: 0,
    })
    const id = await sessions.startRoutineSession((await database.routines.get(rid))!)
    const s = (await database.sessions.get(id))!
    expect(s.entries[0].cardio).toBeDefined()
    expect(s.entries[0].cue).toBe('Zone 2, keep it conversational.')
  })
})

describe('seed and backup', () => {
  it('seeds the library once and tags patterns', async () => {
    const before = await database.exercises.count()
    await seedIfEmpty(database)
    expect(await database.exercises.count()).toBe(before)
    expect(before).toBeGreaterThan(40)
    const squat = await database.exercises.where('name').equals('Back Squat').first()
    expect(squat).toMatchObject({ pattern: 'squat', compound: true })
  })
  it('tops up missing built-ins without duplicating', async () => {
    expect(await topUpLibrary(database)).toBe(0)
    await database.exercises.where('name').equals('Cable Fly').delete()
    expect(await topUpLibrary(database)).toBe(1)
  })
  it('round-trips an export including body entries', async () => {
    await database.routines.add({ name: 'R', items: [], createdAt: 0, updatedAt: 0 })
    await database.body.add({ date: 1, weight: 80 })
    const bundle = await exportAll(database)
    await database.routines.clear()
    await database.body.clear()
    await importAll(bundle, database)
    expect(await database.routines.count()).toBe(1)
    expect(await database.body.count()).toBe(1)
  })
  it('rejects garbage imports', async () => {
    await expect(importAll({ version: 9 } as never, database)).rejects.toThrow()
  })
})

describe('session lifecycle', () => {
  it('starts a routine session with targets from the routine', async () => {
    const routine = await makeRoutine()
    const id = await sessions.startRoutineSession(routine)
    const s = (await database.sessions.get(id))!
    expect(s.finishedAt).toBe(0)
    expect(s.entries[0].sets.filter(noWarm)).toHaveLength(3)
    expect(s.entries[0].sets.filter(noWarm).at(-1)!).toMatchObject({ targetWeight: 60, targetReps: 5, done: false, kind: 'work' })
  })

  it('refuses to start a second session while one is active', async () => {
    const routine = await makeRoutine()
    const a = await sessions.startRoutineSession(routine)
    const b = await sessions.startEmptySession()
    expect(b).toBe(a)
  })

  it('progresses the weight after a clean session and drops undone sets on finish', async () => {
    const routine = await makeRoutine()
    const id = await sessions.startRoutineSession(routine)
    const s = (await database.sessions.get(id))!
    // The last two work sets, so the top set - the one progression reads - is among them.
    const workCount = s.entries[0].sets.filter(noWarm).length
    let seen = 0
    s.entries[0].sets = s.entries[0].sets.map((x) => (x.kind === 'warmup' ? x : { ...x, done: seen++ >= workCount - 2 }))
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)
    const finished = (await database.sessions.get(id))!
    expect(finished.finishedAt).toBeGreaterThan(0)
    expect(finished.entries[0].sets.filter(noWarm)).toHaveLength(2)

    const next = await sessions.startRoutineSession(routine)
    const n = (await database.sessions.get(next))!
    expect(n.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(62.5)
  })

  it('ignores warm-up sets when judging progression', async () => {
    const routine = await makeRoutine()
    const id = await sessions.startRoutineSession(routine)
    const s = (await database.sessions.get(id))!
    s.entries[0].sets = [{ reps: 8, weight: 30, done: true, kind: 'warmup' }, ...s.entries[0].sets.map((x) => ({ ...x, done: true }))]
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)
    const next = await sessions.startRoutineSession(routine)
    expect((await database.sessions.get(next))!.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(62.5)
  })

  it('repeats the weight after a missed set', async () => {
    const routine = await makeRoutine()
    const id = await sessions.startRoutineSession(routine)
    const s = (await database.sessions.get(id))!
    s.entries[0].sets = s.entries[0].sets.map((x, i) => ({ ...x, done: true, reps: i === 2 ? 3 : 5 }))
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)
    const next = await sessions.startRoutineSession(routine)
    expect((await database.sessions.get(next))!.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(60)
  })

  it('walks a plan by cursor, with skip and jump under user control, and applies deloads', async () => {
    const routine = await makeRoutine()
    const planId = await database.plans.add({ name: 'P', weeks: 2, deloadEvery: 2, active: true, cursor: 0, createdAt: 0, days: [{ label: 'Mon', routineId: routine.id! }, { label: 'Wed', routineId: null }] })
    const plan = async () => (await database.plans.get(planId))!

    let next = await sessions.nextPlanWorkout()
    expect(next).toMatchObject({ week: 1, day: 1, isDeload: false, index: 0, total: 4, label: 'Workout 1 of 1' })

    const id = await sessions.startRoutineSession(routine, { plan: await plan() })
    const s = (await database.sessions.get(id))!
    expect(s).toMatchObject({ planId, planWeek: 1, planDay: 1 })
    s.entries[0].sets = s.entries[0].sets.map((x) => ({ ...x, done: true }))
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)
    expect((await plan()).cursor).toBe(1)
    expect((await plan()).startedAt).toBeGreaterThan(0)

    // The rest step is passed over: the next workout is week 2's, with nothing to tap through.
    next = await sessions.nextPlanWorkout()
    expect(next).toMatchObject({ week: 2, day: 1, index: 2, isDeload: true, label: 'Workout 1 of 1' })
    const deloadId = await sessions.startRoutineSession(routine, { plan: await plan() })
    // 62.5 after the win, then 90% rounded to a plate = 57.5
    expect((await database.sessions.get(deloadId))!.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(57.5)
    await sessions.discardSession(deloadId)

    await sessions.skipPlanDay(await plan())
    expect((await plan()).cursor).toBe(3)

    await sessions.jumpPlanTo(await plan(), 0)
    expect((await plan()).cursor).toBe(0)
    await sessions.jumpPlanTo(await plan(), 99)
    expect((await sessions.nextPlanWorkout())?.complete).toBe(true)
  })

  it('treats the plan as a sequence: rest steps never block, labels count workouts only', async () => {
    const routine = await makeRoutine()
    const days = [
      { label: 'Mon', routineId: routine.id! },
      { label: 'Tue', routineId: routine.id! },
      { label: 'Wed', routineId: routine.id! },
      { label: 'Thu', routineId: routine.id! },
      { label: 'Fri', routineId: routine.id! },
      { label: 'Sat', routineId: null },
      { label: 'Sun', routineId: null },
    ]
    const planId = (await database.plans.add({ name: 'P', weeks: 12, deloadEvery: 4, active: true, cursor: 4, createdAt: 0, days })) as number
    const plan = async () => (await database.plans.get(planId))!
    expect(await sessions.nextPlanWorkout()).toMatchObject({ week: 1, label: 'Workout 5 of 5' })

    const id = await sessions.startRoutineSession(routine, { plan: await plan(), readiness: false })
    await sessions.finishSession(id)
    expect((await plan()).cursor).toBe(5)
    // Saturday and Sunday are passed over.
    expect(await sessions.nextPlanWorkout()).toMatchObject({ week: 2, day: 1, index: 7, label: 'Workout 1 of 5' })

    const second = await sessions.startRoutineSession(routine, { plan: await plan(), readiness: false })
    expect(await database.sessions.get(second)).toMatchObject({ planWeek: 2, planDay: 1 })
    await sessions.finishSession(second)
    expect((await plan()).cursor).toBe(8)
    expect(await sessions.nextPlanWorkout()).toMatchObject({ week: 2, label: 'Workout 2 of 5' })
  })

  it('drops one set on deload weeks when the plan asks for it', async () => {
    const routine = await makeRoutine()
    const planId = await database.plans.add({ name: 'P', weeks: 1, deloadEvery: 1, deloadDropSet: true, active: true, cursor: 0, createdAt: 0, days: [{ label: 'Mon', routineId: routine.id! }] })
    const id = await sessions.startRoutineSession(routine, { plan: (await database.plans.get(planId))!, unit: 'kg' })
    const s = (await database.sessions.get(id))!
    expect(s.entries[0].sets.filter(noWarm)).toHaveLength(2)
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(55) // 60 x 0.9 = 54 -> 55 on 2.5 kg plates
  })

  it('suggests a starting weight from another routine when the weight is 0', async () => {
    const routine = await makeRoutine()
    const squat = routine.items[0].exerciseId
    await database.sessions.add({ name: 'Free', startedAt: 1, finishedAt: 2, entries: [{ exerciseId: squat, restSec: 90, increment: 2.5, sets: [{ reps: 5, weight: 80, done: true, targetReps: 5 }] }] })
    await database.routines.update(routine.id!, { items: [{ ...routine.items[0], weight: 0 }] })
    const id = await sessions.startRoutineSession((await database.routines.get(routine.id!))!, { unit: 'kg' })
    expect((await database.sessions.get(id))!.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(80)
  })

  it('drops 10% after two missed sessions in a row', async () => {
    const routine = await makeRoutine()
    for (let i = 0; i < 2; i++) {
      const id = await sessions.startRoutineSession(routine, { unit: 'kg' })
      const s = (await database.sessions.get(id))!
      s.entries[0].sets = s.entries[0].sets.map((x, j) => ({ ...x, done: true, reps: j === 2 ? 3 : 5 }))
      await database.sessions.update(id, { entries: s.entries })
      await sessions.finishSession(id)
    }
    const next = await sessions.startRoutineSession(routine, { unit: 'kg' })
    expect((await database.sessions.get(next))!.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(55)
  })
})

describe('readiness at session start', () => {
  const DAY = 86400000
  async function cleanSession(routine: Awaited<ReturnType<typeof makeRoutine>>) {
    const id = await sessions.startRoutineSession(routine, { unit: 'kg', readiness: false })
    const s = (await database.sessions.get(id))!
    s.entries[0].sets = s.entries[0].sets.map((x) => ({ ...x, done: true }))
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)
  }
  async function watchWeek(f: (ago: number) => { restingHr: number; sleepMin: number }) {
    const now = Date.now()
    await database.daily.clear()
    await database.daily.bulkPut(Array.from({ length: 28 }, (_, ago) => ({ date: now - ago * DAY - 1000, ...f(ago) })))
  }

  it('explains every target with a note and records the read on the session', async () => {
    const routine = await makeRoutine()
    await cleanSession(routine)
    await watchWeek(() => ({ restingHr: 55, sleepMin: 7.5 * 60 }))
    const id = await sessions.startRoutineSession(routine, { unit: 'kg' })
    const s = (await database.sessions.get(id))!
    expect(s.readiness).toMatchObject({ level: 'green', score: 100 })
    expect(s.entries[0].note).toBe('+2.5 kg after a clean session')
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(62.5)
  })

  it('holds a compound after a clean session when recovery is amber', async () => {
    const routine = await makeRoutine()
    await cleanSession(routine)
    await watchWeek((ago) => ({ restingHr: ago < 7 ? 61 : 55, sleepMin: 7.5 * 60 }))
    const id = await sessions.startRoutineSession(routine, { unit: 'kg' })
    const s = (await database.sessions.get(id))!
    expect(s.readiness?.level).toBe('amber')
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(60)
    expect(s.entries[0].note).toBe('Held: recovery amber')
    expect(s.entries[0].sets.filter(noWarm)).toHaveLength(3)
  })

  it('keeps every set when red while cutting, and still holds the weight', async () => {
    const routine = await makeRoutine()
    await cleanSession(routine)
    await watchWeek((ago) => ({ restingHr: ago < 7 ? 64 : 55, sleepMin: ago < 7 ? 5.5 * 60 : 7.5 * 60 }))
    // Weigh-ins trending down 0.6% a week: the body trend reads this as a cut.
    const now = Date.now()
    await database.body.bulkPut(Array.from({ length: 14 }, (_, ago) => ({ date: now - ago * DAY - 1000, weight: ago < 7 ? 100 : 100.6 })))
    const id = await sessions.startRoutineSession(routine, { unit: 'kg' })
    const s = (await database.sessions.get(id))!
    expect(s.readiness).toMatchObject({ level: 'red', keptSets: true })
    expect(s.entries[0].sets.filter(noWarm)).toHaveLength(3)
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(60)
    expect(s.entries[0].note).toBe('Held: recovery red')
  })

  it('drops a set when red, and deloads after two red weeks', async () => {
    const routine = await makeRoutine()
    await cleanSession(routine)
    await watchWeek((ago) => ({ restingHr: ago < 7 ? 64 : 55, sleepMin: ago < 7 ? 5.5 * 60 : 7.5 * 60 }))
    let id = await sessions.startRoutineSession(routine, { unit: 'kg' })
    let s = (await database.sessions.get(id))!
    expect(s.readiness).toMatchObject({ level: 'red' })
    expect(s.readiness?.earlyDeload).toBeUndefined()
    expect(s.entries[0].sets.filter(noWarm)).toHaveLength(2)
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(60)
    await sessions.discardSession(id)

    await watchWeek((ago) => ({ restingHr: ago < 14 ? 64 : 55, sleepMin: ago < 14 ? 5.5 * 60 : 7.5 * 60 }))
    id = await sessions.startRoutineSession(routine, { unit: 'kg' })
    s = (await database.sessions.get(id))!
    expect(s.readiness?.earlyDeload).toBe(true)
    expect(s.entries[0].sets.filter(noWarm)).toHaveLength(2)
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(55)
    expect(s.entries[0].note).toBe('Deload to 55 kg: two red weeks')
  })

  it('leaves everything alone when there is no data to read', async () => {
    const routine = await makeRoutine()
    await cleanSession(routine)
    const id = await sessions.startRoutineSession(routine, { unit: 'kg' })
    const s = (await database.sessions.get(id))!
    expect(s.readiness).toBeUndefined()
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(62.5)
  })
})

describe('equipment limits set on the exercise', () => {
  async function cleanSession(routine: Awaited<ReturnType<typeof makeRoutine>>) {
    const id = await sessions.startRoutineSession(routine, { unit: 'kg', readiness: false })
    const s = (await database.sessions.get(id))!
    s.entries[0].sets = s.entries[0].sets.map((x) => ({ ...x, done: true }))
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)
  }
  it('uses the set step and stops at the ceiling with reps climbing', async () => {
    const routine = await makeRoutine()
    const gearId = (await database.gear.add({ name: 'Rack', step: 5, max: 65, createdAt: 0 })) as number
    await database.exercises.update(routine.items[0].exerciseId, { gearId })
    await cleanSession(routine)
    let id = await sessions.startRoutineSession(routine, { unit: 'kg', readiness: false })
    let s = (await database.sessions.get(id))!
    expect(s.entries[0].sets.filter(noWarm).at(-1)!.targetWeight).toBe(65)
    expect(s.entries[0].increment).toBe(5)
    expect(s.entries[0].note).toBe('+5 kg after a clean session')
    s.entries[0].sets = s.entries[0].sets.map((x) => ({ ...x, done: true }))
    await database.sessions.update(id, { entries: s.entries })
    await sessions.finishSession(id)

    id = await sessions.startRoutineSession(routine, { unit: 'kg', readiness: false })
    s = (await database.sessions.get(id))!
    expect(s.entries[0].sets.filter(noWarm).at(-1)!).toMatchObject({ targetWeight: 65, targetReps: 6 })
    expect(s.entries[0].note).toBe('Maxed out at 65 kg: reps 5 → 6')
  })
})

describe('resetHistory', () => {
  it('deletes every session and puts plans back on week 1, keeping the rest', async () => {
    const routine = await makeRoutine()
    const gearId = (await database.gear.add({ name: 'Rack', step: 5, createdAt: 0 })) as number
    await database.exercises.update(routine.items[0].exerciseId, { gearId })
    const planId = (await database.plans.add({ name: 'P', weeks: 4, deloadEvery: 0, days: [{ label: 'Mon', routineId: routine.id! }], cursor: 3, startedAt: 123, active: true, createdAt: 0 })) as number
    const id = await sessions.startRoutineSession(routine, { unit: 'kg', readiness: false })
    await sessions.finishSession(id)
    await sessions.startRoutineSession(routine, { unit: 'kg', readiness: false })
    expect(await database.sessions.count()).toBe(2)

    const { resetHistory } = await import('../db')
    expect(await resetHistory(database)).toBe(2)
    expect(await database.sessions.count()).toBe(0)
    const plan = await database.plans.get(planId)
    expect(plan).toMatchObject({ cursor: 0, active: true })
    expect(plan?.startedAt).toBeUndefined()
    expect(await database.routines.count()).toBe(1)
    expect(await database.gear.count()).toBe(1)
    expect((await database.exercises.get(routine.items[0].exerciseId))?.gearId).toBe(gearId)
  })
})

describe('the same exercise twice in one routine', () => {
  async function topAndBackOff() {
    const bench = (await database.exercises.where('name').equals('Dumbbell Bench Press').first())!
    const id = await database.routines.add({
      name: 'Top and back-off',
      items: [
        { exerciseId: bench.id!, sets: 3, reps: 6, restSec: 180, weight: 200, increment: 5 },
        { exerciseId: bench.id!, sets: 1, reps: 12, restSec: 90, weight: 120, increment: 5 },
      ],
      createdAt: 0,
      updatedAt: 0,
    })
    return (await database.routines.get(id))!
  }
  const shape = (s: { entries: { sets: { kind?: string; targetWeight?: number; targetReps?: number }[] }[] }) =>
    s.entries.map((e) => e.sets.filter(noWarm).map((x) => [x.targetWeight, x.targetReps]))

  it('keeps the back-off row on its own weight instead of the top set\'s', async () => {
    const routine = await topAndBackOff()
    const first = await sessions.startRoutineSession(routine)
    const s1 = (await database.sessions.get(first))!
    expect(shape(s1)).toEqual([[[170, 6], [185, 6], [200, 6]], [[120, 12]]])

    s1.entries[0].sets = s1.entries[0].sets.map((x) => ({ ...x, weight: 200, reps: 6, done: true }))
    s1.entries[1].sets = s1.entries[1].sets.map((x) => ({ ...x, weight: 120, reps: 12, done: true }))
    await database.sessions.update(first, { entries: s1.entries })
    await sessions.finishSession(first)

    // Before this was fixed the back-off row read the top set's history and came back at 210x12,
    // heavier than the set above it. Each row now follows the weight it was actually trained at.
    const second = await sessions.startRoutineSession(routine)
    const [top, backOff] = shape((await database.sessions.get(second))!)
    expect(top).toEqual([[180, 6], [200, 6], [210, 6]])
    expect(backOff).toEqual([[130, 12]])
  })

  it('gives the second row no history of its own when only the first was trained', async () => {
    const routine = await topAndBackOff()
    const first = await sessions.startRoutineSession(routine)
    const s1 = (await database.sessions.get(first))!
    s1.entries[0].sets = s1.entries[0].sets.map((x) => ({ ...x, weight: 200, reps: 6, done: true }))
    await database.sessions.update(first, { entries: s1.entries })
    await sessions.finishSession(first)

    const [, backOff] = shape((await database.sessions.get(await sessions.startRoutineSession(routine)))!)
    expect(backOff).toEqual([[120, 12]]) // back to the routine's own seed, not the top set's 210
  })
})
