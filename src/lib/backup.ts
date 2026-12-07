import { Capacitor } from '@capacitor/core'
import { exportAll, type ExportBundle, type WorkoutsDB } from '../db'

/** workouts-backup-2026-12-07.json, by the local date. */
export function backupFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `workouts-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** What a backup holds, in words: "5 routines, 1 plan, 0 workouts". */
export function describeBackup(bundle: ExportBundle): string {
  const workouts = bundle.sessions.filter((s) => !!s.finishedAt).length
  return [plural(bundle.routines.length, 'routine'), plural(bundle.plans.length, 'plan'), plural(workouts, 'workout')].join(', ')
}

/**
 * Export everything: routines, plans, equipment, workouts, body and settings. In the Android app this
 * opens the share menu (Drive, Gmail, Files…), since a browser-style download does nothing there.
 * On the web it downloads the file. Returns what the backup holds, or null if the share was cancelled.
 */
export async function exportBackup(database?: WorkoutsDB): Promise<string | null> {
  const bundle = await exportAll(database)
  const text = JSON.stringify(bundle, null, 2)
  const name = backupFileName()
  if (Capacitor.isNativePlatform()) {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
    const { Share } = await import('@capacitor/share')
    const { uri } = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 })
    try {
      await Share.share({ title: 'Workouts backup', files: [uri], dialogTitle: 'Send your Workouts backup' })
    } catch (err) {
      if (/cancel/i.test((err as Error).message ?? '')) return null
      throw err
    }
  } else {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    URL.revokeObjectURL(url)
  }
  return describeBackup(bundle)
}
