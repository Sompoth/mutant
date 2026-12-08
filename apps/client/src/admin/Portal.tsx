import { useEffect, useState } from 'react'
import type { AdminMe } from '@mutant-io/shared'
import { get } from './api'
import { Dashboard } from './Dashboard'
import { LiveOps } from './LiveOps'
import { Payments } from './Payments'
import { Players, Reports } from './Players'
import { Admins, Audit } from './Team'
import { ClanLogos } from './ClanLogos'

const tabs = [
  ['live', 'Live ops'],
  ['players', 'Players'],
  ['reports', 'Reports'],
  ['clan-logos', 'Clan logos'],
  ['payments', 'Payments'],
  ['analytics', 'Analytics'],
  ['admins', 'Admins'],
  ['audit', 'Audit log'],
] as const
type Tab = (typeof tabs)[number][0]

/** `#players/<account>` and `#payments/<order>` open a record, so links can be shared between admins. */
function route(): { tab: Tab; id?: string } {
  const [tab, id] = location.hash.slice(1).split('/')
  return { tab: tabs.some(([t]) => t === tab) ? (tab as Tab) : 'live', ...(id ? { id } : {}) }
}

export function Portal() {
  const [me, setMe] = useState<AdminMe | null>(null)
  const [error, setError] = useState('')
  const [{ tab, id }, setRoute] = useState(route)
  useEffect(() => {
    get<AdminMe>('me').then(setMe, () => setError('unavailable'))
    const follow = () => setRoute(route())
    addEventListener('hashchange', follow)
    return () => removeEventListener('hashchange', follow)
  }, [])

  if (!me && !error)
    return (
      <main className="admin">
        <h1>MUTANT.IO admin</h1>
        <p role="status">Checking access…</p>
      </main>
    )
  // Analytics owners who are not admins keep the dashboard. It shows its own access message.
  if (!me?.admin) return <Dashboard />
  // Payment records are for payment owners only. The server enforces it; this hides the tab.
  const visible = tabs.filter(([t]) => t !== 'payments' || me.paymentOwner)
  const current = visible.some(([t]) => t === tab) ? tab : 'live'

  return (
    <div className="portal">
      <header className="portal-head">
        <h1>MUTANT.IO admin</h1>
        <span className="who">{me.email}</span>
        <a href="/">Game</a>
      </header>
      <nav className="portal-nav" aria-label="Admin sections">
        {visible.map(([t, label]) => (
          <a key={t} href={'#' + t} aria-current={t === current ? 'page' : undefined}>
            {label}
          </a>
        ))}
      </nav>
      <main className="admin">
        <h2 className="section-title">{tabs.find(([t]) => t === current)![1]}</h2>
        {current === 'live' && <LiveOps />}
        {current === 'players' && <Players open={id} />}
        {current === 'reports' && <Reports />}
        {current === 'clan-logos' && <ClanLogos />}
        {current === 'payments' && <Payments open={id} />}
        {current === 'analytics' && <Dashboard embedded />}
        {current === 'admins' && <Admins me={me.email ?? ''} />}
        {current === 'audit' && <Audit />}
      </main>
    </div>
  )
}
