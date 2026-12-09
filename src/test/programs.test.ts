import { describe, expect, it } from 'vitest'
import { validateProgram } from '../lib/importProgram'

/**
 * Guards every file in `docs/programs`, picked up the same way the app picks them up, so a new
 * program is covered the moment it is dropped in and there is no list here to update by hand.
 */
const FILES = import.meta.glob<unknown>('../../docs/programs/*.json', { eager: true, import: 'default' })
const ENTRIES = Object.entries(FILES).map(([path, program]) => ({ slug: path.split('/').pop()!.replace(/\.json$/i, ''), program }))

describe('shipped program files', () => {
  it('there is at least one', () => {
    expect(ENTRIES.length).toBeGreaterThan(0)
  })

  it.each(ENTRIES.map((e) => [e.slug, e.program] as const))('%s passes validation', (_slug, program) => {
    const v = validateProgram(program)
    expect(v.ok ? [] : v.errors).toEqual([])
  })

  it('at most one file is marked "mine", so the active plan is unambiguous', () => {
    const mine = ENTRIES.filter((e) => (e.program as { mine?: boolean }).mine === true)
    expect(mine.map((m) => m.slug).length).toBeLessThanOrEqual(1)
  })

  it.each(ENTRIES.map((e) => [e.slug, e.program] as const))('%s names every routine it schedules', (_slug, program) => {
    const p = program as { days: { routine: string | null }[]; routines: { name: string }[] }
    const defined = new Set(p.routines.map((r) => r.name))
    const scheduled = p.days.map((d) => d.routine).filter((r): r is string => r !== null)
    expect(scheduled.filter((r) => !defined.has(r))).toEqual([])
    expect([...defined].filter((r) => !scheduled.includes(r))).toEqual([])
  })
})
