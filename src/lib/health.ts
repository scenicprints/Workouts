import { Capacitor, registerPlugin } from '@capacitor/core'
import { db, getSetting, setSetting, type BodyEntry, type DailyEntry, type Session } from '../db'
import { cardioWindow, needsVitals, type CardioLog } from './cardio'

/**
 * Health Connect bridge. Only does anything inside the Android app; on the web every call is a no-op
 * and the UI shows a pointer to the APK instead.
 */
interface HealthConnectPlugin {
  isAvailable(): Promise<{ available: boolean; status: 'available' | 'update_required' | 'unavailable' }>
  hasPermissions(): Promise<{ granted: boolean; count: number; missing?: string[] }>
  requestHealthPermissions(): Promise<{ granted: boolean; count: number; missing?: string[] }>
  readBody(o: { since: number }): Promise<{ records: { type: 'weight' | 'fat' | 'lean'; time: number; value: number }[] }>
  readDaily(o: { since: number }): Promise<{ days: { date: number; steps?: number; sleepMin?: number; restingHr?: number; kcal?: number; protein?: number }[] }>
  readSessionVitals(o: { start: number; end: number }): Promise<{ hrAvg?: number; hrMax?: number; calories?: number }>
  writeSession(o: { start: number; end: number; title: string; notes?: string }): Promise<{ id: string }>
}

const HealthConnect = registerPlugin<HealthConnectPlugin>('HealthConnect')

export const isNativeApp = (): boolean => Capacitor.isNativePlatform()

/**
 * One day's health row, keeping anything already stored that this read did not return.
 *
 * Health Connect is re-read for the last two days on every sync, and a re-read can come back
 * thinner than the first: steps from the phone and no sleep, because the watch was not worn or
 * its records went somewhere else. Replacing the row wholesale would drop a reading the app had,
 * and a night dropped that way is indistinguishable downstream from a night never slept.
 */
export function mergeDaily(existing: DailyEntry | undefined, fresh: Partial<DailyEntry> & { date: number }): DailyEntry {
  return {
    date: fresh.date,
    steps: fresh.steps ?? existing?.steps,
    sleepMin: fresh.sleepMin ?? existing?.sleepMin,
    restingHr: fresh.restingHr ?? existing?.restingHr,
    kcal: fresh.kcal ?? existing?.kcal,
    protein: fresh.protein ?? existing?.protein,
  }
}

export interface HealthPrefs {
  enabled: boolean
  body: boolean
  daily: boolean
  vitals: boolean
  write: boolean
}

const DEFAULT_PREFS: HealthPrefs = { enabled: false, body: true, daily: true, vitals: true, write: true }

export const healthPrefs = {
  get: () => getSetting<HealthPrefs>('health.prefs', DEFAULT_PREFS),
  set: (p: HealthPrefs) => setSetting('health.prefs', p),
}

export interface HealthStatus {
  native: boolean
  available: boolean
  status: string
  /** Every permission the app asks for is granted. */
  granted: boolean
  /** Plain names of the permissions not granted ("nutrition"), so the UI can ask for just those. */
  missing: string[]
}

export async function healthStatus(): Promise<HealthStatus> {
  if (!isNativeApp()) return { native: false, available: false, status: 'web', granted: false, missing: [] }
  const a = await HealthConnect.isAvailable()
  if (!a.available) return { native: true, available: false, status: a.status, granted: false, missing: [] }
  const p = await HealthConnect.hasPermissions()
  return { native: true, available: true, status: a.status, granted: p.granted, missing: p.missing ?? [] }
}

/**
 * Ask Health Connect for every permission. Connected means the core reads were granted: a newer
 * permission the user declined (nutrition, say) leaves the rest of the sync working and is reported
 * through `healthStatus().missing`.
 */
export async function connectHealth(): Promise<boolean> {
  const r = await HealthConnect.requestHealthPermissions()
  const missing = r.missing ?? (r.granted ? [] : ['some permissions'])
  const core = r.granted || (missing.length > 0 && missing.length <= 2 && missing.every((m) => m === 'nutrition' || m === 'writing workouts'))
  if (core) await healthPrefs.set({ ...(await healthPrefs.get()), enabled: true })
  return core
}

