import { equipmentLabel } from '../lib/format'

/** A small tag saying what an exercise is done with. Renders nothing when the equipment is unknown. */
export function EquipmentTag({ exercise }: { exercise: { equipment?: string } | undefined }) {
  const label = equipmentLabel(exercise)
  return label ? <span className="equip-tag">{label}</span> : null
}
