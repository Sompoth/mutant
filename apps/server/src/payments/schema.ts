import { commercialCatalogProblems, commercialOffers } from '@mutant-io/game-config'
import type { TransactionSql } from 'postgres'

/**
 * Schema version 18: real-money orders. Grants reuse `entitlement_grants` and
 * `entitlement_revocations`, and currency reuses the ledger, so these tables only record what the
 * payment provider did and which order produced which grant. Money is integer minor units.
 */
export const paymentSchema = `
create table commercial_products (
 id text primary key check(id ~ '^[a-z0-9][a-z0-9.-]{1,59}$'), name text not null check(length(name) between 1 and 60),
 billing text not null check(billing in ('one-time','per-season','monthly')),
 purchase_limit text not null check(purchase_limit in ('none','account','season')),
 amount_minor integer not null check(amount_minor between 50 and 100000), currency text not null check(currency ~ '^[a-z]{3}$'),
 enabled boolean not null, updated_at timestamptz not null
);
create table commercial_product_changes (
 id bigint generated always as identity primary key, product text not null references commercial_products,
 amount_minor integer not null, currency text not null, enabled boolean not null,
 reason text not null check(length(reason) between 1 and 100), changed_at timestamptz not null
);
create trigger immutable_product_changes before update or delete or truncate on commercial_product_changes
 for each statement execute function reject_ledger_change();
create table commercial_price_mappings (
 product text not null references commercial_products, mode text not null check(mode in ('sandbox','live')),
 provider text not null check(provider='stripe'), provider_price text not null,
 verified_amount integer, verified_currency text, verified_at timestamptz, updated_at timestamptz not null,
 primary key(product,mode,provider), unique(provider,mode,provider_price)
);
create table payment_customers (
 account uuid not null references profiles, provider text not null, mode text not null check(mode in ('sandbox','live')),
 customer text not null, created_at timestamptz not null,
 primary key(account,provider,mode), unique(provider,mode,customer)
);
create table payment_orders (
 id uuid primary key, account uuid not null references profiles, product text not null references commercial_products,
 season text references seasons, entitlement_product text not null,
 provider text not null, mode text not null check(mode in ('sandbox','live')),
 amount_minor integer not null check(amount_minor>0), currency text not null check(currency ~ '^[a-z]{3}$'),
 status text not null check(status in ('open','paid','fulfilled','failed','expired','refunded','disputed','charged-back','review')),
 status_reason text, exclusive_key text, customer text, payment_intent text, subscription text,
 created_at timestamptz not null, updated_at timestamptz not null, paid_at timestamptz, fulfilled_at timestamptz,
 check((product='battle-pass.premium')=(season is not null))
);
create index order_owner on payment_orders(account,created_at desc);
-- At most one live order per limited offer and account (and season). A refunded order frees it.
create unique index order_exclusive on payment_orders(exclusive_key)
 where exclusive_key is not null and status in ('open','paid','fulfilled','disputed','review');
create unique index order_payment_intent on payment_orders(provider,mode,payment_intent) where payment_intent is not null;
create unique index order_subscription on payment_orders(provider,mode,subscription) where subscription is not null;
create table payment_attempts (
 id uuid primary key, order_id uuid not null references payment_orders, provider_session text,
 checkout_url text, status text not null check(status in ('creating','open','completed','expired','failed')),
 created_at timestamptz not null, expires_at timestamptz not null, updated_at timestamptz not null
);
create unique index attempt_session on payment_attempts(provider_session) where provider_session is not null;
create unique index attempt_open on payment_attempts(order_id) where status in ('creating','open');
create table payment_events (
 provider text not null, mode text not null check(mode in ('sandbox','live')), event text not null, type text not null,
 created_at timestamptz not null, received_at timestamptz not null, order_id uuid references payment_orders,
 outcome text not null, primary key(provider,mode,event)
);
create index event_order on payment_events(order_id);
create table purchase_fulfillments (
 entitlement uuid primary key references entitlement_grants, order_id uuid not null references payment_orders,
 invoice text, fulfilled_at timestamptz not null
);
create unique index fulfillment_once on purchase_fulfillments(order_id) where invoice is null;
create unique index fulfillment_invoice on purchase_fulfillments(invoice) where invoice is not null;
create trigger immutable_fulfillments before update or delete or truncate on purchase_fulfillments
 for each statement execute function reject_ledger_change();
create table payment_refunds (
 provider text not null, mode text not null, refund text not null, order_id uuid references payment_orders,
 payment_intent text, amount_minor integer not null check(amount_minor>0), currency text not null,
 status text not null, reason text, created_at timestamptz not null, updated_at timestamptz not null,
 primary key(provider,mode,refund)
);
create table payment_disputes (
 provider text not null, mode text not null, dispute text not null, order_id uuid references payment_orders,
 payment_intent text, amount_minor integer not null, currency text not null,
 status text not null, reason text not null, created_at timestamptz not null, updated_at timestamptz not null,
 primary key(provider,mode,dispute)
);
create table payment_subscriptions (
 provider text not null, mode text not null, subscription text not null,
 account uuid not null references profiles, order_id uuid not null references payment_orders,
 customer text, status text not null, cancel_at_period_end boolean not null, current_period_end timestamptz,
 updated_at timestamptz not null, primary key(provider,mode,subscription)
);
-- Paid entitlements are ordinary grants. This view joins each one to the order that bought it.
create view commercial_entitlements as
 select g.source entitlement, g.account, g.product, g.starts_at, g.ends_at, r.revoked_at, r.reason revoked_reason,
  f.order_id, f.invoice, o.product offer, o.mode, o.amount_minor, o.currency
 from purchase_fulfillments f join entitlement_grants g on g.source=f.entitlement
 join payment_orders o on o.id=f.order_id left join entitlement_revocations r on r.source=g.source;
`

