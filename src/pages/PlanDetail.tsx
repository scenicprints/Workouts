import { Link, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db'
import { useUnit } from '../hooks/useSettings'
import { nextWorkoutIndex, planPosition, workoutCount } from '../lib/progression'
import { currentReadiness, jumpPlanTo, skipPlanDay, startRoutineSession } from '../lib/sessions'
import { formatDate } from '../lib/format'
import { canFlag, healthFlags } from '../lib/flags'
import { bodyTrend } from '../lib/readiness'
import { ReadinessCard } from '../components/Readiness'

export function PlanDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const unit = useUnit()
  const plan = useLiveQuery(() => db.plans.get(Number(id)), [id])
  const routines = useLiveQuery(() => db.routines.toArray(), []) ?? []
  const sessions = useLiveQuery(() => db.sessions.where('planId').equals(Number(id)).filter((s) => !!s.finishedAt).sortBy('finishedAt'), [id]) ?? []
  const active = useLiveQuery(() => db.sessions.where('finishedAt').equals(0).first(), [])
  const health = useLiveQuery(async () => {
    const now = Date.now()
    const [daily, body] = await Promise.all([db.daily.where('date').above(now - 29 * 86400000).toArray(), db.body.where('date').above(now - 15 * 86400000).toArray()])
    const week = daily.filter((d) => d.date > now - 7 * 86400000)
    const fed = week.filter((d) => d.kcal !== undefined || d.protein !== undefined)
    const avg = (v: number[]) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : undefined)
    const food = fed.length ? { days: fed.length, kcal: avg(fed.map((d) => d.kcal).filter((v): v is number => v !== undefined)), protein: avg(fed.map((d) => d.protein).filter((v): v is number => v !== undefined)) } : null
    return { enough: canFlag(daily, body, now), flags: healthFlags(daily, body, unit, now), food, floor: bodyTrend(body, daily, unit, now).proteinFloor }
  }, [unit])
  const readiness = useLiveQuery(() => currentReadiness(unit), [unit])

  if (plan === undefined) return null
  if (!plan) return <div className="empty">Plan not found.</div>

  // The plan is a sequence of workouts: rest steps are passed over and never shown.
  const at = nextWorkoutIndex(plan, plan.cursor)
  const pos = planPosition(plan, at)
  const count = workoutCount(plan, at)
  const perWeek = plan.days.length
  const routineName = (rid: number | null) => (rid ? (routines.find((r) => r.id === rid)?.name ?? '?') : 'Rest')
  const nextDay = pos.complete ? null : plan.days[pos.day - 1]
  const nextRoutine = nextDay?.routineId ? routines.find((r) => r.id === nextDay.routineId) : undefined

  async function activate() {
    await db.transaction('rw', db.plans, async () => {
      const others = await db.plans.filter((p) => p.active).toArray()
      for (const o of others) await db.plans.update(o.id!, { active: false })
      await db.plans.update(plan!.id!, { active: true })
    })
  }
  async function restart() {
    if (!confirm('Restart this plan from week 1? Workout history is kept.')) return
    await db.plans.update(plan!.id!, { cursor: 0, startedAt: undefined })
  }
  async function remove() {
    if (!confirm('Delete this plan? Workout history is kept.')) return
    await db.plans.delete(plan!.id!)
    navigate('/library/plans', { replace: true })
  }
  async function jump(index: number) {
    if (index === plan!.cursor) return
    const week = Math.floor(index / perWeek) + 1
    const day = plan!.days[index % perWeek]
    if (!confirm(`Move the plan to week ${week}, workout ${workoutCount(plan!, index).inWeek} (${routineName(day.routineId)})?`)) return
    await jumpPlanTo(plan!, index)
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{plan.name}</h1>
          <span className="muted small">
            {plan.weeks} weeks · {count.perWeek} workouts/week{plan.deloadEvery ? ` · deload every ${plan.deloadEvery} weeks${plan.deloadDropSet ? ', one set fewer' : ''}` : ''}
            {plan.startedAt ? ` · started ${formatDate(plan.startedAt)}` : ''}
          </span>
        </div>
        <Link to={`/plans/${plan.id}/edit`} className="btn btn--ghost btn--sm">
          Edit
        </Link>
      </div>

      <div className={`card${plan.active ? ' card--accent' : ''}`}>
        {pos.complete ? (
          <>
            <div className="card__title">Plan complete</div>
            <p className="muted small">{sessions.length} sessions logged. Restart it, extend it in Edit, or generate the next block.</p>
          </>
        ) : (
          <>
            <div className="row row--between">
              <div className="card__title">
                Next: Week {pos.week}, workout {count.inWeek} of {count.perWeek}
              </div>
              {pos.isDeload ? <span className="pill pill--warn">Deload</span> : null}
            </div>
            <p className="muted small">
              {routineName(nextDay?.routineId ?? null)} · {count.before + 1} of {count.total} in the plan
              {nextDay?.routineId ? (
                <>
                  {' · '}
                  <Link to={`/routines/${nextDay.routineId}/edit`}>Edit exercises</Link>
                </>
              ) : null}
            </p>
            <div className="progress" style={{ marginBottom: 10 }}>
              <div style={{ width: `${(count.before / Math.max(count.total, 1)) * 100}%` }} />
            </div>
            <div className="row">
              {!plan.active ? (
                <button type="button" className="btn btn--primary grow" onClick={activate}>
                  Make this the active plan
                </button>
              ) : active ? (
                <Link to="/workout" className="btn grow">
                  Workout in progress
                </Link>
              ) : nextRoutine ? (
                <button
                  type="button"
                  className="btn btn--primary grow"
                  onClick={async () => {
                    await startRoutineSession(nextRoutine, { plan, unit })
                    navigate('/workout')
                  }}
                >
                  Start {nextRoutine.name}
                </button>
              ) : null}
              <button type="button" className="btn btn--ghost" onClick={() => skipPlanDay(plan)}>
                Skip workout
              </button>
            </div>
          </>
        )}
      </div>

      {readiness ? <ReadinessCard readiness={{ ...readiness, earlyDeload: readiness.rules.deload && !pos.isDeload, keptSets: !readiness.rules.dropSet }} title="Readiness for the next session" /> : null}

      {health?.enough || health?.food ? (
        <div className="card">
          <div className="row row--between">
            <div className="card__title">Health this week</div>
            <span className="muted small">from Health Connect</span>
          </div>
          <p className="small" style={{ margin: '0 0 8px' }}>
            {health.food
              ? `Food: ${health.food.kcal !== undefined ? `${health.food.kcal.toLocaleString()} kcal` : 'no calories'}${health.food.protein !== undefined ? `, ${health.food.protein} g protein` : ''} a day over ${health.food.days} logged day${health.food.days === 1 ? '' : 's'}${health.floor !== undefined && health.food.protein !== undefined ? (health.food.protein < health.floor ? `. Under your ${Math.round(health.floor)} g floor.` : `. Floor ${Math.round(health.floor)} g.`) : '.'} From BodyComp.`
              : 'No food logged this week. BodyComp hands day totals to Health Connect; make sure both apps have the nutrition permission.'}
          </p>
          {health.flags.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>No flags. Resting heart rate, sleep and bodyweight are all in their lanes.</p>
          ) : (
            <ul className="list">
              {health.flags.map((f) => (
                <li key={f.key} className="list__item" style={{ display: 'block' }}>
                  <div className="row row--between">
                    <span className="list__title">{f.title}</span>
                    <span className={`pill ${f.level === 'bad' ? 'pill--warn' : ''}`}>{f.level === 'bad' ? 'Act' : 'Watch'}</span>
                  </div>
                  <div className="muted small">{f.detail}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="card">
        <div className="row row--between">
          <div className="card__title">Schedule</div>
          <span className="muted small">tap a workout to jump there</span>
        </div>
        <div className="plan-grid" style={{ ['--days' as string]: count.perWeek }}>
          <div className="plan-grid__cell plan-grid__cell--head" />
          {Array.from({ length: count.perWeek }, (_, i) => (
            <div key={i} className="plan-grid__cell plan-grid__cell--head">
              {i + 1}
            </div>
          ))}
          {Array.from({ length: plan.weeks }, (_, w) => (
            <WeekRow key={w} week={w + 1} plan={plan} cursor={at} routineName={routineName} onJump={jump} />
          ))}
        </div>
      </div>

      {plan.notes ? (
        <div className="card">
          <div className="card__title">Notes</div>
          <p className="small" style={{ whiteSpace: 'pre-wrap' }}>
            {plan.notes}
          </p>
        </div>
      ) : null}

      <div className="row">
        <button type="button" className="btn btn--ghost" onClick={restart} disabled={plan.cursor === 0}>
          Restart plan
        </button>
        <button type="button" className="btn btn--ghost btn--danger" onClick={remove}>
          Delete plan
        </button>
      </div>
    </div>
  )
}

function WeekRow({ week, plan, cursor, routineName, onJump }: { week: number; plan: { days: { label: string; routineId: number | null }[]; deloadEvery: number }; cursor: number; routineName: (id: number | null) => string; onJump: (index: number) => void }) {
  const perWeek = plan.days.length
  const isDeload = plan.deloadEvery > 0 && week % plan.deloadEvery === 0
  return (
    <>
      <div className="plan-grid__cell plan-grid__cell--head" title={isDeload ? 'Deload week' : undefined}>
        W{week}
        {isDeload ? '↓' : ''}
      </div>
      {plan.days.map((d, i) => {
        if (!d.routineId) return null
        const idx = (week - 1) * perWeek + i
        const cls = ['plan-grid__cell', 'plan-grid__cell--tap']
        if (idx < cursor) cls.push('plan-grid__cell--done')
        else if (idx === cursor) cls.push('plan-grid__cell--next')
        return (
          <button type="button" key={i} className={cls.join(' ')} title={routineName(d.routineId)} onClick={() => onJump(idx)}>
            {routineName(d.routineId)}
          </button>
        )
      })}
    </>
  )
}
