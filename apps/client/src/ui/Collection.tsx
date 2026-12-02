import { useEffect, useRef, useState } from 'react'
import { trackPlaytest } from '../network/playtest'
import {
  achievements,
  cosmeticSlots,
  dailyMissions,
  progressionRules,
  type Cosmetic,
  type CosmeticSlot,
} from '@mutant-io/game-config'
import type { GuestProfile } from '@mutant-io/shared'
import { accountAction, GuestError, logoutGuest, readProfile } from '../network/account'
import { OfferPreviews } from './OfferPreviews'
import { CosmeticPreview } from './CosmeticPreview'

function currency(amount: number, unit: 'coin' | 'crystal' = 'coin') {
  return amount + ' ' + unit + (amount === 1 ? '' : 's')
}

type Tab = 'Cosmetics' | 'Missions' | 'Profile'
export function Collection() {
  const [profile, setProfile] = useState<GuestProfile | null>(null),
    [tab, setTab] = useState<Tab>('Cosmetics')
  const [selected, setSelected] = useState<Cosmetic | null>(null),
    [slot, setSlot] = useState<CosmeticSlot | 'all'>('all')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [expired, setExpired] = useState(false)
  const [signout, setSignout] = useState(false),
    [signedOut, setSignedOut] = useState(false)
  const confirm = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) confirm.current?.focus()
  }, [selected])
  const alive = useRef(true),
    pending = useRef(false)
  async function update(operation: () => Promise<GuestProfile>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const next = await operation()
      if (alive.current) {
        setProfile(next)
        setSelected(null)
        setExpired(false)
        setSignedOut(false)
      }
    } catch (e) {
      if (alive.current) {
        setError(e instanceof Error ? e.message : 'Unable to load collection.')
        setExpired(e instanceof GuestError && e.status === 401)
      }
    } finally {
      pending.current = false
      if (alive.current) setBusy(false)
    }
  }
  useEffect(() => {
    alive.current = true
    trackPlaytest('shop_visit')
    void update(readProfile)
    return () => {
      alive.current = false
    }
  }, [])
  async function endSession() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await logoutGuest()
      setProfile(null)
      setSelected(null)
      setExpired(false)
      setSignout(false)
      setSignedOut(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign out failed. Retry.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <section className="guest-collection" aria-label="Guest collection">
      {profile && (
        <>
          <div className="wallet">
            <b>Level {profile.level}</b>
            <span>{profile.xp} XP</span>
            <strong aria-label="Coin balance">{currency(profile.coins)}</strong>
            <span>{currency(profile.crystals, 'crystal')}</span>
            <button
              className="collection-refresh"
              aria-label="Refresh collection"
              disabled={busy}
              onClick={() => void update(readProfile)}
            >
              Refresh
            </button>
          </div>
          <nav aria-label="Collection sections">
            {(['Cosmetics', 'Missions', 'Profile'] as const).map((t) => (
              <button
                key={t}
                aria-pressed={t === tab}
                onClick={() => {
                  setTab(t)
                  setSelected(null)
                  setSignout(false)
                }}
              >
                {t}
              </button>
            ))}
          </nav>
        </>
      )}
      {!!profile?.pendingLives && (
        <p role="status">
          Saving {profile.pendingLives} completed {profile.pendingLives === 1 ? 'life' : 'lives'}.
          Refresh to check the confirmed balance.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {(!profile || error) && (
        <div>
          {busy ? (
            <p role="status">Loading guest collection…</p>
          ) : expired ? (
            <button onClick={() => void endSession()}>Clear expired session</button>
          ) : (
            <button onClick={() => void update(readProfile)}>
              {signedOut ? 'Start new guest' : 'Retry collection'}
            </button>
          )}
        </div>
      )}
      {profile && tab === 'Cosmetics' && (
        <>
          {profile.coins === 0 && (
            <p>
              Earn coins in public arenas. Eating, evolving and surviving count when your life ends
              or you leave.
            </p>
          )}
          <label>
            Category{' '}
            <select
              value={slot}
              onChange={(e) => {
                setSelected(null)
                setSlot(e.target.value as typeof slot)
              }}
            >
              <option value="all">All cosmetics</option>
              {cosmeticSlots.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <div className="purchase-confirm" role="group" aria-label="Confirm cosmetic purchase">
              <strong>
                Buy {selected.name} for {currency(selected.price)}?
              </strong>
              <span>{currency(profile.coins - selected.price)} after purchase</span>
              <button
                ref={confirm}
                disabled={busy}
                onClick={() => void update(() => accountAction('buy', { item: selected.id }))}
              >
                Confirm purchase
              </button>
              <button disabled={busy} onClick={() => setSelected(null)}>
                Cancel
              </button>
            </div>
          )}
          <ul className="cosmetic-catalog">
            {profile.catalog
              .filter((i) => slot === 'all' || i.slot === slot)
              .map((item) => {
                const owned = profile.owned.includes(item.id),
                  equipped = profile.equipped[item.slot] === item.id,
                  affordable = profile.coins >= item.price
                return (
                  <li key={item.id}>
                    <CosmeticPreview item={item} />
                    <strong>{item.name}</strong>
                    <small>
                      {item.rarity} · {item.slot}
                    </small>
                    <span>{owned ? (equipped ? 'Equipped' : 'Owned') : currency(item.price)}</span>
                    <button
                      disabled={busy || (!owned && !affordable)}
                      aria-label={(owned ? (equipped ? 'Unequip ' : 'Equip ') : 'Buy ') + item.name}
                      onClick={() => {
                        if (owned)
                          void update(() =>
                            accountAction(equipped ? 'unequip' : 'equip', { item: item.id }),
                          )
                        else setSelected(item)
                      }}
                    >
                      {owned
                        ? equipped
                          ? 'Unequip'
                          : 'Equip'
                        : affordable
                          ? 'Buy'
                          : 'Need ' + currency(item.price - profile.coins)}
                    </button>
                  </li>
                )
              })}
          </ul>
          {import.meta.env.DEV && <OfferPreviews />}
        </>
      )}
      {profile && tab === 'Missions' && (
        <>
          <p>Public lives count when they end. Daily missions reset at 00:00 UTC.</p>
          {dailyMissions.map((m) => {
            const state = profile.missions.find((x) => x.id === m.id)!
            return (
              <div className="mission-row" key={m.id}>
                <div>
                  <strong>{m.name}</strong>
                  <small>
                    {state.progress}/{m.target} · {currency(m.coins)} · {m.xp} XP
                  </small>
                </div>
                <button
                  disabled={busy || state.claimed || state.progress < m.target}
                  onClick={() =>
                    void update(() => accountAction('claim', { day: profile.day, mission: m.id }))
                  }
                >
                  {state.claimed
                    ? 'Claimed'
                    : state.progress >= m.target
                      ? 'Claim reward'
                      : 'In progress'}
                </button>
              </div>
            )
          })}
          <button disabled={busy} onClick={() => void update(readProfile)}>
            Refresh missions
          </button>
        </>
      )}
      {profile && tab === 'Profile' && (
        <>
          <p>Earn coins and XP in public arenas. Your guest credential stays in this browser.</p>
          <dl className="profile-stats">
            {Object.entries({
              'Public lives': profile.stats.lives,
              'Survival seconds': profile.stats.seconds,
              'Food eaten': profile.stats.food,
              'Human defeats': profile.stats.humans,
              'AI defeats': profile.stats.bots,
              'Event participations': profile.stats.events,
              'Peak mass': profile.stats.peak,
              'Best kill streak': profile.stats.bestStreak ?? 0,
              'Best multi-kill': profile.stats.bestMulti ?? 0,
              'Successful escapes': profile.stats.escapes ?? 0,
              'Longest life': profile.stats.bestSeconds + 's',
              'Best rank': profile.stats.bestRank ?? '—',
            }).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <h3>Achievements</h3>
          {achievements.map((a) => (
            <p key={a.id}>
              <b>{a.name}</b> · {profile.achievements.includes(a.id) ? 'Earned' : a.description}
            </p>
          ))}
          {import.meta.env.DEV && profile.developmentGrants && (
            <button
              disabled={busy}
              onClick={() => void update(() => accountAction('development-crystals'))}
            >
              DEV grant · {progressionRules.devCrystals} crystals once daily
            </button>
          )}
          {signout ? (
            <div>
              <p>Signing out revokes your only guest credential. This guest cannot be recovered.</p>
              <button disabled={busy} onClick={() => void endSession()}>
                Confirm sign out
              </button>{' '}
              <button onClick={() => setSignout(false)}>Keep guest</button>
            </div>
          ) : (
            <button onClick={() => setSignout(true)}>Sign out of guest</button>
          )}
        </>
      )}
    </section>
  )
}
