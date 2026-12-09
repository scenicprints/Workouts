import { describe, expect, it } from 'vitest'
import { validateProgram } from '../lib/importProgram'
import { blocksAfter, brokenPrograms, nextBlockOf } from '../lib/programs'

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

  it('every "next" points at a file that is really there', () => {
    const slugs = new Set(ENTRIES.map((e) => e.slug))
    const links = ENTRIES.map((e) => ({ slug: e.slug, next: (e.program as { next?: string }).next })).filter((l) => l.next !== undefined)
    expect(links.filter((l) => !slugs.has(l.next!))).toEqual([])
    expect(links.filter((l) => l.next === l.slug)).toEqual([])
    // A bad link is reported rather than swallowed, so the import page can say which file is wrong.
    expect(brokenPrograms()).toEqual([])
    for (const l of links) expect(nextBlockOf(l.slug)?.slug).toBe(l.next)
  })

  it('no chain of blocks loops back on itself', () => {
    for (const e of ENTRIES) {
      const after = blocksAfter(e.slug)
      expect(after).not.toContain(e.slug)
      expect(new Set(after).size).toBe(after.length)
    }
  })

  it.each(ENTRIES.map((e) => [e.slug, e.program] as const))('%s names every routine it schedules', (_slug, program) => {
    const p = program as { days: { routine: string | null }[]; routines: { name: string }[] }
    const defined = new Set(p.routines.map((r) => r.name))
    const scheduled = p.days.map((d) => d.routine).filter((r): r is string => r !== null)
    expect(scheduled.filter((r) => !defined.has(r))).toEqual([])
    expect([...defined].filter((r) => !scheduled.includes(r))).toEqual([])
  })
})
