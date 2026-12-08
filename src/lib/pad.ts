/**
 * Store behind the shared numeric keypad. Any field opens it with openPad(); the NumberPad
 * component renders whatever request is current.
 */
export interface PadRequest {
  value: number
  label: string
  unit?: string
  /** Quick-adjust amount for the −/+ chips. */
  step?: number
  min?: number
  allowDecimal?: boolean
  onChange: (v: number) => void
  /** Label and handler for the primary button, e.g. "Next" or "Log set". */
  primary?: { label: string; onPress: () => void }
  /** Quick-pick chips above the keys, e.g. last time's weight. */
  chips?: { label: string; value: number }[]
  /**
   * The field being edited, kept in view above the keypad. Left out, it is whatever was tapped
   * last, which is the field in every case so far.
   */
  anchor?: Element | null
}

interface PadState {
  req: PadRequest | null
  seq: number
}

let state: PadState = { req: null, seq: 0 }
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

// The element under the last tap, so the keypad can keep the field it opened for in view.
let lastTap: Element | null = null

export function openPad(req: PadRequest) {
  state = { req: { ...req, anchor: req.anchor ?? lastTap }, seq: state.seq + 1 }
  emit()
}
export function closePad() {
  if (!state.req) return
  state = { req: null, seq: state.seq + 1 }
  emit()
}
export const padIsOpen = () => state.req !== null

export function subscribePad(cb: () => void) {
  listeners.add(cb)
  return () => listeners.delete(cb)
}
export const getPadState = () => state

/**
 * A tap anywhere outside the keypad closes it, and the tap still does what it was meant to.
 * Listening for click rather than pointerdown means a scroll never closes it, so what sits behind
 * it can be scrolled into view. The capture listener runs before React's handlers, so a tap on
 * another number field closes this request and that field opens its own straight after.
 */
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (e) => {
      lastTap = e.target instanceof Element ? (e.target.closest('button, [role="button"], input') ?? e.target) : null
    },
    true,
  )
  document.addEventListener(
    'click',
    (e) => {
      if (!state.req) return
      if (e.target instanceof Element && e.target.closest('.keypad')) return
      closePad()
    },
    true,
  )
}
