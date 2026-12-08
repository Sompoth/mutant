import { useEffect, useRef, useState } from 'react'
import {
  achievements,
  cosmeticSlots,
  lifeBoostProducts,
  lifeBoostSlot,
  type ArenaPack,
  type CosmeticSlot,
} from '@mutant-io/game-config'
import type { GuestProfile } from '@mutant-io/shared'
import { accountAction, armBoost, GuestError, logoutGuest, readProfile } from '../network/account'
import { formatMoney } from '../network/payments'
import { CosmeticPreview } from './CosmeticPreview'
import { prizeLabel } from './LoginWheel'

function currency(amount: number, unit: 'coin' | 'crystal' = 'coin') {
  return amount + ' ' + unit + (amount === 1 ? '' : 's')
}

type Tab = 'Inventory' | 'Profile'
export function Collection({
  initialTab = 'Inventory',
  registered = false,
}: {
  initialTab?: Tab
  registered?: boolean
}) {
  const [profile, setProfile] = useState<GuestProfile | null>(null),
    [tab, setTab] = useState<Tab>(initialTab)
  const [slot, setSlot] = useState<CosmeticSlot | 'all'>('all')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [expired, setExpired] = useState(false)
  const [signout, setSignout] = useState(false),
    [signedOut, setSignedOut] = useState(false)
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
    <section className="guest-collection" aria-label="Player collection">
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
          {profile.growth && (
            <p className="growth-boost" aria-label="Endless growth boost">
              Endless boost · Level {profile.growth.level} · Priority {profile.growth.priority}:
              start at <b>{profile.growth.startMass}</b> mass, cells grow to{' '}
              <b>{profile.growth.cellMassLimit.toLocaleString()}</b>.
              {profile.growth.nextPriorityMinor !== null &&
                ` Priority ${profile.growth.priority + 1} at ${formatMoney(profile.growth.nextPriorityMinor, 'usd')} of purchases.`}{' '}
              Ranked and team modes stay equal for everyone.
            </p>
          )}
          {profile.premium && (
            <section className="premium-play" aria-label="Scout pass and life boosts">
              <p>
                {profile.premium.scoutUntil
                  ? 'Scout pass until ' +
                    new Date(profile.premium.scoutUntil).toLocaleString() +
                    ': you see opponents’ mass and cell mass limit in Endless.'
                  : 'No scout pass: opponents show no mass. Scout passes are in the store.'}
              </p>
              <ul>
                {lifeBoostProducts
                  .filter((b) => (profile.premium!.boosts.uses[b.id] ?? 0) > 0)
                  .map((b) => {
                    const slotId = lifeBoostSlot(b.id)
                    const armed = profile.premium!.boosts.armed[slotId] === b.id
                    return (
                      <li key={b.id}>
                        <span>
                          {b.name} · {profile.premium!.boosts.uses[b.id]} left
                        </span>
                        <button
                          aria-pressed={armed}
                          disabled={busy}
                          onClick={() =>
                            void update(async () => {
                              await armBoost(slotId, armed ? null : b.id)
                              return readProfile()
                            })
                          }
                        >
                          {armed ? 'Armed for next life' : 'Arm'}
                        </button>
                      </li>
                    )
                  })}
              </ul>
              {profile.packCredits && Object.keys(profile.packCredits).length > 0 && (
                <p aria-label="Free pack credits">
                  Free pack credits:{' '}
                  {Object.entries(profile.packCredits)
                    .map(
                      ([pack, n]) =>
                        prizeLabel({ kind: 'pack', pack: pack as ArenaPack }) + ' ×' + n,
                    )
                    .join(', ')}
                  . Endless spends them before crystals.
                </p>
              )}
              {!lifeBoostProducts.some((b) => (profile.premium!.boosts.uses[b.id] ?? 0) > 0) && (
                <p>No life boosts. Head Start and Growth Surge are single-use store items.</p>
              )}
            </section>
          )}
          <nav aria-label="Collection sections">
            {(['Inventory', 'Profile'] as const).map((t) => (
              <button
                key={t}
                aria-pressed={t === tab}
                onClick={() => {
                  setTab(t)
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
            <p role="status">Loading collection…</p>
          ) : expired ? (
            <button onClick={() => void endSession()}>Clear expired session</button>
          ) : (
            <button onClick={() => void update(readProfile)}>
              {signedOut ? 'Start new guest' : 'Retry collection'}
            </button>
          )}
        </div>
      )}
      {profile && tab === 'Inventory' && (
        <>
          {!profile.owned.length && (
            <p>Your inventory is empty. Open the Shop to browse designs.</p>
          )}
          <label>
            Category{' '}
            <select value={slot} onChange={(e) => setSlot(e.target.value as typeof slot)}>
              <option value="all">All cosmetics</option>
              {cosmeticSlots.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          {/* Equipping is checked against server-owned inventory and changes appearance only. */}
          <ul className="cosmetic-catalog">
            {profile.catalog
              .filter((i) => (slot === 'all' || i.slot === slot) && profile.owned.includes(i.id))
              .map((item) => {
                const equipped = profile.equipped[item.slot] === item.id
                return (
                  <li key={item.id}>
                    <CosmeticPreview item={item} />
                    <strong>{item.name}</strong>
                    <small>
                      {item.rarity} · {item.slot}
                    </small>
                    <span>{equipped ? 'Equipped' : 'Owned'}</span>
                    <button
                      disabled={busy}
                      aria-label={(equipped ? 'Unequip ' : 'Equip ') + item.name}
                      onClick={() =>
                        void update(() =>
                          accountAction(equipped ? 'unequip' : 'equip', { item: item.id }),
                        )
                      }
                    >
                      {equipped ? 'Unequip' : 'Equip'}
                    </button>
                  </li>
                )
              })}
          </ul>
        </>
      )}
      {profile && tab === 'Profile' && (
        <>
          <p>
            Earn coins and XP in public arenas.{' '}
            {registered
              ? 'Your progress is saved to your account.'
              : 'Your guest credential stays in this browser.'}
          </p>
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
          {/* Hidden achievements appear here only once earned. The Missions screen shows progress. */}
          {achievements
            .filter((a) => !a.hidden || profile.achievements.includes(a.id))
            .map((a) => {
              const earned = profile.achievementHistory?.find((entry) => entry.id === a.id)
              return (
                <p key={a.id}>
                  <b>{a.name}</b> ·{' '}
                  {earned
                    ? 'Earned ' + earned.at.slice(0, 10) + ' UTC'
                    : profile.achievements.includes(a.id)
                      ? 'Earned'
                      : a.description}
                </p>
              )
            })}
          {!registered &&
            (signout ? (
              <div>
                <p>
                  Signing out revokes your only guest credential. This guest cannot be recovered.
                </p>
                <button disabled={busy} onClick={() => void endSession()}>
                  Confirm sign out
                </button>{' '}
                <button onClick={() => setSignout(false)}>Keep guest</button>
              </div>
            ) : (
              <button onClick={() => setSignout(true)}>Sign out of guest</button>
            ))}
        </>
      )}
    </section>
  )
}
