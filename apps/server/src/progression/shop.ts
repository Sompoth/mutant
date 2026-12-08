import { randomUUID } from 'node:crypto'
import {
  cosmeticCatalog,
  cosmeticsById,
  dayMs,
  premiumPassProduct,
  productRegistry,
  productsById,
  shopDesigns,
  type Cosmetic,
} from '@mutant-io/game-config'
import type { ShopView, StoreCollectionView } from '@mutant-io/shared'
import type { Sql, TransactionSql } from 'postgres'
import { AccountError } from './contracts.js'
import { changeBalance } from './ledger.js'
import { grantPremiumPassIn } from './entitlements.js'
import { seasonAt, type SeasonDb } from './season-calendar.js'

/**
 * Schema version 15. Catalog rows may cost crystals. Every purchase, refund and support adjustment
 * is an append-only record next to its ledger entry. Storefront collections are immutable
 * schedules: a listing ends at its stored date and never removes owned designs.
 */
export const shopSchema = `
alter table cosmetic_catalog drop constraint cosmetic_catalog_currency_check;
alter table cosmetic_catalog add constraint cosmetic_catalog_currency_check check (currency in ('coins','crystals','pass'));
create table cosmetic_purchases (
 id uuid primary key, account uuid not null references profiles, item text not null references cosmetic_catalog,
 currency text not null check(currency in ('coins','crystals')), price integer not null check(price>=0),
 collection text, ledger_source text not null, purchased_at timestamptz not null, unique(account,ledger_source)
);
create index purchase_owner on cosmetic_purchases(account,item);
create trigger immutable_purchases before update or delete or truncate on cosmetic_purchases
 for each statement execute function reject_ledger_change();
create table purchase_refunds (
 purchase uuid primary key references cosmetic_purchases, refunded_at timestamptz not null,
 reason text not null check(length(reason) between 1 and 100)
);
create trigger immutable_purchase_refunds before update or delete or truncate on purchase_refunds
 for each statement execute function reject_ledger_change();
create table balance_adjustments (
 source uuid primary key, account uuid not null references profiles, currency text not null check(currency in ('coins','crystals')),
 amount integer not null check(amount<>0), reason text not null check(length(reason) between 1 and 100), recorded_at timestamptz not null
);
create trigger immutable_adjustments before update or delete or truncate on balance_adjustments
 for each statement execute function reject_ledger_change();
create table storefront_collections (
 id text primary key check(id ~ '^[a-z0-9][a-z0-9-]{1,39}$'), name text not null, description text not null,
 starts_at timestamptz not null, ends_at timestamptz, items text[] not null, featured text[] not null,
 check(ends_at is null or ends_at>starts_at), check(cardinality(items) between 1 and 60)
);
create trigger immutable_storefront before update or delete or truncate on storefront_collections
 for each statement execute function reject_ledger_change();
`
const currencyOf = (item: Cosmetic) => item.currency ?? 'coins'

export interface CollectionDefinition {
  id: string
  name: string
  description: string
  startsAt: string
  endsAt: string | null
  items: string[]
  featured: string[]
}
export function validCollection(c: CollectionDefinition) {
  const utc = (s: string) =>
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(s) && Number.isFinite(Date.parse(s))
  return (
    /^[a-z0-9][a-z0-9-]{1,39}$/.test(c.id) &&
    typeof c.name === 'string' &&
    c.name.trim().length > 0 &&
    c.name.length <= 60 &&
    typeof c.description === 'string' &&
    c.description.length <= 200 &&
    utc(c.startsAt) &&
    (c.endsAt === null || (utc(c.endsAt) && Date.parse(c.endsAt) > Date.parse(c.startsAt))) &&
    Array.isArray(c.items) &&
    c.items.length > 0 &&
    c.items.length <= 60 &&
    new Set(c.items).size === c.items.length &&
    c.items.every((id) => {
      const item = cosmeticsById.get(id)
      return !!item && !item.source && item.price > 0
    }) &&
    Array.isArray(c.featured) &&
    c.featured.every((id) => c.items.includes(id))
  )
}
export async function scheduleCollection(db: Sql | TransactionSql, c: CollectionDefinition) {
  if (!validCollection(c))
    throw new AccountError(
      400,
      'A collection needs a lowercase ID, a name, UTC dates ending in Z, purchasable designs and featured designs from its list.',
    )
  const saved =
    await db`insert into storefront_collections(id,name,description,starts_at,ends_at,items,featured)
    values(${c.id},${c.name},${c.description},${c.startsAt},${c.endsAt},${c.items},${c.featured}) on conflict(id) do nothing returning id`
  if (!saved.length) throw new AccountError(409, 'Collection ' + c.id + ' already exists.')
}

