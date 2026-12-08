import { useCallback, useEffect, useRef, useState } from 'react'
import { cosmeticsById, type PassReward, type PassTrack } from '@mutant-io/game-config'
import type { BattlePassView, PassClaimSummary, PassRewardView } from '@mutant-io/shared'
import {
  claimAllPassRewards,
  claimPassReward,
  grantDevelopmentPremium,
  readBattlePass,
} from '../network/account'
import { trackView } from '../network/analytics'
import { CosmeticPreview } from './CosmeticPreview'
import { SeasonClock } from './SeasonClock'
import { Icon } from './Icons'
import { PassPurchase } from './PassPurchase'
import './battle-pass.css'

const pageSize = 10
const slotNames: Record<string, string> = {
  skin: 'Skin',
  membrane: 'Membrane',
  trail: 'Trail',
  spawn: 'Spawn effect',
  emote: 'Emote',
  badge: 'Badge',
  banner: 'Profile banner',
  elimination: 'Elimination effect',
  victory: 'Victory animation',
}
const stateLabel: Record<PassRewardView['state'], string> = {
  locked: 'Locked',
  eligible: 'Ready to claim',
  claimed: 'Claimed',
  'premium-required': 'Premium required',
  expired: 'Expired',
}
export function rewardName(reward: PassReward) {
  if (reward.kind === 'cosmetic') return cosmeticsById.get(reward.item)?.name ?? reward.item
  return reward.amount + ' ' + (reward.kind === 'coins' ? 'coins' : 'crystals')
}
function RewardArt({ reward, animated }: { reward: PassReward; animated?: boolean }) {
  const design = reward.kind === 'cosmetic' ? cosmeticsById.get(reward.item) : undefined
  if (design) return <CosmeticPreview item={design} animated={animated} />
  return (
    <span className={'pass-currency currency-' + reward.kind} aria-hidden="true">
      <Icon name={reward.kind === 'coins' ? 'coin' : 'crystal'} size={30} />
      <b>{reward.kind === 'cosmetic' ? '' : reward.amount}</b>
    </span>
  )
}
function summarize(s: PassClaimSummary) {
  if (!s.claimed) return 'No rewards were ready to claim.'
  const parts = [
    ...s.items.map((id) => cosmeticsById.get(id)?.name ?? id),
    ...(s.coins ? [s.coins + ' coins'] : []),
    ...(s.crystals ? [s.crystals + ' crystals'] : []),
  ]
  return (
    'Claimed ' +
    s.claimed +
    (s.claimed === 1 ? ' reward' : ' rewards') +
    (parts.length ? ': ' + parts.join(', ') : '') +
    (s.converted.length
      ? '. Already owned designs were converted under the duplicate policy.'
      : '.')
  )
}
/** Season artwork: an original procedural culture field in the Genesis palette. */
function SeasonArt() {
  const cells = [
    [62, 58, 26, '#7fe0c4'],
    [150, 34, 14, '#a7b8ff'],
    [212, 84, 20, '#ffd27f'],
    [300, 46, 11, '#e9a8ff'],
    [344, 96, 17, '#7ee0ff'],
    [112, 104, 9, '#ffb38a'],
  ] as const
  return (
    <svg
      className="pass-art"
      viewBox="0 0 400 140"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="pass-art-glow" cx="70%" cy="30%" r="80%">
          <stop offset="0" stopColor="#4a3f8a" />
          <stop offset="0.55" stopColor="#17233b" />
          <stop offset="1" stopColor="#0b131f" />
        </radialGradient>
      </defs>
      <rect width="400" height="140" fill="url(#pass-art-glow)" />
      <g className="pass-art-orbits" fill="none" stroke="#9fe6c8" strokeOpacity="0.22">
        <ellipse cx="230" cy="70" rx="170" ry="48" />
        <ellipse cx="230" cy="70" rx="120" ry="30" strokeDasharray="3 7" />
        <ellipse cx="230" cy="70" rx="70" ry="18" />
      </g>
      {cells.map(([x, y, r, c], i) => (
        <g key={i} className="pass-art-cell" style={{ animationDelay: i * -1.3 + 's' }}>
          <circle cx={x} cy={y} r={r} fill={c} fillOpacity="0.16" stroke={c} strokeOpacity="0.8" />
          <circle cx={x - r * 0.3} cy={y - r * 0.25} r={r * 0.28} fill={c} fillOpacity="0.55" />
        </g>
      ))}
    </svg>
  )
}
function RewardCard({
  reward,
  busy,
  select,
  claim,
}: {
  reward: PassRewardView
  busy: boolean
  select: () => void
  claim: () => void
}) {
  const name = rewardName(reward.reward)
  const label =
    'Tier ' +
    reward.tier +
    ' ' +
    reward.track +
    ' reward: ' +
    name +
    '. ' +
    stateLabel[reward.state]
  return (
    <div className={'pass-reward state-' + reward.state + ' track-' + reward.track}>
      <button className="pass-reward-face" aria-label={label} onClick={select}>
        <RewardArt reward={reward.reward} />
        <span className="pass-reward-name">{name}</span>
        <span className="pass-reward-state">
          {reward.state === 'locked' || reward.state === 'premium-required' ? (
            <Icon name="lock" size={13} />
          ) : null}
          {reward.state === 'claimed' && reward.outcome === 'converted'
            ? 'Converted'
            : stateLabel[reward.state]}
        </span>
      </button>
      {reward.state === 'eligible' && (
        <button
          className="pass-claim"
          disabled={busy}
          aria-label={'Claim tier ' + reward.tier + ' ' + reward.track + ' reward'}
          onClick={claim}
        >
          Claim
        </button>
      )}
    </div>
  )
}
export function BattlePass({
  refresh,
  signIn = () => {},
}: {
  refresh: () => void
  /** Leaves for sign-in. Premium purchases need a verified account. */
  signIn?: () => void
}) {
  const [view, setView] = useState<BattlePassView | null>(null)
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('')
  const [selected, setSelected] = useState<{ tier: number; track: PassTrack } | null>(null)
  const [page, setPage] = useState(0)
  const track = useRef<HTMLOListElement>(null),
    alive = useRef(true),
    pending = useRef(false)
  useEffect(() => trackView('battle_pass_viewed'), [])
  const show = useCallback((tier: number, smooth = true) => {
    const node = track.current?.querySelector<HTMLElement>('[data-tier="' + tier + '"]')
    const list = track.current
    if (node && list)
      list.scrollTo({
        left: node.offsetLeft - list.offsetLeft - 8,
        behavior:
          smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto',
      })
  }, [])
  async function run<T>(operation: () => Promise<T>, apply: (value: T) => void) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const value = await operation()
      if (alive.current) apply(value)
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : 'The Battle Pass is unavailable.')
    } finally {
      pending.current = false
      if (alive.current) setBusy(false)
    }
  }
  function open(season?: string) {
    void run(
      () => readBattlePass(season),
      (next) => {
        setView(next)
        setSelected(null)
        setMessage('')
        // Open on the page with the first claimable reward, otherwise the tier in progress.
        const ready = next.tiers.find(
          (t) => t.free.state === 'eligible' || t.premium.state === 'eligible',
        )
        const focus = ready?.tier ?? Math.min(next.maxTier, next.tier + 1)
        const first = Math.floor((focus - 1) / pageSize)
        setPage(first)
        requestAnimationFrame(() => show(first * pageSize + 1, false))
      },
    )
  }
  useEffect(() => {
    alive.current = true
    open()
    return () => {
      alive.current = false
    }
    // Load once. Later reads follow claims, grants and season changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  function claimed(result: { pass: BattlePassView; summary: PassClaimSummary }) {
    setView(result.pass)
    setMessage(summarize(result.summary))
    refresh()
  }
  if (!view)
    return (
      <div className="battle-pass">
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button className="practice-entry" disabled={busy} onClick={() => open()}>
              Retry
            </button>
          </>
        ) : (
          <p role="status">Loading Battle Pass…</p>
        )}
      </div>
    )
  const { season } = view
  const pages = Math.ceil(view.maxTier / pageSize)
  const detail = selected && view.tiers[selected.tier - 1]?.[selected.track]
  const design =
    detail?.reward.kind === 'cosmetic' ? cosmeticsById.get(detail.reward.item) : undefined
  const progress = view.next > view.floor ? view.xp - view.floor : 1,
    span = view.next > view.floor ? view.next - view.floor : 1
  function turn(next: number) {
    const target = Math.max(0, Math.min(pages - 1, next))
    setPage(target)
    show(target * pageSize + 1)
  }
  return (
    <div className="battle-pass">
      <header className="pass-hero">
        <SeasonArt />
        <div className="pass-hero-copy">
          <span className="pass-kicker">
            <Icon name="pass" size={15} /> {season.theme} · Battle Pass
          </span>
          <h3>{season.name}</h3>
          <p className="pass-clock">
            {season.status === 'upcoming' || season.status === 'scheduled' ? (
              <>Starts {new Date(season.startsAt).toUTCString()}</>
            ) : season.status === 'completed' ? (
              <>
                Season ended · claims close in{' '}
                <SeasonClock serverTime={view.serverTime} endsAt={season.claimUntil} />
              </>
            ) : season.status === 'archived' ? (
              <>Archived · the claim period has ended</>
            ) : (
              <>
                {season.status === 'ending-soon' && 'Ending soon · '}
                <SeasonClock serverTime={view.serverTime} endsAt={season.endsAt} />
              </>
            )}
          </p>
        </div>
        <section className="pass-standing" aria-label="Battle Pass progress">
          <strong>
            Tier {view.tier}
            <small> / {view.maxTier}</small>
          </strong>
          <progress aria-label="Next tier progress" value={progress} max={span} />
          <small>
            {view.xp.toLocaleString()} seasonal XP
            {view.tier < view.maxTier
              ? ' · tier ' + (view.tier + 1) + ' at ' + view.next.toLocaleString()
              : ' · track complete'}
          </small>
        </section>
      </header>
      {view.seasons.length > 1 && (
        <nav className="pass-seasons" aria-label="Battle Pass seasons">
          {view.seasons.map((s) => (
            <button
              key={s.id}
              aria-pressed={s.id === season.id}
              disabled={busy}
              onClick={() => s.id !== season.id && open(s.id)}
            >
              {s.name}
              <small>{s.status === 'completed' ? 'Claim period' : s.status}</small>
            </button>
          ))}
        </nav>
      )}
      <div className="pass-actions">
        <div className={'pass-premium' + (view.premium ? ' owned' : '')}>
          <Icon name={view.premium ? 'crystal' : 'lock'} size={18} />
          <div>
            <strong>{view.premium ? 'Premium track active' : 'Premium track'}</strong>
            <small>
              {view.premium
                ? `Owned for ${season.name}. Every reached premium tier is unlocked. A one-time purchase that does not renew.`
                : view.premiumOffered
                  ? 'Reached tiers unlock as soon as premium is added for this season.'
                  : 'Premium is no longer offered for this season.'}
            </small>
          </div>
          {view.developmentGrants && !view.premium && view.premiumOffered && (
            <button
              className="practice-entry"
              disabled={busy}
              onClick={() =>
                void run(
                  () => grantDevelopmentPremium(season.id),
                  (next) => {
                    setView(next)
                    setMessage('Development premium granted for ' + season.name + '.')
                  },
                )
              }
            >
              Grant premium (development)
            </button>
          )}
        </div>
        <PassPurchase view={view} signIn={signIn} />
        <button
          className="lobby-primary pass-claim-all"
          disabled={busy || !view.claimable}
          onClick={() => void run(() => claimAllPassRewards(season.id), claimed)}
        >
          {view.claimable ? 'Claim all (' + view.claimable + ')' : 'Nothing to claim'}
        </button>
      </div>
      <div className="pass-pager">
        <button
          className="icon-button"
          aria-label="Previous tiers"
          disabled={page === 0}
          onClick={() => turn(page - 1)}
        >
          <Icon name="arrow" size={16} />
        </button>
        <span aria-live="polite">
          Tiers {page * pageSize + 1}–{Math.min(view.maxTier, (page + 1) * pageSize)}
        </span>
        <button
          className="icon-button"
          aria-label="Next tiers"
          disabled={page >= pages - 1}
          onClick={() => turn(page + 1)}
        >
          <Icon name="arrow" size={16} />
        </button>
        <button
          className="practice-entry"
          onClick={() => {
            const ready = view.tiers.find(
              (t) => t.free.state === 'eligible' || t.premium.state === 'eligible',
            )
            const focus = ready?.tier ?? Math.min(view.maxTier, view.tier + 1)
            setPage(Math.floor((focus - 1) / pageSize))
            show(focus)
          }}
        >
          Current tier
        </button>
      </div>
      <div className="pass-board">
        <div className="pass-lanes" aria-hidden="true">
          <span>Tier</span>
          <span>Free</span>
          <span>Premium</span>
        </div>
        <ol
          className="pass-track"
          ref={track}
          aria-label="Reward track"
          tabIndex={0}
          onScroll={(e) => {
            // Keep the page label in step with manual scrolling.
            const list = e.currentTarget,
              column = list.firstElementChild as HTMLElement | null
            if (!column) return
            const first = Math.round(list.scrollLeft / (column.offsetWidth + 6))
            const visible = Math.floor(list.clientWidth / (column.offsetWidth + 6))
            const end = list.scrollLeft + list.clientWidth >= list.scrollWidth - 4
            setPage(Math.floor((end ? view.maxTier - visible : first) / pageSize))
          }}
        >
          {view.tiers.map((t) => (
            <li
              key={t.tier}
              data-tier={t.tier}
              className={
                'pass-tier' +
                (t.tier <= view.tier ? ' reached' : '') +
                (t.tier === view.tier + 1 ? ' next' : '')
              }
            >
              <span className="pass-tier-number">
                {t.tier}
                <small>{t.xp.toLocaleString()} XP</small>
              </span>
              {(['free', 'premium'] as const).map((side) => (
                <RewardCard
                  key={side}
                  reward={t[side]}
                  busy={busy}
                  select={() => setSelected({ tier: t.tier, track: side })}
                  claim={() => void run(() => claimPassReward(season.id, t.tier, side), claimed)}
                />
              ))}
            </li>
          ))}
        </ol>
      </div>
      {detail && (
        <section className="pass-detail" aria-label="Reward details">
          <RewardArt reward={detail.reward} animated />
          <div>
            <strong>{rewardName(detail.reward)}</strong>
            <small>
              Tier {detail.tier} · {detail.track === 'free' ? 'Free' : 'Premium'} track ·{' '}
              {design
                ? design.rarity + ' ' + (slotNames[design.slot] ?? design.slot)
                : detail.reward.kind === 'coins'
                  ? 'Coins buy cosmetics in the shop'
                  : 'Crystals are a reserved premium currency'}
            </small>
            {design?.description && <p>{design.description}</p>}
            <p className={'pass-detail-state state-' + detail.state}>
              {detail.state === 'claimed'
                ? detail.outcome === 'converted'
                  ? 'Claimed. You already owned this design, so coins were credited instead.'
                  : detail.outcome === 'recorded'
                    ? 'Claimed. You already owned this design.'
                    : 'Claimed and added to your collection.'
                : detail.state === 'locked'
                  ? 'Reach tier ' +
                    detail.tier +
                    ' (' +
                    view.tiers[detail.tier - 1]!.xp.toLocaleString() +
                    ' XP) to unlock.'
                  : detail.state === 'premium-required'
                    ? 'Tier reached. Requires the premium track for this season.'
                    : detail.state === 'expired'
                      ? 'The claim period ended before this reward was claimed.'
                      : 'Ready to claim.'}
            </p>
            {detail.duplicate && (
              <p className="pass-duplicate">
                You already own this design.{' '}
                {detail.duplicate.coins
                  ? 'Claiming credits ' + detail.duplicate.coins + ' coins instead.'
                  : 'Claiming records the reward without a substitute.'}
              </p>
            )}
            <p className="pass-cosmetic-note">
              Battle Pass rewards are cosmetic and never change gameplay.
            </p>
          </div>
          <div className="pass-detail-actions">
            {detail.state === 'eligible' && (
              <button
                className="lobby-primary"
                disabled={busy}
                onClick={() =>
                  void run(() => claimPassReward(season.id, detail.tier, detail.track), claimed)
                }
              >
                Claim reward
              </button>
            )}
            <button className="practice-entry" onClick={() => setSelected(null)}>
              Close details
            </button>
          </div>
        </section>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
