import { describe, expect, it } from 'vitest'
import { fillCardioVitals, healthStatus, isNativeApp, mergeDaily, onSessionFinished, syncHealth } from '../lib/health'
import type { SessionEntry } from '../db'
import type { CardioLog } from '../lib/cardio'

describe('health bridge on the web', () => {
  it('reports not native and never touches Health Connect', async () => {
    expect(isNativeApp()).toBe(false)
    expect(await healthStatus()).toMatchObject({ native: false, granted: false })
    expect(await syncHealth()).toMatchObject({ body: 0, daily: 0, vitals: 0, written: 0 })
    await expect(onSessionFinished(1)).resolves.toBeUndefined()
  })
})

describe('mergeDaily', () => {
  const stored = { date: 1, steps: 9000, sleepMin: 450, restingHr: 55 }

  it('keeps a reading the re-read did not return', () => {
    // The watch was off the wrist, so this read has the phone's steps and no sleep.
    expect(mergeDaily(stored, { date: 1, steps: 9100 })).toEqual({ date: 1, steps: 9100, sleepMin: 450, restingHr: 55, kcal: undefined, protein: undefined })
  })

  it('takes the new value when there is one', () => {
    expect(mergeDaily(stored, { date: 1, sleepMin: 300 }).sleepMin).toBe(300)
  })

  it('writes a fresh day as it stands', () => {
    expect(mergeDaily(undefined, { date: 2, sleepMin: 400 })).toMatchObject({ date: 2, sleepMin: 400, steps: undefined })
  })
})

describe('filling cardio blocks in from the watch', () => {
  const MIN = 60000
  const ago = (m: number) => Date.now() - m * MIN
  const walk = (cardio: CardioLog): SessionEntry => ({ exerciseId: 1, restSec: 0, increment: 0, sets: [], cardio })
  const lift: SessionEntry = { exerciseId: 2, restSec: 90, increment: 5, sets: [{ reps: 8, weight: 100, done: true, kind: 'work' }] }

  it('fills a block that was logged with nothing, and leaves the lift beside it alone', async () => {
    const entries = [lift, walk({ minutes: 25, loggedAt: ago(30), done: true })]
    const got = await fillCardioVitals(entries, async () => ({ hrAvg: 131.4, hrMax: 158.6, calories: 240.7 }))
    expect(got?.count).toBe(1)
    expect(got?.entries[1].cardio).toMatchObject({ hrAvg: 131, hrMax: 159, calories: 241, minutes: 25 })
    expect(got?.entries[0]).toBe(lift)
    // The array it was handed is untouched: the caller writes the one it gets back.
    expect(entries[1].cardio!.hrAvg).toBeUndefined()
  })

  it('never writes over a figure typed by hand', async () => {
    const entries = [walk({ minutes: 25, loggedAt: ago(30), hrAvg: 118, done: true })]
    expect(await fillCardioVitals(entries, async () => ({ hrAvg: 131, calories: 240 }))).toBeNull()
  })

  it('leaves a block that has not been logged yet', async () => {
    const entries = [walk({ minutes: 25, loggedAt: ago(30), done: false })]
    expect(await fillCardioVitals(entries, async () => ({ hrAvg: 131 }))).toBeNull()
  })

  it('says nothing changed when the watch has nothing', async () => {
    const entries = [walk({ minutes: 25, loggedAt: ago(30), done: true })]
    expect(await fillCardioVitals(entries, async () => ({}))).toBeNull()
  })

  it('keeps going when one read throws', async () => {
    const entries = [walk({ minutes: 25, loggedAt: ago(60), done: true }), walk({ minutes: 30, loggedAt: ago(30), done: true })]
    let first = true
    const got = await fillCardioVitals(entries, async () => {
      if (first) { first = false; throw new Error('Health Connect read failed') }
      return { calories: 300 }
    })
    expect(got?.count).toBe(1)
    expect(got?.entries[0].cardio!.calories).toBeUndefined()
    expect(got?.entries[1].cardio!.calories).toBe(300)
  })

  it('does not ask about a window with no clock behind it', async () => {
    const entries = [walk({ minutes: 25, done: true })]
    let asked = false
    expect(await fillCardioVitals(entries, async () => { asked = true; return { hrAvg: 131 } })).toBeNull()
    expect(asked).toBe(false)
  })
})