/** Version 15 seeds the new designs, two collections and a purchase record for each earlier buy. */
export async function seedStorefront(tx: TransactionSql, at: Date) {
  const rows = shopDesigns.map((d) => ({
    id: d.id,
    slot: d.slot,
    rarity: d.rarity,
    price: d.price,
    currency: currencyOf(d),
  }))
  await tx`insert into cosmetic_catalog ${tx(rows, 'id', 'slot', 'rarity', 'price', 'currency')} on conflict do nothing`
  const season = await seasonAt(tx, at)
  const start = new Date(Math.floor(at.getTime() / dayMs) * dayMs).toISOString()
  const limited = [
    'abyssal-bloom',
    'aurora-film',
    'crown-of-cilia',
    'plasma-ribbon',
    'void-collapse',
    'nebula-banner',
  ]
  await scheduleCollection(tx, {
    id: 'field-expansion',
    name: 'Field Expansion',
    description: 'New nuclei, skins, trails and effects from the observation field.',
    startsAt: start,
    endsAt: null,
    items: shopDesigns.map((d) => d.id).filter((id) => !limited.includes(id)),
    featured: ['quasar-heart', 'tiger-filament', 'cilia-crown'],
  })
  await scheduleCollection(tx, {
    id: 'bioluminescence',
    name: 'Bioluminescence',
    description: 'Deep-water designs listed for this season. Owned designs stay yours afterwards.',
    startsAt: start,
    endsAt: season ? season.endsAt : new Date(Date.parse(start) + 56 * dayMs).toISOString(),
    items: limited,
    featured: ['abyssal-bloom', 'aurora-film'],
  })
  // Earlier purchases kept the design ID as their ledger source.
  await tx`insert into cosmetic_purchases(id,account,item,currency,price,collection,ledger_source,purchased_at)
    select gen_random_uuid(),l.account,l.source_event,l.currency,-l.amount,null,l.source_event,l.recorded_at
    from currency_ledger l join cosmetic_catalog c on c.id=l.source_event where l.reason='cosmetic-purchase'
    on conflict do nothing`
}

/** Scheduled collections live at `at`, preceded by the active season's own catalog. */
export async function activeCollections(db: SeasonDb, at: Date): Promise<StoreCollectionView[]> {
  const [season, rows] = await Promise.all([
    seasonAt(db, at),
    db`select * from storefront_collections where starts_at<=${at} and (ends_at is null or ends_at>${at}) order by starts_at,id`,
  ])
  const out: StoreCollectionView[] = []
  if (season)
    out.push({
      id: 'season-' + season.id,
      name: season.name + ' catalog',
      description: 'Designs offered for coins throughout the ' + season.name + ' season.',
      startsAt: season.startsAt,
      endsAt: season.endsAt,
      items: season.rules.catalog.filter((id) => (cosmeticsById.get(id)?.price ?? 0) > 0),
      featured: [],
      source: 'season',
    })
  // Without a season the original coin designs stay on permanent sale, as before Stage 10.5.
  else
    out.push({
      id: 'field-catalog',
      name: 'Field catalog',
      description: 'The original specimen designs, offered for coins.',
      startsAt: new Date(0).toISOString(),
      endsAt: null,
      items: cosmeticCatalog.filter((d) => !d.source && !d.pattern && d.price > 0).map((d) => d.id),
      featured: [],
      source: 'season',
    })
  for (const r of rows)
    out.push({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      startsAt: new Date(r.starts_at).toISOString(),
      endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
      items: r.items,
      featured: r.featured,
      source: 'scheduled',
    })
  return out
}

export async function shopView(
  db: SeasonDb,
  account: string,
  at: Date,
  developmentPurchases: boolean,
): Promise<ShopView> {
  const [[wallet], owned, equipped, listings, collections] = await Promise.all([
    db`select coins,crystals from profiles where id=${account} and closed_at is null`,
    db`select item from inventory where account=${account}`,
    db`select item from equipment where account=${account}`,
    db`select id,price,currency from cosmetic_catalog where currency<>'pass'`,
    activeCollections(db, at),
  ])
  if (!wallet) throw new AccountError(401, 'Guest session expired. Start a new guest to continue.')
  const has = new Set(owned.map((r) => String(r.item)))
  const worn = new Set(equipped.map((r) => String(r.item)))
  const items = cosmeticCatalog
    .filter((design) => !design.source)
    .flatMap((design) => {
      const row = listings.find((r) => r.id === design.id)
      if (!row) return []
      const listedIn = collections.filter((c) => c.items.includes(design.id)).map((c) => c.id)
      // A design leaves the storefront with its last listing but stays in an owner's inventory.
      if (!listedIn.length && !has.has(design.id)) return []
      return [
        {
          id: design.id,
          price: Number(row.price),
          currency: row.currency as 'coins' | 'crystals',
          owned: has.has(design.id),
          equipped: worn.has(design.id),
          listedIn,
        },
      ]
    })
  return {
    serverTime: at.toISOString(),
    coins: Number(wallet.coins),
    crystals: Number(wallet.crystals),
    collections,
    items,
    products: productRegistry
      .filter((p) => !p.retired)
      .map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        description: p.description,
        checkout: 'unavailable' as const,
      })),
    developmentPurchases,
  }
}

