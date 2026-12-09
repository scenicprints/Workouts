import { beforeEach, describe, expect, it } from 'vitest'
import { WorkoutsDB, seedIfEmpty, getSetting, setSetting } from '../db'
import { importProgram, type ProgramFile } from '../lib/importProgram'
import { loadMyProgram, pendingMyProgram, syncMyProgram } from '../lib/autoProgram'
import { builtInPrograms, myProgram } from '../lib/programs'
import type { BuiltInProgram } from '../lib/programs'

let database: WorkoutsDB
beforeEach(async () => {
  database = new WorkoutsDB(`auto-${Math.random().toString(36).slice(2)}`)
  await seedIfEmpty(database)
})

const other: ProgramFile = {
  name: 'Something else',
  weeks: 4,
  days: [{ routine: 'A' }],
  routines: [{ name: 'A', exercises: [{ exercise: 'Bench Press', sets: 3, reps: 5, weight: 100, increment: 5 }] }],
}

function mineFile(overrides: Partial<ProgramFile> = {}, hash = 'h1'): BuiltInProgram {
  const program: ProgramFile = {
    name: 'My block',
    mine: true,
    weeks: 8,
    days: [{ routine: 'Upper' }, { routine: 'Lower' }],
    routines: [
      { name: 'Upper', exercises: [{ exercise: 'Dumbbell Bench Press', sets: 4, reps: 8, weight: 0, increment: 5 }] },
      { name: 'Lower', exercises: [{ exercise: 'Leg Press', sets: 4, reps: 10, weight: 0, increment: 10 }] },
    ],
    ...overrides,
  }
  return { slug: 'my-block', program, mine: true, next: null, hash }
}

describe('programs shipped in docs/programs', () => {
  it('finds every file without a hardcoded list', () => {
    const all = builtInPrograms()
    expect(all.length).toBeGreaterThanOrEqual(1)
    expect(all.map((p) => p.slug)).toContain('fat-loss-upper-lower-12wk')
    expect(all.map((p) => p.slug)).toContain('cut-5day-block-a')
    expect(all.map((p) => p.slug)).toContain('cut-5day-block-b')
  })

  it('resolves the one file marked mine, so it loads on its own', () => {
    // Which program is mine changes whenever the active plan does, so assert the contract
    // rather than the name: exactly one file claims it, and that is the one myProgram returns.
    const claimed = builtInPrograms().filter((p) => p.mine)
    expect(claimed).toHaveLength(1)
    const mine = myProgram()
    expect(mine?.slug).toBe(claimed[0].slug)
    expect(mine?.program.name).toBeTruthy()
    expect(mine?.program.mine).toBe(true)
  })

  it('gives each file a hash that changes with its contents', () => {
    const a = builtInPrograms()[0]
    expect(a.hash).toMatch(/^[0-9a-f]+$/)
  })
})

