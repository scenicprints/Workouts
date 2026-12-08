import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ErrorBoundary } from './ErrorBoundary'
import { Dumbbell, History, House, MoreHorizontal, PersonStanding } from 'lucide-react'
import { db } from '../db'
import { RestTimerBar } from './RestTimerBar'
import { NumberPad } from './NumberPad'
import { UpdateBanner } from './UpdateBanner'
import { unlockAudio } from '../lib/alerts'
import { closePad } from '../lib/pad'
import { useEffect } from 'react'
import { useHealthAutoSync } from '../hooks/useHealthAutoSync'
import { useApplyTheme } from '../hooks/useTheme'

const tabs = [
  { to: '/', label: 'Home', icon: House, end: true, cls: 'tab--home' },
  { to: '/workout', label: 'Workout', icon: Dumbbell, cls: 'tab--workout' },
  { to: '/history', label: 'History', icon: History, cls: 'tab--history' },
  { to: '/body', label: 'Body', icon: PersonStanding, cls: 'tab--body' },
  { to: '/more', label: 'More', icon: MoreHorizontal, cls: 'tab--more' },
]

export function Layout() {
  const active = useLiveQuery(() => db.sessions.where('finishedAt').equals(0).first(), [])
  const location = useLocation()
  useHealthAutoSync()
  useApplyTheme()
  // Changing tabs or pages never leaves the keypad up over the new page.
  useEffect(() => closePad(), [location.pathname])
  return (
    <div className="app" onPointerDown={unlockAudio}>
      <main className="page">
        <UpdateBanner />
        <ErrorBoundary key={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <RestTimerBar />
      <NumberPad />
      <nav className="tabbar" aria-label="Main">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `tab ${t.cls}${isActive ? ' tab--active' : ''}`}>
            <span className="tab__icon">
              <t.icon size={22} strokeWidth={1.5} aria-hidden="true" />
              {t.to === '/workout' && active ? <span className="tab__dot" aria-label="Workout in progress" /> : null}
            </span>
            <span className="tab__label">{t.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
