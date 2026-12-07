import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUnit } from '../hooks/useSettings'
import { importProgram, removeUntrainedPlans, validateProgram, type ImportResult, type ProgramFile } from '../lib/importProgram'
import fatLoss from '../../docs/programs/fat-loss-upper-lower-12wk.json'

/** Programs that ship with the app, loadable in one tap. */
const READY: ProgramFile[] = [fatLoss as ProgramFile]

function summary(p: ProgramFile): string {
  const workouts = p.days.filter((d) => d.routine !== null).length
  const deloads = p.deloadEvery ? Array.from({ length: Math.floor(p.weeks / p.deloadEvery) }, (_, i) => (i + 1) * p.deloadEvery!) : []
  return [`${p.weeks} weeks`, `${workouts} workouts a week`, deloads.length ? `deloads in weeks ${deloads.join(', ')}` : null].filter(Boolean).join(' · ')
}

const EXAMPLE = `{
  "name": "Upper / Lower · 8 weeks",
  "weeks": 8,
  "deloadEvery": 4,
  "unit": "lb",
  "days": [
    { "routine": "Upper A" },
    { "routine": "Lower A" },
    { "routine": "Upper B" },
    { "routine": "Lower B" }
  ],
  "routines": [
    { "name": "Upper A", "exercises": [
      { "exercise": "Bench Press", "sets": 4, "reps": 6, "weight": 185, "increment": 5 },
      { "exercise": "Barbell Row", "sets": 4, "reps": 8, "weight": 155, "increment": 5 },
      { "exercise": "Lateral Raise", "sets": 3, "reps": 15, "weight": 20, "increment": 2.5, "superset": "S1" },
      { "exercise": "Face Pull", "sets": 3, "reps": 15, "weight": 40, "increment": 2.5, "superset": "S1" }
    ]}
  ]
}`

export function ImportProgram() {
  const navigate = useNavigate()
  const unit = useUnit()
  const [text, setText] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [result, setResult] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [clearOld, setClearOld] = useState(true)
  const [removed, setRemoved] = useState<string[]>([])

  async function load(program: ProgramFile) {
    const note = clearOld ? ' Plans and their routines you have not trained on are removed.' : ''
    if (!confirm(`Load "${program.name}" as your active plan?${note}`)) return
    setErrors([])
    setResult(null)
    setRemoved([])
    setBusy(true)
    try {
      const r = await importProgram(program, { unit })
      if (clearOld) {
        const gone = await removeUntrainedPlans(r.planId)
        setRemoved([...gone.plans.map((n) => `plan "${n}"`), ...gone.routines])
      }
      setResult(r)
    } catch (err) {
      setErrors([(err as Error).message])
    } finally {
      setBusy(false)
    }
  }

  async function run() {
    setErrors([])
    setResult(null)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (err) {
      setErrors([`That is not valid JSON: ${(err as Error).message}`])
      return
    }
    const v = validateProgram(parsed)
    if (!v.ok) {
      setErrors(v.errors)
      return
    }
    setBusy(true)
    try {
      const r = await importProgram(v.program, { unit })
      setResult(r)
    } catch (err) {
      setErrors([(err as Error).message])
    } finally {
      setBusy(false)
    }
  }

  async function paste() {
    try {
      setText(await navigator.clipboard.readText())
    } catch {
      setErrors(['Could not read the clipboard. Paste into the box instead.'])
    }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Import a program</h1>
      </div>
      <div className="card">
        <div className="card__title">Ready to load</div>
        <ul className="list">
          {READY.map((p) => (
            <li key={p.name} className="list__item" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span className="list__title">{p.name}</span>
                <span className="list__meta">{summary(p)}</span>
              </span>
              <button type="button" className="btn btn--primary btn--sm" onClick={() => load(p)} disabled={busy}>
                Load
              </button>
            </li>
          ))}
        </ul>
        <label className="check">
          <input type="checkbox" checked={clearOld} onChange={(e) => setClearOld(e.target.checked)} />
          <span>Remove plans and their routines I have not trained on</span>
        </label>
      </div>
      <p className="muted small">
        Or paste a program in the app's JSON format. A coach, a spreadsheet or an AI can write one. Exercise names are matched to the library; anything new is added as a custom exercise. The plan becomes your active plan.
      </p>
      <div className="field">
        <span>Program JSON</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={10} placeholder={EXAMPLE} spellCheck={false} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }} />
      </div>
      <div className="row">
        <button type="button" className="btn btn--primary" onClick={run} disabled={busy || !text.trim()}>
          {busy ? 'Importing…' : 'Import'}
        </button>
        <button type="button" className="btn" onClick={paste}>
          Paste from clipboard
        </button>
        <button type="button" className="btn btn--ghost" onClick={() => setText(EXAMPLE)}>
          Show example
        </button>
      </div>
      {errors.length ? (
        <ul className="list" style={{ color: 'var(--bad)' }}>
          {errors.map((e, i) => (
            <li key={i} className="small" style={{ padding: '8px 0' }}>
              {e}
            </li>
          ))}
        </ul>
      ) : null}
      {result ? (
        <div className="stack" style={{ gap: 12 }}>
          <div className="section">Imported</div>
          <p className="small">
            {result.routineIds.length} routine{result.routineIds.length === 1 ? '' : 's'} and the plan were created.
            {result.createdExercises.length ? ` New exercises: ${result.createdExercises.join(', ')}.` : ''}
            {removed.length ? ` Removed: ${removed.join(', ')}.` : ''}
          </p>
          {result.warnings.map((w, i) => (
            <p key={i} className="small muted">
              {w}
            </p>
          ))}
          <button type="button" className="btn btn--primary" onClick={() => navigate(`/plans/${result.planId}`)}>
            Open the plan
          </button>
        </div>
      ) : null}
    </div>
  )
}
