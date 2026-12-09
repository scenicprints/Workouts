import { beforeEach, describe, expect, it } from 'vitest'
import { WorkoutsDB, seedIfEmpty } from '../db'
import { importProgram, type ProgramFile } from '../lib/importProgram'
import { loadNextBlock, pendingNextBlock, planComplete } from '../lib/blocks'
import type { BuiltInProgram } from '../lib/programs'

let database: WorkoutsDB
beforeEach(async () => {
  database = new WorkoutsDB(`blocks-${Math.random().toString(36).slice(2)}`)
  await seedIfEmpty(database)
})

const blockA: ProgramFile = {
  name: 'Block A',
  weeks: 2,
  next: 'block-b',
  days: [{ routine: 'A' }, { routine: 'B' }],
  routines: [
    { name: 'A', exercises: [{ exercise: 'Bench Press', sets: 3, reps: 8, weight: 100, increment: 5 }] },
    { name: 'B', exercises: [{ exercise: 'Leg Press', sets: 3, reps: 10, weight: 200, increment: 10 }] },
  ],
}

const blockB: BuiltInProgram = {
  slug: 'block-b',
  mine: false,
  next: null,
  hash: 'b1',
  program: {
    name: 'Block B',
    weeks: 2,
    days: [{ routine: 'C' }],
    routines: [{ name: 'C', exercises: [{ exercise: 'Machine Chest Press', sets: 3, reps: 10, weight: 0, increment: 10 }] }],
  },
}

/** Stands in for the `next` links between the real files in docs/programs. */
const resolve = (slug: string | undefined) => (slug === 'block-a' ? blockB : null)

async function loadBlockA() {
  const { planId } = await importProgram(blockA, { unit: 'lb', database, slug: 'block-a' })
  return (await database.plans.get(planId))!
}

/** Walk the plan's cursor to the end, as finishing every workout would. */
async function finishPlan(planId: number) {
  const plan = (await database.plans.get(planId))!
  await database.plans.update(planId, { cursor: plan.days.length * plan.weeks })
}

describe('a plan that came from a program file', () => {
  it('remembers which file, so the app knows what follows it', async () => {
    const plan = await loadBlockA()
    expect(plan.sourceSlug).toBe('block-a')
  })

  it('leaves the slug unset when a program is pasted in rather than shipped', async () => {
    const { planId } = await importProgram(blockA, { unit: 'lb', database })
    expect((await database.plans.get(planId))!.sourceSlug).toBeUndefined()
  })
})

describe('offering the next block', () => {
  it('offers nothing while there are workouts left', async () => {
    const plan = await loadBlockA()
    expect(planComplete(plan)).toBe(false)
    expect(await pendingNextBlock({ database, resolve })).toBeNull()
  })

  it('offers the next block once every workout is logged', async () => {
    const plan = await loadBlockA()
    await finishPlan(plan.id!)
    expect(planComplete((await database.plans.get(plan.id!))!)).toBe(true)
    const pending = await pendingNextBlock({ database, resolve })
    expect(pending?.program.slug).toBe('block-b')
    expect(pending?.finished.id).toBe(plan.id)
  })

  it('offers nothing when the finished plan names no block after it', async () => {
    const plan = await loadBlockA()
    await finishPlan(plan.id!)
    expect(await pendingNextBlock({ database, resolve: () => null })).toBeNull()
  })

  it('offers nothing when no plan is active', async () => {
    const plan = await loadBlockA()
    await finishPlan(plan.id!)
    await database.plans.update(plan.id!, { active: false })
    expect(await pendingNextBlock({ database, resolve })).toBeNull()
  })
})

describe('starting the next block', () => {
  it('makes it active, tags it with its slug, and keeps the finished plan', async () => {
    const first = await loadBlockA()
    await finishPlan(first.id!)
    const loaded = await loadNextBlock({ unit: 'lb', database, resolve })
    expect(loaded?.program.slug).toBe('block-b')

    const plans = await database.plans.toArray()
    expect(plans).toHaveLength(2)
    const now = plans.find((p) => p.id === loaded!.planId)!
    expect(now).toMatchObject({ name: 'Block B', sourceSlug: 'block-b', active: true, cursor: 0 })
    expect(plans.find((p) => p.id === first.id)).toMatchObject({ active: false })
  })

  it('does nothing when there is nothing to start', async () => {
    await loadBlockA()
    expect(await loadNextBlock({ unit: 'lb', database, resolve })).toBeNull()
    expect(await database.plans.count()).toBe(1)
  })
})
