import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import '@fontsource-variable/inter'
import './index.css'
import App from './App.tsx'
import { seedIfEmpty, topUpLibrary } from './db'
import { currentUnit, ensureUnitDefault } from './hooks/useSettings'
import { markWebUpdate } from './lib/update'
import { applyOneTimeFixes } from './lib/oneTimeFixes'
import { syncMyProgram } from './lib/autoProgram'

const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    markWebUpdate(() => void updateSW(true))
  },
})

void seedIfEmpty()
  .then(() => topUpLibrary())
  .then(() => ensureUnitDefault())
  .then(() => applyOneTimeFixes())
  .then(async () => {
    // A plan marked mine in docs/programs arrives with the update, without being imported by hand.
    try {
      await syncMyProgram({ unit: await currentUnit() })
    } catch (e) {
      // Never block the app from opening over a program load.
      console.warn('Loading my program failed', e)
    }
  })
  .finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
  })