function dayStart(ts: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

const DAY = 86400000

export interface HealthSyncReport {
  body: number
  daily: number
  vitals: number
  written: number
  at: number
}

/** Pull everything new from Health Connect and push unsent sessions. Safe to call often. */
export async function syncHealth(options: { full?: boolean } = {}): Promise<HealthSyncReport> {
  const prefs = await healthPrefs.get()
  const report: HealthSyncReport = { body: 0, daily: 0, vitals: 0, written: 0, at: Date.now() }
  if (!isNativeApp() || !prefs.enabled) return report
  const lastSync = options.full ? 0 : await getSetting<number>('health.lastSync', 0)
  const now = Date.now()

  if (prefs.body) {
    // Re-read a few days of overlap so late-arriving scale syncs still land.
    const since = lastSync ? lastSync - 3 * DAY : now - 365 * DAY
    const { records } = await HealthConnect.readBody({ since })
    const byDay = new Map<number, Partial<BodyEntry>>()
    for (const r of records.sort((a, b) => a.time - b.time)) {
      const date = dayStart(r.time)
      const cur = byDay.get(date) ?? {}
      if (r.type === 'weight') cur.weight = Math.round(r.value * 10) / 10
      if (r.type === 'fat') cur.bodyFat = Math.round(r.value * 10) / 10
      if (r.type === 'lean') cur.leanMass = Math.round(r.value * 10) / 10
      byDay.set(date, cur)
    }
    const unit = await getSetting<'kg' | 'lb'>('unit', 'lb')
    for (const [date, patch] of byDay) {
      const existing = await db.body.where('date').equals(date).first()
      const toUnit = (kg: number | undefined) => (kg === undefined ? undefined : unit === 'lb' ? Math.round(kg * 2.2046226218 * 10) / 10 : kg)
      const merged: BodyEntry = {
        ...(existing ?? { date }),
        weight: toUnit(patch.weight) ?? existing?.weight,
        bodyFat: patch.bodyFat ?? existing?.bodyFat,
        leanMass: toUnit(patch.leanMass) ?? existing?.leanMass,
        source: 'health',
      }
      await db.body.put(merged)
      report.body++
    }
  }

  if (prefs.daily) {
    const since = lastSync ? lastSync - 2 * DAY : now - 90 * DAY
    const { days } = await HealthConnect.readDaily({ since })
    const fresh = days.filter((d) => d.steps !== undefined || d.sleepMin !== undefined || d.restingHr !== undefined || d.kcal !== undefined || d.protein !== undefined)
    // Every sync re-reads the last two days, and a re-read can come back with only some of what
    // the day had: steps from the phone and no sleep, because the watch was not worn or its
    // records went elsewhere. Writing that row whole would erase a reading already stored, and a
    // night erased this way reads downstream as a night that never happened. Merge, like body.
    const rows: DailyEntry[] = []
    for (const d of fresh) {
      const date = dayStart(d.date)
      rows.push(mergeDaily(await db.daily.get(date), { ...d, date }))
    }
    if (rows.length) await db.daily.bulkPut(rows)
    report.daily = rows.length
  }

  if (prefs.vitals || prefs.write) {
    const recent = await db.sessions.filter((s) => !!s.finishedAt && s.finishedAt > now - 30 * DAY && s.entries.length > 0).toArray()
    for (const s of recent) {
      const patch: Partial<typeof s> = {}
      if (prefs.vitals && s.hrAvg === undefined) {
        try {
          const v = await HealthConnect.readSessionVitals({ start: s.startedAt, end: s.finishedAt! })
          if (v.hrAvg !== undefined || v.calories !== undefined) {
            patch.hrAvg = v.hrAvg
            patch.hrMax = v.hrMax
            patch.calories = v.calories === undefined ? undefined : Math.round(v.calories)
            report.vitals++
          }
        } catch {
          // keep going; the next sync will try again
        }
      }
      // Cardio blocks get their own windows. The read when the block was logged almost always
      // comes back empty - the watch pushes its workout minutes later - so this is the pass that
      // actually fills them in, and it keeps trying for as long as the session is in range.
      if (prefs.vitals) {
        const filled = await fillCardioVitals(s.entries)
        if (filled) {
          patch.entries = filled.entries
          report.vitals += filled.count
        }
      }
      if (prefs.write && !s.healthId) {
        try {
          const w = await HealthConnect.writeSession({ start: s.startedAt, end: s.finishedAt!, title: s.name, notes: s.notes })
          patch.healthId = w.id || 'written'
          report.written++
        } catch {
          // ignore; retried next sync
        }
      }
      if (Object.keys(patch).length) await db.sessions.update(s.id!, patch)
    }
  }

  await setSetting('health.lastSync', report.at)
  return report
}

/**
 * Ask the watch about every cardio block still missing its numbers. Returns the rebuilt entries
 * and how many were filled, or null when nothing changed. A number typed by hand is left alone.
 */
export async function fillCardioVitals(
  entries: Session['entries'],
  /** The read, injectable so the merge can be tested without Health Connect. */
  read: (w: { start: number; end: number }) => Promise<{ hrAvg?: number; hrMax?: number; calories?: number }> = (w) => HealthConnect.readSessionVitals(w),
): Promise<{ entries: Session['entries']; count: number } | null> {
  let out: Session['entries'] | null = null
  let count = 0
  for (let i = 0; i < entries.length; i++) {
    const log = entries[i].cardio
    if (!log || !needsVitals(log)) continue
    const window = cardioWindow(log)
    if (!window || window.end > Date.now()) continue
    try {
      const v = await read(window)
      const fill: Partial<CardioLog> = {}
      if (v.hrAvg !== undefined && log.hrAvg === undefined) fill.hrAvg = Math.round(v.hrAvg)
      if (v.hrMax !== undefined && log.hrMax === undefined) fill.hrMax = Math.round(v.hrMax)
      if (v.calories !== undefined && log.calories === undefined) fill.calories = Math.round(v.calories)
      if (Object.keys(fill).length === 0) continue
      out ??= [...entries]
      out[i] = { ...entries[i], cardio: { ...log, ...fill } }
      count++
    } catch {
      // keep going; the next sync will try again
    }
  }
  return out ? { entries: out, count } : null
}

/** Called right after a workout is finished: attach watch vitals and write it to Health Connect. */
export async function onSessionFinished(sessionId: number): Promise<void> {
  if (!isNativeApp()) return
  const prefs = await healthPrefs.get()
  if (!prefs.enabled) return
  const s = await db.sessions.get(sessionId)
  if (!s?.finishedAt) return
  const patch: Partial<typeof s> = {}
  if (prefs.vitals) {
    try {
      const v = await HealthConnect.readSessionVitals({ start: s.startedAt, end: s.finishedAt })
      patch.hrAvg = v.hrAvg
      patch.hrMax = v.hrMax
      patch.calories = v.calories === undefined ? undefined : Math.round(v.calories)
    } catch {
      // vitals are a bonus
    }
  }
  if (prefs.write && s.entries.length > 0) {
    try {
      const w = await HealthConnect.writeSession({ start: s.startedAt, end: s.finishedAt, title: s.name, notes: s.notes })
      patch.healthId = w.id || 'written'
    } catch {
      // retried by the next sync
    }
  }
  if (Object.keys(patch).length) await db.sessions.update(sessionId, patch)
}

/**
 * Heart rate and calories from the watch for one stretch of a workout (a timed cardio block).
 * Null on the web, with Health Connect off or vitals turned off, or when the read fails.
 */
export async function vitalsFor(start: number, end: number): Promise<{ hrAvg?: number; hrMax?: number; calories?: number } | null> {
  if (!isNativeApp() || end <= start) return null
  try {
    const prefs = await healthPrefs.get()
    if (!prefs.enabled || !prefs.vitals) return null
    return await HealthConnect.readSessionVitals({ start, end })
  } catch {
    return null
  }
}
