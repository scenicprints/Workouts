import { describe, expect, it } from 'vitest'
import { WorkoutsDB, seedIfEmpty } from '../db'
import { backupFileName, describeBackup } from '../lib/backup'
import { exportAll } from '../db'

describe('backup', () => {
  it('names the file by the local date', () => expect(backupFileName(new Date(2026, 11, 7, 23, 30))).toBe('workouts-backup-2026-12-07.json'))
  it('describes a backup with routines and a plan but no workouts', async () => {
    const database = new WorkoutsDB(`backup-${Math.random().toString(36).slice(2)}`)
    await seedIfEmpty(database)
    const routineId = (await database.routines.add({ name: 'Upper A', items: [], createdAt: 0, updatedAt: 0 })) as number
    await database.routines.add({ name: 'Lower A', items: [], createdAt: 0, updatedAt: 0 })
    await database.plans.add({ name: 'P', weeks: 1, deloadEvery: 0, active: true, cursor: 0, createdAt: 0, days: [{ label: 'Day 1', routineId }] })
    await database.sessions.add({ name: 'In progress', startedAt: 1, finishedAt: 0, entries: [] })
    const bundle = await exportAll(database)
    expect(describeBackup(bundle)).toBe(`${bundle.routines.length} routines, 1 plan, 0 workouts`)
  })
})