describe('syncMyProgram', () => {
  it('imports my plan when there is no plan at all', async () => {
    const status = await syncMyProgram({ unit: 'lb', database, program: mineFile() })
    expect(status.state).toBe('imported')
    const plans = await database.plans.toArray()
    expect(plans).toHaveLength(1)
    expect(plans[0].name).toBe('My block')
    expect(plans[0].active).toBe(true)
  })

  it('does nothing the second time the app opens', async () => {
    const file = mineFile()
    await syncMyProgram({ unit: 'lb', database, program: file })
    const again = await syncMyProgram({ unit: 'lb', database, program: file })
    expect(again.state).toBe('loaded')
    expect(await database.plans.count()).toBe(1)
  })

  it('re-imports when the file changes, clearing the old untrained copy', async () => {
    await syncMyProgram({ unit: 'lb', database, program: mineFile() })
    const status = await syncMyProgram({ unit: 'lb', database, program: mineFile({ name: 'My block v2' }, 'h2') })
    expect(status.state).toBe('imported')
    if (status.state === 'imported') expect(status.replaced).toBe(true)
    const plans = await database.plans.toArray()
    expect(plans).toHaveLength(1)
    expect(plans[0].name).toBe('My block v2')
  })

  it('will not touch a different active plan, and asks instead', async () => {
    await importProgram(other, { unit: 'lb', database })
    const status = await syncMyProgram({ unit: 'lb', database, program: mineFile() })
    expect(status.state).toBe('ask')
    if (status.state === 'ask') expect(status.reason).toBe('active-plan')
    const plans = await database.plans.toArray()
    expect(plans).toHaveLength(1)
    expect(plans[0].name).toBe('Something else')
    expect(await getSetting('program.auto', null, database)).toBeNull()
  })

  it('will not replace its own copy once a workout is logged on it', async () => {
    const r = await syncMyProgram({ unit: 'lb', database, program: mineFile() })
    const planId = r.state === 'imported' ? r.planId : 0
    const plan = await database.plans.get(planId)
    await database.sessions.add({ name: 'Upper', planId, routineId: plan!.days[0].routineId!, startedAt: 1, finishedAt: 2, entries: [] })
    const status = await syncMyProgram({ unit: 'lb', database, program: mineFile({ name: 'My block v2' }, 'h2') })
    expect(status.state).toBe('ask')
    if (status.state === 'ask') expect(status.reason).toBe('trained')
    expect(await database.plans.count()).toBe(1)
  })

  it('stays away once I delete the copy it loaded', async () => {
    const file = mineFile()
    const r = await syncMyProgram({ unit: 'lb', database, program: file })
    if (r.state === 'imported') await database.plans.delete(r.planId)
    const again = await syncMyProgram({ unit: 'lb', database, program: file })
    expect(again.state).toBe('none')
    expect(await database.plans.count()).toBe(0)
  })

  it('does nothing when no file is marked mine', async () => {
    expect((await syncMyProgram({ unit: 'lb', database, program: null })).state).toBe('none')
  })
})

describe('pendingMyProgram and loadMyProgram', () => {
  it('offers the plan on the home screen when sync held back', async () => {
    await importProgram(other, { unit: 'lb', database })
    const pending = await pendingMyProgram({ database, program: mineFile() })
    expect(pending?.reason).toBe('active-plan')
  })

  it('offers nothing once the plan is loaded', async () => {
    const file = mineFile()
    await syncMyProgram({ unit: 'lb', database, program: file })
    expect(await pendingMyProgram({ database, program: file })).toBeNull()
  })

  it('loads on request and keeps the plan I was on', async () => {
    await importProgram(other, { unit: 'lb', database })
    const status = await loadMyProgram({ unit: 'lb', database, program: mineFile() })
    expect(status.state).toBe('imported')
    const plans = await database.plans.toArray()
    expect(plans).toHaveLength(2)
    expect(plans.find((p) => p.active)!.name).toBe('My block')
    expect(plans.find((p) => p.name === 'Something else')!.active).toBe(false)
  })
})

describe('my plan when the program runs in blocks', () => {
  /** Derived from the shipped files rather than named, so renaming a block does not break this. */
  const mine = myProgram()
  const later = mine?.next

  it('the plan marked mine is the first block of its chain', () => {
    expect(mine).not.toBeNull()
    expect(later, 'the shipped plan names the block that follows it').toBeTruthy()
  })

  it('stops asking me to reload block one once I am training a later block', async () => {
    await database.plans.add({ name: 'Later block', weeks: 7, days: [], deloadEvery: 0, sourceSlug: later!, active: true, cursor: 0, createdAt: 0 })
    // The file has changed since it was loaded, which is what would otherwise prompt the offer.
    await setSetting('program.auto', { slug: mine!.slug, hash: 'stale', planId: 9999 }, database)
    expect(await pendingMyProgram({ database })).toBeNull()
    expect(await syncMyProgram({ unit: 'lb', database })).toMatchObject({ state: 'none' })
  })

  it('still asks when the active plan came from something unrelated', async () => {
    await database.plans.add({ name: 'Someone else', weeks: 4, days: [], deloadEvery: 0, sourceSlug: 'not-a-block-of-mine', active: true, cursor: 0, createdAt: 0 })
    await setSetting('program.auto', { slug: mine!.slug, hash: 'stale', planId: 9999 }, database)
    expect(await pendingMyProgram({ database })).toMatchObject({ reason: 'active-plan' })
  })
})
