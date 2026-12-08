import { equipmentLabel } from '../lib/format'

/**
 * A small tag saying what an exercise is done with. The equipment it is linked to wins ("Dumbbells",
 * "Cable stack"), so linking shows on the card at once; otherwise the library's kind ("Barbell").
 * Renders nothing when neither is known.
 */
export function EquipmentTag({ exercise, gear }: { exercise: { equipment?: string } | undefined; gear?: { name: string } | undefined }) {
  const label = gear?.name.trim() || equipmentLabel(exercise)
  return label ? (
    <span className={`equip-tag${gear ? ' equip-tag--linked' : ''}`} title={gear ? `Linked to ${gear.name}` : undefined}>
      {label}
    </span>
  ) : null
}