/**
 * Caller holds the profile lock. Owning the design already is a no-op, so a repeated or
 * concurrent purchase charges once. `expected` rejects a purchase made against a stale price.
 */
export async function buyCosmetic(
  tx: TransactionSql,
  account: string,
  id: string,
  at: Date,
  balances: { coins: number; crystals: number },
  expected?: { price: number; currency: string },
) {
  const [item] = await tx`select price,currency from cosmetic_catalog where id=${id}`
  if (!item || item.currency === 'pass') throw new AccountError(409, 'Item unavailable.')
  if ((await tx`select 1 from inventory where account=${account} and item=${id}`).length)
    return false
  const listing = (await activeCollections(tx, at)).find((c) => c.items.includes(id))
  if (!listing) throw new AccountError(409, 'This cosmetic is outside the current catalog.')
  const currency = item.currency as 'coins' | 'crystals',
    price = Number(item.price)
  if (expected && (expected.price !== price || expected.currency !== currency))
    throw new AccountError(409, 'The price changed. Review it before buying.')
  if (balances[currency] < price) throw new AccountError(409, 'Insufficient ' + currency + '.')
  const purchase = randomUUID()
  await tx`insert into cosmetic_purchases(id,account,item,currency,price,collection,ledger_source,purchased_at)
    values(${purchase},${account},${id},${currency},${price},${listing.id},${purchase},${at})`
  await changeBalance(tx, account, currency, -price, 'cosmetic-purchase', purchase)
  await tx`insert into inventory(account,item) values(${account},${id})`
  return true
}

/** Support refund: credits the price, removes the design and records why. Applies once. */
export async function refundPurchase(sql: Sql, r: { purchase: string; reason: string; at: Date }) {
  if (!r.reason.trim() || r.reason.length > 100) throw new AccountError(400, 'Invalid refund.')
  return sql.begin(async (tx) => {
    const [p] = await tx`select * from cosmetic_purchases where id=${r.purchase}`
    if (!p) throw new AccountError(404, 'Unknown purchase.')
    await tx`select 1 from profiles where id=${p.account} for update`
    const saved =
      await tx`insert into purchase_refunds(purchase,refunded_at,reason) values(${r.purchase},${r.at},${r.reason}) on conflict do nothing returning purchase`
    if (!saved.length) return false
    await changeBalance(tx, p.account, p.currency, Number(p.price), 'purchase-refund', r.purchase)
    await tx`delete from equipment where account=${p.account} and item=${p.item}`
    await tx`delete from inventory where account=${p.account} and item=${p.item}`
    return true
  })
}

/** Support adjustment with its own ticket UUID. A debit cannot take a balance below zero. */
export async function adjustBalance(
  sql: Sql,
  a: {
    source: string
    account: string
    currency: 'coins' | 'crystals'
    amount: number
    reason: string
    at: Date
  },
) {
  if (
    !Number.isSafeInteger(a.amount) ||
    a.amount === 0 ||
    Math.abs(a.amount) > 100_000 ||
    !a.reason.trim() ||
    a.reason.length > 100
  )
    throw new AccountError(400, 'Invalid adjustment.')
  return sql.begin(async (tx) => {
    const [owner] = await tx`select coins,crystals from profiles where id=${a.account} for update`
    if (!owner) throw new AccountError(404, 'Account unavailable.')
    const saved =
      await tx`insert into balance_adjustments(source,account,currency,amount,reason,recorded_at) values
      (${a.source},${a.account},${a.currency},${a.amount},${a.reason},${a.at}) on conflict do nothing returning source`
    if (!saved.length) return false
    if (Number(owner[a.currency]) + a.amount < 0)
      throw new AccountError(409, 'The adjustment would make the balance negative.')
    await changeBalance(tx, a.account, a.currency, a.amount, 'support-adjustment', a.source)
    return true
  })
}

