import { db, getSetting, setSetting, type WorkoutsDB } from '../db'

/**
 * Changes Kevin asked for to the plan on his phone, applied once by the app itself after an update.
 * His plan lives only on the phone, so this is the way to change it without him editing it by hand.
 * Each fix runs once (a settings flag remembers it) and touches nothing it does not recognise.
 */

/**
 * 8 Dec 2026: on day 1 of the active plan, bench, overhead press and incline bench move to
 * dumbbells, the cable fly moves to the machine (Pec Deck) and skull crushers move to the cable.
 * Sets, reps, rest and supersets stay; the start weight goes back to 0 so the first session on the
 * new equipment suggests one instead of carrying a barbell number over.
 */
export const DAY1_SWAPS: Record<string, string> = {
  'bench press': 'Dumbbell Bench Press',
  'overhead press': 'Dumbbell Shoulder Press',
  'incline bench press': 'Incline Dumbbell Press',
  'cable fly': 'Pec Deck',
  'skull crusher': 'Cable Skull Crusher',
}
const DAY1_FLAG = 'fix.day1-dumbbells-2026-12-08'

/**
 * Returns how many exercises were swapped. Only runs on a day-1 routine that has at least three of
 * the five lifts, so it cannot land on some other routine by accident. With no active plan yet it
 * waits for a later start rather than marking itself done.
 */
export async function applyDay1Swaps(database: WorkoutsDB = db): Promise<number> {
  if (await getSetting<boolean>(DAY1_FLAG, false, database)) return 0
  const plan = (await database.plans.toArray()).find((p) => p.active)
  const routineId = plan?.days.find((d) => d.routineId != null)?.routineId
  if (!plan || routineId == null) return 0
  const routine = await database.routines.get(routineId)
  if (!routine) return 0

  const exercises = await database.exercises.toArray()
  const byId = new Map(exercises.map((e) => [e.id!, e]))
  const byName = new Map(exercises.map((e) => [e.name.toLowerCase(), e]))
  const hits = routine.items.filter((it) => DAY1_SWAPS[byId.get(it.exerciseId)?.name.toLowerCase() ?? ''])
  if (hits.length < 3) {
    await setSetting(DAY1_FLAG, true, database)
    return 0
  }

  let swapped = 0
  const items = routine.items.map((it) => {
    const to = byName.get(DAY1_SWAPS[byId.get(it.exerciseId)?.name.toLowerCase() ?? '']?.toLowerCase() ?? '')
    if (!to?.id) return it
    swapped++
    return { ...it, exerciseId: to.id, weight: 0 }
  })
  await database.routines.update(routineId, { items, updatedAt: Date.now() })
  await setSetting(DAY1_FLAG, true, database)
  return swapped
}

export async function applyOneTimeFixes(database: WorkoutsDB = db): Promise<void> {
  try {
    await applyDay1Swaps(database)
  } catch (e) {
    // Never block the app from opening over a plan fix.
    console.warn('One-time plan fix failed', e)
  }
}
