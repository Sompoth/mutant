import type { TransactionSql } from 'postgres'
import { commercialOffers, vipOffer } from '@mutant-io/game-config'
import type { CommerceReport, PaymentReportMode } from '@mutant-io/shared'
import { people, type ReportCohort } from './reports.js'

const rate = (n: number, d: number) => (d > 0 ? Number((n / d).toFixed(4)) : null)
const num = (v: unknown) => Number(v ?? 0)
const perHead = (n: number, d: number) => (d > 0 ? Math.round(n / d) : null)
/** Every offer is priced in one currency; the report covers that currency only. */
const currency = commercialOffers[0]!.currency

/**
 * Real-money commerce for one payment mode, from the payment records the server verified with
 * Stripe. It runs inside the analytics report's read-only transaction, off the game loop.
 *
 * A payment is a one-time order Stripe confirmed (`paid_at`), or one paid membership invoice.
 * Revenue is the catalog price, which excludes tax; refunds and lost chargebacks are scaled by
 * price over the charged total, so the tax share they returned is removed as well.
 *
 * Payers include closed and analytics-opted-out accounts, because revenue has to agree with
 * Stripe. Funnel steps that need browser events (visits, previews) can only count people who
 * allow analytics; `untrackedPayers` says how many payers fall outside them.
 */
