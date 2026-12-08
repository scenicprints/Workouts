import { validateProgram, type ProgramFile } from './importProgram'

/**
 * Every program file in `docs/programs`, picked up at build time. Drop a new `.json` in that
 * folder and it appears in the app on the next build: there is no list to update by hand.
 */
const FILES = import.meta.glob<unknown>('../../docs/programs/*.json', { eager: true, import: 'default' })

export interface BuiltInProgram {
  /** File name without the extension, e.g. "fat-loss-upper-lower-12wk". A stable id across edits. */
  slug: string
  program: ProgramFile
  /** `"mine": true` in the file: the plan the app loads by itself, no tap needed. */
  mine: boolean
  /** Changes whenever the file's contents change, so an edited plan is noticed and re-imported. */
  hash: string
}

/** A file that is there but does not pass validation, so the page can say which and why. */
export interface BrokenProgram {
  slug: string
  errors: string[]
}

function slugOf(path: string): string {
  return path.split('/').pop()!.replace(/\.json$/i, '')
}

/** FNV-1a over the canonical JSON. Only needs to change when the file does. */
function fingerprint(value: unknown): string {
  const text = JSON.stringify(value) ?? ''
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0') + text.length.toString(16)
}

let cache: { ok: BuiltInProgram[]; broken: BrokenProgram[] } | null = null

function read(): { ok: BuiltInProgram[]; broken: BrokenProgram[] } {
  if (cache) return cache
  const ok: BuiltInProgram[] = []
  const broken: BrokenProgram[] = []
  for (const path of Object.keys(FILES).sort()) {
    const slug = slugOf(path)
    const raw = FILES[path]
    const v = validateProgram(raw)
    if (!v.ok) {
      broken.push({ slug, errors: v.errors })
      continue
    }
    ok.push({ slug, program: v.program, mine: v.program.mine === true, hash: fingerprint(raw) })
  }
  cache = { ok, broken }
  return cache
}

/** The valid programs that ship with the app, in file-name order, mine first. */
export function builtInPrograms(): BuiltInProgram[] {
  return [...read().ok].sort((a, b) => Number(b.mine) - Number(a.mine) || a.slug.localeCompare(b.slug))
}

export function brokenPrograms(): BrokenProgram[] {
  return read().broken
}

/** The one marked `"mine": true`, if any. Several is a mistake in the files; the first wins. */
export function myProgram(): BuiltInProgram | null {
  return read().ok.find((p) => p.mine) ?? null
}
