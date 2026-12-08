import { beforeEach, describe, expect, it } from 'vitest'
import { WorkoutsDB, seedIfEmpty, topUpLibrary, type RoutineItem } from '../db'
import { applyDay1Swaps } from '../lib/oneTimeFixes'

let database: WorkoutsDB
beforeEach(async () => {
  database = new WorkoutsDB(`fix-${Math.random().toString(36).slice(2)}`)
  await seedIfEmpty(database)
  await topUpLibrary(database)
})

async function id(name: string) {
  return (await database.exercises.where('name').equals(name).first())!.id!
}
async function item(name: string, extra: Partial<RoutineItem> = {}): Promise<RoutineItem> {
  return { exerciseId: await id(name), sets: 3, reps: 8, restSec: 120, weight: 135, increment: 5, ...extra }
}
async function plan(dayOneItems: RoutineItem[], active = true) {
  const now = Date.now()
  const r1 = (await database.routines.add({ name: 'Push', items: dayOneItems, createdAt: now, updatedAt: now })) as number
  const r2 = (await database.routines.add({ name: 'Pull', items: [await item('Bench Press')], createdAt: now, updatedAt: now })) as number
  await database.plans.add({ name: 'P', weeks: 8, deloadEvery: 4, active, cursor: 3, createdAt: now, days: [{ label: 'Rest', routineId: null }, { label: 'Day 1', routineId: r1 }, { label: 'Day 2', routineId: r2 }] })
  return { r1, r2 }
}
const names = async (routineId: number) => {
  const r = await database.routines.get(routineId)
  return Promise.all(r!.items.map(async (it) => (await database.exercises.get(it.exerciseId))!.name))
}

describe('applyDay1Swaps', () => {
  it('moves day 1 to dumbbells, machine fly and cable skull crushers, keeping everything else', async () => {
    const { r1, r2 } = await plan([
      await item('Bench Press', { sets: 4, reps: 6, group: undefined }),
      await item('Overhead Press'),
      await item('Incline Bench Press'),
      await item('Cable Fly', { reps: 12 }),
      await item('Skull Crusher', { group: 'S1' }),
      await item('Lateral Raise', { group: 'S1', weight: 20 }),
    ])
    expect(await applyDay1Swaps(database)).toBe(5)
    expect(await names(r1)).toEqual(['Dumbbell Bench Press', 'Dumbbell Shoulder Press', 'Incline Dumbbell Press', 'Pec Deck', 'Cable Skull Crusher', 'Lateral Raise'])
    const r = (await database.routines.get(r1))!
    expect(r.items[0]).toMatchObject({ sets: 4, reps: 6, restSec: 120, weight: 0, increment: 5 })
    expect(r.items[3].reps).toBe(12)
    expect(r.items[4].group).toBe('S1')
    expect(r.items[5]).toMatchObject({ weight: 20, group: 'S1' })
    // Only day 1 changes.
    expect(await names(r2)).toEqual(['Bench Press'])
  })

  it('runs once', async () => {
    const { r1 } = await plan([await item('Bench Press'), await item('Overhead Press'), await item('Cable Fly')])
    expect(await applyDay1Swaps(database)).toBe(3)
    await database.routines.update(r1, { items: [await item('Bench Press'), await item('Overhead Press'), await item('Cable Fly')] })
    expect(await applyDay1Swaps(database)).toBe(0)
    expect(await names(r1)).toEqual(['Bench Press', 'Overhead Press', 'Cable Fly'])
  })

  it('leaves a day 1 that is not the push day alone', async () => {
    const { r1 } = await plan([await item('Bench Press'), await item('Leg Press'), await item('Lat Pulldown')])
    expect(await applyDay1Swaps(database)).toBe(0)
    expect(await names(r1)).toEqual(['Bench Press', 'Leg Press', 'Lat Pulldown'])
  })

  it('waits when no plan is active yet', async () => {
    const { r1 } = await plan([await item('Bench Press'), await item('Overhead Press'), await item('Cable Fly')], false)
    expect(await applyDay1Swaps(database)).toBe(0)
    await database.plans.toCollection().modify({ active: true })
    expect(await applyDay1Swaps(database)).toBe(3)
    expect(await names(r1)).toEqual(['Dumbbell Bench Press', 'Dumbbell Shoulder Press', 'Pec Deck'])
  })
})