export async function commerceReport(
  db: TransactionSql,
  cohort: ReportCohort,
  mode: PaymentReportMode,
  from: string,
  to: string,
  end: string,
  now: Date,
): Promise<CommerceReport> {
  const P = () => people(db, cohort)
  // Every account of the cohort, by person, including closed and opted-out ones.
  const buyers = () => db`select p.id account, o.id person from profiles p
    left join analytics_aliases a on a.guest=p.id
    join profiles o on o.id=coalesce(a.account,p.id) where o.analytics_cohort=${cohort}`
  const charges = () => db`select o.id order_id, b.person, o.product, o.payment_intent,
      o.amount_minor price, coalesce(o.amount_total_minor,o.amount_minor) charged, o.paid_at at
    from payment_orders o join (${buyers()}) b on b.account=o.account
    where o.mode=${mode} and o.currency=${currency} and o.subscription is null and o.paid_at is not null
      and o.paid_at>=${from}::date and o.paid_at<${end}::date
    union all
    select o.id, b.person, o.product, s.payment_intent, least(o.amount_minor,s.amount_minor), s.amount_minor, s.created_at
    from subscription_periods s join payment_orders o on o.id=s.order_id join (${buyers()}) b on b.account=s.account
    where s.mode=${mode} and s.currency=${currency} and s.amount_minor>0
      and s.created_at>=${from}::date and s.created_at<${end}::date`
  // Per payment: the pre-tax share refunded and lost to chargebacks, as known now.
  const settled = () => db`select c.*,
      coalesce((select sum(round(f.amount_minor::numeric*c.price/c.charged)) from payment_refunds f
        where f.mode=${mode} and f.payment_intent=c.payment_intent and f.status='succeeded'),0)::bigint refunded,
      coalesce((select sum(round(d.amount_minor::numeric*c.price/c.charged)) from payment_disputes d
        where d.mode=${mode} and d.payment_intent=c.payment_intent and d.status='lost'),0)::bigint lost,
      exists(select 1 from payment_disputes d where d.mode=${mode} and d.payment_intent=c.payment_intent) disputed
    from (${charges()}) c`

  const [money] = await db`with s as (${settled()}), x as (${P()})
    select count(*)::int payments, count(distinct s.person)::int payers,
      (count(distinct s.person) filter (where not exists(select 1 from x where x.person=s.person)))::int untracked,
      coalesce(sum(s.price),0)::bigint gross, coalesce(sum(s.refunded),0)::bigint refunded,
      coalesce(sum(s.lost),0)::bigint lost,
      (count(*) filter (where s.refunded>0))::int refunded_payments,
      (count(*) filter (where s.disputed))::int disputed_payments
    from s`
  const products = await db`with s as (${settled()})
    select s.product, count(*)::int payments, count(distinct s.person)::int payers,
      sum(s.price)::bigint gross, sum(s.refunded)::bigint refunded, sum(s.lost)::bigint lost
    from s group by s.product order by gross desc, s.product`
  const [repeat] = await db`with s as (${settled()}),
      per as (select person, count(distinct order_id) orders from s group by person)
    select count(*)::int buyers, (count(*) filter (where orders>1))::int repeaters from per`

  // Checkout requests become orders; Stripe confirmation is the completion.
  const [checkouts] = await db`select count(*)::int started, count(distinct b.person)::int starters,
      (count(*) filter (where o.paid_at is not null))::int completed
    from payment_orders o join (${buyers()}) b on b.account=o.account
    where o.mode=${mode} and o.created_at>=${from}::date and o.created_at<${end}::date`

  const [funnel] = await db`with x as (${P()}),
      visitors as (select distinct x.person from analytics_events e join x on x.account=e.account
        where e.name='premium_shop_viewed' and e.day between ${from} and ${to}),
      paid as (select distinct person from (${charges()}) c)
    select (select count(*) from visitors)::int visitors,
      (select count(*) from visitors v join paid p using(person))::int converted,
      (select count(distinct x.person) from analytics_events e join x on x.account=e.account
        where e.name='premium_offer_previewed' and e.day between ${from} and ${to})::int previewers,
      (select count(distinct x.person) from analytics_events e join x on x.account=e.account
        where e.name='active_day' and e.day between ${from} and ${to})::int active`

  // Membership. A month is due to renew once its period ended; it renewed if a later month was paid.
  const [subs] = await db`with b as (${buyers()}),
      p as (select s.* from subscription_periods s join b on b.account=s.account where s.mode=${mode})
    select (select count(distinct b.person) from p join b on b.account=p.account
        where p.created_at>=${from}::date and p.created_at<${end}::date)::int subscribers,
      (select count(*) from payment_orders o join b on b.account=o.account where o.mode=${mode}
        and o.subscription is not null and o.paid_at>=${from}::date and o.paid_at<${end}::date)::int started,
      (select count(*) from p where p.period_end>=${from}::date and p.period_end<${end}::date and p.period_end<=${now})::int due,
      (select count(*) from p where p.period_end>=${from}::date and p.period_end<${end}::date and p.period_end<=${now}
        and exists(select 1 from p q where q.subscription=p.subscription and q.created_at>p.created_at))::int renewed,
      (select count(*) from payment_subscriptions s join b on b.account=s.account where s.mode=${mode}
        and (s.status='canceled' or s.cancel_at_period_end) and s.updated_at>=${from}::date and s.updated_at<${end}::date)::int cancellations,
      (exists(select 1 from commercial_products where id=${vipOffer} and enabled)
        or exists(select 1 from payment_orders where mode=${mode} and product=${vipOffer})) offered`

  const gross = num(money?.gross),
    refunded = num(money?.refunded),
    lost = num(money?.lost),
    net = gross - refunded - lost
  const payments = num(money?.payments),
    payers = num(money?.payers),
    active = num(funnel?.active)
  return {
    mode,
    currency,
    shopVisitors: num(funnel?.visitors),
    previewers: num(funnel?.previewers),
    checkouts: {
      started: num(checkouts?.started),
      starters: num(checkouts?.starters),
      completed: num(checkouts?.completed),
      rate: rate(num(checkouts?.completed), num(checkouts?.started)),
    },
    visitorConversion: {
      visitors: num(funnel?.visitors),
      converted: num(funnel?.converted),
      rate: rate(num(funnel?.converted), num(funnel?.visitors)),
    },
    payers,
    untrackedPayers: num(money?.untracked),
    activePlayers: active,
    payments,
    grossMinor: gross,
    refundedMinor: refunded,
    chargebackMinor: lost,
    netMinor: net,
    arppuMinor: perHead(net, payers),
    arpuMinor: perHead(net, active),
    refunds: {
      payments: num(money?.refunded_payments),
      rate: rate(num(money?.refunded_payments), payments),
    },
    disputes: {
      payments: num(money?.disputed_payments),
      rate: rate(num(money?.disputed_payments), payments),
    },
    repeat: {
      buyers: num(repeat?.buyers),
      repeaters: num(repeat?.repeaters),
      rate: rate(num(repeat?.repeaters), num(repeat?.buyers)),
    },
    products: products.map((p) => ({
      product: p.product,
      payments: p.payments,
      payers: p.payers,
      grossMinor: num(p.gross),
      refundedMinor: num(p.refunded) + num(p.lost),
      netMinor: num(p.gross) - num(p.refunded) - num(p.lost),
    })),
    subscriptions: {
      offered: !!subs?.offered,
      subscribers: num(subs?.subscribers),
      started: num(subs?.started),
      renewalsDue: num(subs?.due),
      renewed: num(subs?.renewed),
      retention: rate(num(subs?.renewed), num(subs?.due)),
      cancellations: num(subs?.cancellations),
    },
  }
}
