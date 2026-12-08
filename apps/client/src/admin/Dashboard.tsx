import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type {
  AnalyticsReport,
  AnalyticsSection,
  AnalyticsCohort,
  PaymentReportMode,
} from '@mutant-io/shared'
import { TrendChart } from './TrendChart'

const base = '/arena-net/analytics/'
const day = (t: number) => new Date(t).toISOString().slice(0, 10)
const pct = (v: number | null) => (v === null ? '—' : (v * 100).toFixed(1) + '%')
const num = (v: number | null) => (v === null ? '—' : v.toLocaleString())
const money = (minor: number | null, currency: string) =>
  minor === null
    ? '—'
    : new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: currency.toUpperCase(),
      }).format(minor / 100)
const duration = (s: number | null) => {
  if (s === null) return '—'
  const m = Math.floor(s / 60)
  return m ? `${m}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="tile">
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  )
}

function Section({
  id,
  title,
  query,
  children,
  empty,
}: {
  id: AnalyticsSection
  title: string
  query: string
  children: ReactNode
  empty?: boolean
}) {
  return (
    <section className="panel" aria-labelledby={'h-' + id}>
      <header>
        <h2 id={'h-' + id}>{title}</h2>
        <a href={`${base}export?section=${id}&${query}`} download>
          Export CSV
        </a>
      </header>
      {empty ? <p className="empty">No recorded data for this section in this range.</p> : children}
    </section>
  )
}

function Table<T>({ rows, columns }: { rows: T[]; columns: [string, (row: T) => ReactNode][] }) {
  if (!rows.length) return <p className="empty">No rows in this range.</p>
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {columns.map(([h]) => (
              <th scope="col" key={h}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map(([h, cell]) => (
                <td key={h}>{cell(r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** One-hue horizontal bars for ordered steps. Values are printed beside every bar. */
function Funnel({ steps }: { steps: { step: string; players: number }[] }) {
  const top = Math.max(1, ...steps.map((s) => s.players))
  return (
    <ol className="funnel">
      {steps.map((s, i) => (
        <li key={s.step}>
          <span className="step">{s.step}</span>
          <span className="bar">
            {s.players > 0 && <i style={{ width: `${(s.players / top) * 100}%` }} />}
          </span>
          <span className="value">
            {s.players.toLocaleString()}
            {i > 0 && steps[0]!.players > 0 && (
              <small> · {pct(s.players / steps[0]!.players)}</small>
            )}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** Real-money commerce. Every amount excludes tax; definitions are in docs/analytics.md. */
function Commerce({ report, query }: { report: AnalyticsReport; query: string }) {
  const c = report.commerce
  const $ = (minor: number | null) => money(minor, c.currency)
  const s = c.subscriptions
  return (
    <Section id="commerce" title="Revenue and purchases" query={query}>
      {c.mode === 'sandbox' ? (
        <p className="banner" role="note">
          Sandbox test payments: no real money moved, and none of this is revenue.
        </p>
      ) : (
        <p className="note">
          Real payments confirmed by Stripe, in {c.currency.toUpperCase()}, before tax. Refunds and
          lost chargebacks are subtracted from the payments they reversed, so a recent range can
          still fall.
        </p>
      )}
      <div className="tiles">
        <Tile label="Net revenue" value={$(c.netMinor)} note={`${$(c.grossMinor)} gross`} />
        <Tile
          label="Paying players"
          value={num(c.payers)}
          note={`${c.payments} payments · ${c.untrackedPayers} outside analytics`}
        />
        <Tile label="ARPPU" value={$(c.arppuMinor)} note="net revenue per paying player" />
        <Tile
          label="ARPU"
          value={$(c.arpuMinor)}
          note={`net revenue per active player (${c.activePlayers})`}
        />
        <Tile
          label="Checkout completion"
          value={pct(c.checkouts.rate)}
          note={`${c.checkouts.completed} of ${c.checkouts.started} checkouts paid`}
        />
        <Tile
          label="Visitor conversion"
          value={pct(c.visitorConversion.rate)}
          note={`${c.visitorConversion.converted} of ${c.visitorConversion.visitors} premium shop visitors paid`}
        />
        <Tile label="Offer previewers" value={num(c.previewers)} />
        <Tile
          label="Refund rate"
          value={pct(c.refunds.rate)}
          note={`${c.refunds.payments} payments · ${$(c.refundedMinor)}`}
        />
        <Tile
          label="Dispute rate"
          value={pct(c.disputes.rate)}
          note={`${c.disputes.payments} payments · ${$(c.chargebackMinor)} lost`}
        />
        <Tile
          label="Repeat purchasers"
          value={pct(c.repeat.rate)}
          note={`${c.repeat.repeaters} of ${c.repeat.buyers} bought more than one order`}
        />
      </div>
      <Table
        rows={c.products}
        columns={[
          ['Offer', (p) => p.product],
          ['Payments', (p) => p.payments],
          ['Payers', (p) => p.payers],
          ['Gross', (p) => $(p.grossMinor)],
          ['Refunded and lost', (p) => $(p.refundedMinor)],
          ['Net', (p) => $(p.netMinor)],
        ]}
      />
      {s.offered ? (
        <div className="tiles">
          <Tile label="Members" value={num(s.subscribers)} note="paid a membership month" />
          <Tile label="New memberships" value={num(s.started)} />
          <Tile
            label="Renewal rate"
            value={pct(s.retention)}
            note={`${s.renewed} of ${s.renewalsDue} months that ended were renewed`}
          />
          <Tile label="Cancellations" value={num(s.cancellations)} />
        </div>
      ) : (
        <p className="note">The membership is not on sale, so there is no subscription data.</p>
      )}
    </Section>
  )
}

/** Inside the admin portal the dashboard is a section of the portal's page, not a page of its own. */
export function Dashboard({ embedded = false }: { embedded?: boolean }) {
  const Frame = embedded ? 'section' : 'main',
    Title = embedded ? 'h2' : 'h1'
  const today = day(Date.now())
  const [owner, setOwner] = useState<{ owner: boolean; configured: boolean } | null>(null)
  const [from, setFrom] = useState(day(Date.now() - 29 * 86_400_000)),
    [to, setTo] = useState(today),
    [cohort, setCohort] = useState<AnalyticsCohort>('player'),
    [payments, setPayments] = useState<PaymentReportMode>('live')
  const [report, setReport] = useState<AnalyticsReport | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false)
  const query = new URLSearchParams({ from, to, cohort, payments }).toString()

  useEffect(() => {
    fetch(base + 'owner', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(Error())))
      .then(setOwner, () => setError('Analytics are unavailable on this server.'))
  }, [])
  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const r = await fetch(base + 'report?' + query, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const body = await r.json()
      if (!r.ok) throw Error(body.error ?? 'Report unavailable.')
      setReport(body as AnalyticsReport)
    } catch (e) {
      setReport(null)
      setError(e instanceof Error ? e.message : 'Report unavailable.')
    } finally {
      setLoading(false)
    }
  }, [query])
  useEffect(() => {
    if (owner?.owner) void load()
    // Loads once on entry. Filter changes apply with the button so a half-typed date is never sent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner])

  if (!owner)
    return (
      <main className="admin">
        <h1>Product analytics</h1>
        <p role={error ? 'alert' : 'status'}>{error || 'Checking access…'}</p>
      </main>
    )
  if (!owner.owner)
    return (
      <main className="admin">
        <h1>Product analytics</h1>
        <p>
          This dashboard is available only to the operator account.{' '}
          {owner.configured
            ? 'Sign in to the game with that account, then reload this page.'
            : 'No operator email is configured on this server.'}
        </p>
        <p>
          <a href="/">Return to the game</a>
        </p>
      </main>
    )

  const r = report
  const noEvents = !!r && r.recordedEvents === 0
  return (
    <Frame className="admin" aria-label="Product analytics">
      <header className="admin-head">
        <Title>Product analytics</Title>
        {r?.range.environment === 'development' && (
          <p className="banner" role="note">
            Development server: these numbers come from a local database, not from players.
          </p>
        )}
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault()
            void load()
          }}
        >
          <label>
            From
            <input
              type="date"
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
              required
            />
          </label>
          <label>
            To (UTC)
            <input
              type="date"
              value={to}
              max={today}
              onChange={(e) => setTo(e.target.value)}
              required
            />
          </label>
          <label>
            Traffic
            <select value={cohort} onChange={(e) => setCohort(e.target.value as AnalyticsCohort)}>
              <option value="player">Players</option>
              <option value="internal">Internal test accounts</option>
            </select>
          </label>
          <label>
            Payments
            <select
              value={payments}
              onChange={(e) => setPayments(e.target.value as PaymentReportMode)}
            >
              <option value="live">Real payments</option>
              <option value="sandbox">Sandbox test payments</option>
            </select>
          </label>
          <button type="submit" disabled={loading}>
            {loading ? 'Loading…' : 'Apply'}
          </button>
        </form>
        {error && <p role="alert">{error}</p>}
        {r && (
          <p className="meta">
            {r.range.from} to {r.range.to} UTC · last complete day {r.range.lastCompleteDay} ·
            generated {new Date(r.generatedAt).toLocaleString()} ·{' '}
            {r.recordedEvents.toLocaleString()} recorded events. Bots, sandbox play, closed and
            opted-out accounts are never counted.
          </p>
        )}
        {noEvents && (
          <p className="banner" role="status">
            No analytics events were recorded in this range. Sections below show only what the game
            tables already hold.
          </p>
        )}
      </header>
      {r && (
        <>
          <Section id="active" title="Active players" query={query} empty={!r.active.days.length}>
            <div className="tiles">
              <Tile label="DAU" value={num(r.active.dau)} note={'on ' + r.range.lastCompleteDay} />
              <Tile label="WAU" value={num(r.active.wau)} note="7 days to last complete day" />
              <Tile label="MAU" value={num(r.active.mau)} note="30 days to last complete day" />
              <Tile label="New players" value={num(r.active.newPlayers)} />
              <Tile label="Returning players" value={num(r.active.returningPlayers)} />
            </div>
            <TrendChart
              title="Active players per UTC day"
              rows={r.active.days.map((d) => ({
                x: d.day,
                values: { active: d.active, new: d.new, returning: d.returning },
              }))}
              series={[
                { key: 'active', label: 'Active', color: '--series-1' },
                { key: 'new', label: 'New', color: '--series-2' },
                { key: 'returning', label: 'Returning', color: '--series-3' },
              ]}
            />
          </Section>

          <Section
            id="retention"
            title="Retention cohorts"
            query={query}
            empty={!r.retention.cohorts.length}
          >
            <div className="tiles">
              {(['d1', 'd7', 'd30'] as const).map((k) => (
                <Tile
                  key={k}
                  label={k.toUpperCase() + ' retention'}
                  value={pct(r.retention.overall[k].rate)}
                  note={`${r.retention.overall[k].retained} of ${r.retention.overall[k].eligible} eligible`}
                />
              ))}
            </div>
            <p className="note">
              A cohort is the players first seen on a UTC day. Day N counts those active exactly N
              days later. A blank cell means the cohort is too young for that day.
            </p>
            <Table
              rows={r.retention.cohorts}
              columns={[
                ['Cohort', (c) => c.day],
                ['Players', (c) => c.size],
                ['D1', (c) => pct(c.d1)],
                ['D7', (c) => pct(c.d7)],
                ['D30', (c) => pct(c.d30)],
              ]}
            />
          </Section>

          <Section id="sessions" title="Sessions and onboarding" query={query}>
            <div className="tiles">
              <Tile label="Sessions" value={num(r.sessions.count)} />
              <Tile label="Mean session" value={duration(r.sessions.meanSeconds)} />
              <Tile label="Median session" value={duration(r.sessions.medianSeconds)} />
              <Tile
                label="First-match completion"
                value={pct(r.firstMatch.rate)}
                note={`${r.firstMatch.completed} of ${r.firstMatch.joined} first joins`}
              />
              <Tile
                label="Respawn rate"
                value={pct(r.respawn.rate)}
                note={`${r.respawn.respawns} respawns after ${r.respawn.deaths} deaths`}
              />
            </div>
            <TrendChart
              title="Median session length per UTC day (minutes)"
              rows={r.sessions.days.map((d) => ({
                x: d.day,
                values: { median: d.medianSeconds === null ? null : d.medianSeconds / 60 },
              }))}
              series={[{ key: 'median', label: 'Median minutes', color: '--series-1' }]}
              format={(v) => v.toFixed(1)}
            />
          </Section>

          <Section id="funnel" title="Registration funnel" query={query} empty={!r.funnel.length}>
            <div className="tiles">
              <Tile
                label="Registration conversion"
                value={pct(r.registration.rate)}
                note={`${r.registration.registered} of ${r.registration.guests} new guests`}
              />
              {r.landing && (
                <Tile
                  label="Consenting landing visits"
                  value={num(r.landing.visits)}
                  note="Opt-in visit funnel only"
                />
              )}
            </div>
            <Funnel steps={r.funnel} />
          </Section>

          <Section id="ranked" title="Ranked matchmaking" query={query}>
            <div className="tiles">
              <Tile
                label="Participation"
                value={pct(r.ranked.participation)}
                note={`${r.ranked.participants} of ${r.ranked.active} active`}
              />
              <Tile label="Queue entries" value={num(r.ranked.entered)} />
              <Tile label="Matches found" value={num(r.ranked.found)} />
              <Tile
                label="Abandonment"
                value={pct(r.ranked.abandonment)}
                note={`${r.ranked.left} left · ${r.ranked.declined} declined`}
              />
              <Tile label="Median wait" value={duration(r.ranked.medianWaitSeconds)} />
              <Tile label="Completed matches" value={num(r.ranked.completed)} />
            </div>
            <Table
              rows={r.ranked.modes}
              columns={[
                ['Mode', (m) => m.mode],
                ['Rated results', (m) => m.matches],
              ]}
            />
          </Section>

          <Section id="modes" title="Mode popularity" query={query}>
            <Table
              rows={r.modes}
              columns={[
                ['Mode', (m) => m.mode],
                ['Sessions', (m) => m.sessions],
                ['Players', (m) => m.players],
                ['Hours played', (m) => (m.seconds / 3600).toFixed(1)],
              ]}
            />
          </Section>

          <Section id="missions" title="Missions" query={query}>
            <div className="tiles">
              <Tile label="Assigned" value={num(r.missions.assigned)} />
              <Tile label="Completion rate" value={pct(r.missions.completionRate)} />
              <Tile label="Claim rate" value={pct(r.missions.claimRate)} />
              <Tile label="Players who opened Missions" value={num(r.missions.viewers)} />
            </div>
          </Section>

          <Section id="battle-pass" title="Battle Pass" query={query}>
            <div className="tiles">
              <Tile label="Season" value={r.battlePass.season ?? 'None'} />
              <Tile
                label="Engagement"
                value={pct(r.battlePass.engagement)}
                note={`${r.battlePass.unlockers} of ${r.battlePass.active} active unlocked a tier`}
              />
              <Tile label="Players who opened the pass" value={num(r.battlePass.viewers)} />
            </div>
            <Table
              rows={r.battlePass.tiers}
              columns={[
                ['Highest tier', (t) => t.tier],
                ['Players', (t) => t.players],
              ]}
            />
          </Section>

          <Section id="shop" title="Shop and cosmetics" query={query}>
            <div className="tiles">
              <Tile
                label="Shop conversion"
                value={pct(r.shop.conversion)}
                note={`${r.shop.buyers} of ${r.shop.viewers} viewers bought with virtual currency`}
              />
              <Tile label="Players who previewed" value={num(r.shop.previewers)} />
            </div>
            <div className="split">
              <Table
                rows={r.shop.purchases}
                columns={[
                  ['Design', (p) => p.item],
                  ['Purchases', (p) => p.purchases],
                  ['Coins', (p) => p.coins],
                  ['Crystals', (p) => p.crystals],
                ]}
              />
              <Table
                rows={r.shop.equipped}
                columns={[
                  ['Equipped design', (p) => p.item],
                  ['Players', (p) => p.players],
                ]}
              />
            </div>
          </Section>

          <Commerce report={r} query={query} />

          <Section id="economy" title="Economy health" query={query}>
            <div className="split">
              <Table
                rows={r.economy.flows}
                columns={[
                  ['Currency', (f) => f.currency],
                  ['Reason', (f) => f.reason],
                  ['Sources', (f) => f.credits.toLocaleString()],
                  ['Sinks', (f) => f.debits.toLocaleString()],
                  ['Entries', (f) => f.entries],
                ]}
              />
              <Table
                rows={r.economy.balances}
                columns={[
                  ['Currency', (b) => b.currency],
                  ['Held in total', (b) => b.total.toLocaleString()],
                  ['Holders', (b) => b.holders],
                  ['Median balance', (b) => num(b.median)],
                ]}
              />
            </div>
          </Section>

          <Section id="server" title="Server performance" query={query}>
            <div className="tiles">
              <Tile
                label="Analytics events recorded"
                value={num(r.server.analyticsQueue.recorded)}
                note="since server start"
              />
              <Tile label="Dropped" value={num(r.server.analyticsQueue.dropped)} />
              <Tile label="Pending" value={num(r.server.analyticsQueue.pending)} />
              <Tile
                label="Last flush"
                value={
                  r.server.analyticsQueue.lastFlushMs === null
                    ? '—'
                    : r.server.analyticsQueue.lastFlushMs.toFixed(1) + ' ms'
                }
              />
            </div>
            <TrendChart
              title="Tick p95 per 5-minute sample (ms)"
              rows={r.server.samples.map((s) => ({
                x: s.at.slice(0, 16).replace('T', ' '),
                values: { tick: s.tickP95Ms, snapshot: s.snapshotP95Ms },
              }))}
              series={[
                { key: 'tick', label: 'Tick p95', color: '--series-1' },
                { key: 'snapshot', label: 'Snapshot p95', color: '--series-2' },
              ]}
              format={(v) => v.toFixed(2)}
            />
            <TrendChart
              title="Connected players per sample"
              rows={r.server.samples.map((s) => ({
                x: s.at.slice(0, 16).replace('T', ' '),
                values: { players: s.players },
              }))}
              series={[{ key: 'players', label: 'Players', color: '--series-1' }]}
            />
          </Section>
        </>
      )}
    </Frame>
  )
}
