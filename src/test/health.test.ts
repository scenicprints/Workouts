import { describe, expect, it } from 'vitest'
import { healthStatus, isNativeApp, mergeDaily, onSessionFinished, syncHealth } from '../lib/health'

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
