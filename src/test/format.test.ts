import { describe, expect, it } from 'vitest'
import { equipmentLabel } from '../lib/format'

describe('equipmentLabel', () => {
  it('names the equipment', () => expect(equipmentLabel({ equipment: 'Barbell' })).toBe('Barbell'))
  it('says nothing when the library does not know', () => {
    expect(equipmentLabel({ equipment: 'Other' })).toBeNull()
    expect(equipmentLabel({ equipment: ' ' })).toBeNull()
    expect(equipmentLabel(undefined)).toBeNull()
  })
})