/**
 * Stage 11.2 (migration 19). A checkout request carries the client's confirmation key, so a repeated
 * click or a retried request returns the same order instead of opening a second payment. Status reads
 * consult the provider at most once per throttle window per attempt.
 */
export const checkoutSchema = `
alter table payment_orders add column request_key uuid;
create unique index order_request on payment_orders(account,request_key) where request_key is not null;
alter table payment_attempts add column checked_at timestamptz;
`

/**
 * Stage 11.3 (migration 20). `payment_events` becomes a durable inbox: a verified event is committed
 * as `pending` with its normalized payload before processing, and stays pending, with its attempt
 * count and next retry time, until one transaction applies it. Events recorded before this
 * migration were applied in the same transaction that stored them, so they are `applied`.
 */
export const fulfillmentSchema = `
alter table payment_events add column state text not null default 'applied' check(state in ('pending','applied'));
alter table payment_events alter column state drop default;
alter table payment_events add column payload jsonb;
alter table payment_events add column attempts integer not null default 0 check(attempts>=0);
alter table payment_events add column next_attempt_at timestamptz;
alter table payment_events add column last_error text;
alter table payment_events add column applied_at timestamptz;
create index event_pending on payment_events(mode,next_attempt_at) where state='pending';
alter table payment_attempts add column provider_price text;
create table payment_reconciliations (
 id uuid primary key, mode text not null check(mode in ('sandbox','live')), trigger text not null,
 started_at timestamptz not null, finished_at timestamptz not null, summary jsonb not null
);
`

/**
 * Migration 22: offers the game cannot deliver yet are switched off with a recorded change, so an
 * existing database matches the catalog. Re-enabling one is an operator decision after release.
 */
export async function disableUnreleasedOffers(tx: TransactionSql, at: Date) {
  for (const o of commercialOffers.filter((c) => !c.released)) {
    const [row] = await tx`update commercial_products set enabled=false,updated_at=${at}
      where id=${o.id} and enabled returning amount_minor,currency`
    if (row)
      await tx`insert into commercial_product_changes(product,amount_minor,currency,enabled,reason,changed_at)
        values(${o.id},${row.amount_minor},${row.currency},false,'not yet released',${at})`
  }
}

/** Seeds the proposed catalog. Prices and availability change later through recorded changes. */
export async function seedCommercialProducts(tx: TransactionSql, at: Date) {
  const problems = commercialCatalogProblems()
  if (problems.length) throw Error('Commercial catalog is invalid: ' + problems.join('; '))
  for (const o of commercialOffers) {
    await tx`insert into commercial_products(id,name,billing,purchase_limit,amount_minor,currency,enabled,updated_at)
      values(${o.id},${o.name},${o.billing},${o.limit},${o.amountMinor},${o.currency},${o.enabledByDefault},${at})`
    await tx`insert into commercial_product_changes(product,amount_minor,currency,enabled,reason,changed_at)
      values(${o.id},${o.amountMinor},${o.currency},${o.enabledByDefault},'initial catalog',${at})`
  }
}

/**
 * Schema version 25 (Stage 11.7). The amount the customer was charged, including any tax Stripe Tax
 * added. Null for orders paid before it was recorded, whose total equals `amount_minor`. Refunds are
 * limited by the charged total; revenue figures use `amount_minor`, which excludes tax. The indexes
 * serve the commerce report's range scans and its per-payment refund and dispute lookups.
 */
export const paymentTotalsSchema = `
alter table payment_orders add column amount_total_minor integer check(amount_total_minor>0);
create index order_paid on payment_orders(mode,paid_at) where paid_at is not null;
create index order_created on payment_orders(mode,created_at);
create index period_created on subscription_periods(mode,created_at);
create index refund_payment on payment_refunds(mode,payment_intent);
create index dispute_payment on payment_disputes(mode,payment_intent);
`
