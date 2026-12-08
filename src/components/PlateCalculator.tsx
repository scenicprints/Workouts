import { useState } from 'react'
import type { Unit } from '../db'
import { BARS, platesPerSide } from '../lib/plates'
import { formatWeight } from '../lib/format'
import { NumberField } from './NumberField'

/**
 * What to put on each side of the bar. Opens on the set's weight; the total can be typed here too,
 * so it works before a weight is entered or for a different load.
 */
export function PlateCalculator({ weight: start, unit, onClose }: { weight: number; unit: Unit; onClose: () => void }) {
  const [bar, setBar] = useState(BARS[unit])
  const [weight, setWeight] = useState(start > 0 ? start : BARS[unit])
  const result = platesPerSide(weight, unit, bar)
  return (
    <div className="sheet-backdrop" onClick={onClose} role="presentation">
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Plate calculator">
        <div className="sheet__head">
          <h2>Plates for {formatWeight(weight, unit)}</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="row">
          <NumberField label={`Total (${unit})`} value={weight} onChange={setWeight} step={unit === 'kg' ? 2.5 : 5} compact />
          <NumberField label={`Bar (${unit})`} value={bar} onChange={setBar} step={unit === 'kg' ? 5 : 10} compact />
        </div>
        {result === null ? (
          <p className="muted">Lighter than the bar.</p>
        ) : (
          <>
            <div className="plates">
              {result.plates.length === 0 ? <span className="muted">Empty bar</span> : null}
              {result.plates.map((p, i) => (
                <span key={i} className="plate" style={{ height: 36 + Math.min(p, 25) * 1.6 }}>
                  {p}
                </span>
              ))}
            </div>
            <p className="muted small">Per side. {result.remainder > 0 ? `${formatWeight(result.remainder, unit)} per side cannot be loaded with standard plates.` : ''}</p>
          </>
        )}
      </div>
    </div>
  )
}