/**
 * Stage 11 fulfillment boundary. `source` is the payment provider's event UUID. The entitlement
 * grant is recorded first, so a redelivered event changes nothing. A bundle design the account
 * already owns is credited at its listed price in its own currency.
 */
export interface ProductFulfillment {
  source: string
  account: string
  product: string
  at: Date
  reason: string
  /** End of a time-bound grant, such as a paid subscription period. Overrides `grant.days`. */
  endsAt?: Date
}
export async function fulfillProduct(sql: Sql, f: ProductFulfillment) {
  return sql.begin((tx) => fulfillProductIn(tx, f))
}
/**
 * As `fulfillProduct`, inside the caller's transaction, so a payment order can record its own
 * fulfillment in the same commit. Locks the profile row.
 */
async function scoutStart(tx: TransactionSql, account: string, at: Date, source: string) {
  const [row] = await tx`select max(g.ends_at) as until from entitlement_grants g
    where g.account=${account} and g.product like 'scout.%' and g.source<>${source}
      and not exists(select 1 from entitlement_revocations r where r.source=g.source)`
  const until = row?.until ? new Date(row.until as Date) : null
  return until && until > at ? until : at
}
export async function fulfillProductIn(tx: TransactionSql, f: ProductFulfillment) {
  if (f.product.startsWith('battle-pass.'))
    return grantPremiumPassIn(tx, {
      source: f.source,
      account: f.account,
      season: f.product.slice('battle-pass.'.length),
      at: f.at,
      reason: f.reason,
    })
  const product = productsById.get(f.product)
  if (!product) throw new AccountError(404, 'Unknown product.')
  // The grant and its effects commit together. A redelivered event finds the grant and stops.
  const [owner] =
    await tx`select 1 from profiles where id=${f.account} and closed_at is null for update`
  if (!owner) throw new AccountError(404, 'Account unavailable.')
  // Scout passes stack: a new pass starts when the latest unrevoked one ends.
  const startsAt =
    product.type === 'scout-pass' ? await scoutStart(tx, f.account, f.at, f.source) : f.at
  const endsAt =
    f.endsAt ??
    (product.grant.days ? new Date(startsAt.getTime() + product.grant.days * dayMs) : null)
  if (endsAt && endsAt <= f.at) throw new AccountError(400, 'Invalid entitlement period.')
  // Checked under the profile lock, so two different events cannot both pass.
  if (product.oncePerAccount) {
    const [seen] =
      await tx`select 1 from entitlement_grants where account=${f.account} and product=${product.id} and source<>${f.source}`
    if (seen) throw new AccountError(409, 'This product can be fulfilled once per account.')
  }
  const saved =
    await tx`insert into entitlement_grants(source,account,product,starts_at,ends_at,reason)
    values(${f.source},${f.account},${product.id},${startsAt},${endsAt},${f.reason}) on conflict(source) do nothing returning source`
  if (!saved.length) {
    const [same] =
      await tx`select 1 from entitlement_grants where source=${f.source} and account=${f.account} and product=${product.id}`
    if (!same) throw new AccountError(409, 'Fulfillment event conflicts with a recorded grant.')
    return false
  }
  const key = product.id + '/' + f.source
  if (product.grant.crystals)
    await changeBalance(
      tx,
      f.account,
      'crystals',
      product.grant.crystals,
      'product-fulfillment',
      key,
    )
  if (product.grant.coins)
    await changeBalance(tx, f.account, 'coins', product.grant.coins, 'product-fulfillment', key)
  for (const id of product.grant.items ?? []) {
    const added =
      await tx`insert into inventory(account,item) values(${f.account},${id}) on conflict do nothing returning item`
    const design = cosmeticsById.get(id)
    if (!added.length && design)
      await changeBalance(
        tx,
        f.account,
        currencyOf(design),
        design.price,
        'product-duplicate',
        key + '/' + id,
      )
  }
  return true
}
/** Premium Battle Pass product ID for a season, re-exported for the fulfillment caller. */
export const passProduct = premiumPassProduct

/** Every purchase has its debit, and every refund its credit. */
export async function reconcilePurchases(sql: Sql) {
  return sql`select * from (select p.id,p.account,p.item,p.price,
    (select coalesce(-sum(amount),0)::int from currency_ledger l where l.account=p.account and l.reason='cosmetic-purchase' and l.source_event=p.ledger_source) debited,
    exists(select 1 from purchase_refunds r where r.purchase=p.id) refunded,
    (select coalesce(sum(amount),0)::int from currency_ledger l where l.account=p.account and l.reason='purchase-refund' and l.source_event=p.id::text) credited
    from cosmetic_purchases p) x where debited<>price or credited<>(case when refunded then price else 0 end)`
}
