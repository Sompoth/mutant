import { createHash, randomUUID } from 'node:crypto'
import type { Sql, TransactionSql } from 'postgres'
import {
  clanLogosById,
  clanRules,
  commercialOffersById,
  defaultClanName,
} from '@mutant-io/game-config'
import type { ClanMark } from '@mutant-io/shared'
import { AccountError } from '../progression/contracts.js'
import { changeBalance } from '../progression/ledger.js'

/**
 * Schema version 26. Every clan gets a permanent number from `clan_numbers`; existing clans are
 * numbered in name order. A clan shows its catalog `logo`, else its `custom_logo`, else its name.
 * Catalog logos belong to the clan and are paid for from the buyer's crystals through the ledger.
 * A purchase record outlives a disbanded clan, so every `clan-logo` debit keeps its purchase.
 * A custom logo upload spends one `clan.custom-logo` grant. A banned upload is never served again.
 */
export const clanIdentitySchema = `
create sequence clan_numbers;
alter table social_groups add column number integer unique, add column logo text, add column custom_logo uuid;
update social_groups g set number=n.k from (select id,row_number() over(order by lower(name),id) k from social_groups where kind='clan') n where g.id=n.id;
select setval('clan_numbers',coalesce((select max(number) from social_groups),0)+1,false);
alter table social_groups add constraint clan_number check((kind='clan')=(number is not null));
create table clan_logos (
 id uuid primary key, clan uuid references social_groups on delete set null, logo text not null,
 buyer uuid not null references profiles, price integer not null check(price>0),
 purchased_at timestamptz not null default now(), unique(clan,logo)
);
create table clan_custom_logos (
 id uuid primary key, clan uuid references social_groups on delete set null, uploader uuid not null references profiles,
 image bytea not null, digest text not null, uploaded_at timestamptz not null default now(),
 banned_at timestamptz, ban_reason text
);
create index custom_logo_review on clan_custom_logos(uploaded_at desc);
create index custom_logo_uploader on clan_custom_logos(uploader);
alter table social_groups add constraint custom_logo_upload foreign key(custom_logo) references clan_custom_logos on delete set null;
`
/**
 * Schema version 27. Clans no longer have tags: the number identifies a clan and the name or logo
 * represents it. Existing tags are cleared and the tag index dropped. Parties still have neither.
 */
export const clanTaglessSchema = `
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid='social_groups'::regclass and contype='c'
    and pg_get_constraintdef(oid) like '%tag IS NOT NULL%' loop
    execute format('alter table social_groups drop constraint %I', c);
  end loop;
end $$;
update social_groups set tag=null where tag is not null;
drop index if exists clan_tag;
alter table social_groups add constraint group_identity check((kind='party' and name is null and tag is null) or (kind='clan' and name is not null and tag is null));
`
/** Adds the custom-logo offer to a catalog seeded before it existed. */
export async function seedClanLogoOffer(tx: TransactionSql, at: Date) {
  const o = commercialOffersById.get(clanRules.customLogoProduct)!
  const added =
    await tx`insert into commercial_products(id,name,billing,purchase_limit,amount_minor,currency,enabled,updated_at)
    values(${o.id},${o.name},${o.billing},${o.limit},${o.amountMinor},${o.currency},${o.enabledByDefault},${at})
    on conflict(id) do nothing returning id`
  if (added.length)
    await tx`insert into commercial_product_changes(product,amount_minor,currency,enabled,reason,changed_at)
      values(${o.id},${o.amountMinor},${o.currency},${o.enabledByDefault},'clan identity',${at})`
}

type Db = Sql | TransactionSql
/** The mark of the account's clan, or undefined outside a clan. */
export async function clanMark(db: Db, account: string): Promise<ClanMark | undefined> {
  const [row] = await db`select g.number,g.name,g.logo,c.id as image from group_members m
    join social_groups g on g.id=m.group_id
    left join clan_custom_logos c on c.id=g.custom_logo and c.banned_at is null
    where m.account=${account} and m.kind='clan'`
  return row ? markOf(row) : undefined
}
/** Marks for every member of one clan, for a live arena update. */
export async function clanMembers(db: Db, clan: string) {
  const rows = await db`select m.account,g.number,g.name,g.logo,c.id as image from group_members m
    join social_groups g on g.id=m.group_id
    left join clan_custom_logos c on c.id=g.custom_logo and c.banned_at is null
    where g.id=${clan}`
  return rows.map((r) => ({ account: String(r.account), mark: markOf(r) }))
}
function markOf(row: Record<string, unknown>): ClanMark {
  const logo = typeof row.logo === 'string' && clanLogosById.has(row.logo) ? row.logo : undefined
  return {
    number: Number(row.number),
    name: String(row.name),
    ...(logo ? { logo } : row.image ? { image: String(row.image) } : {}),
  }
}
/** Unused custom-logo uploads paid for by the account. A revoked grant no longer counts. */
export async function logoCredits(db: Db, account: string) {
  const [row] = await db`select greatest(0,
    (select count(*) from entitlement_grants g where g.account=${account} and g.product=${clanRules.customLogoProduct}
      and not exists(select 1 from entitlement_revocations r where r.source=g.source))
    - (select count(*) from clan_custom_logos where uploader=${account}))::int as credits`
  return Number(row?.credits ?? 0)
}
/** A user-chosen clan name may not look like another clan's number. */
export function chosenClanName(name: string, number: number | null) {
  if (/^team\s*\d+$/i.test(name) && (number === null || name !== defaultClanName(number)))
    throw new AccountError(400, 'Names of the form “Team <number>” are reserved.')
  return name
}
/** Buys a catalog logo for the clan from the buyer's crystals and shows it. Locks the profile. */
export async function buyClanLogo(tx: TransactionSql, clan: string, buyer: string, id: unknown) {
  const logo = typeof id === 'string' ? clanLogosById.get(id) : undefined
  if (!logo) throw new AccountError(400, 'Unknown clan logo.')
  const [owner] = await tx`select crystals from profiles where id=${buyer} for update`
  if (!owner) throw new AccountError(404, 'Account unavailable.')
  if ((await tx`select 1 from clan_logos where clan=${clan} and logo=${logo.id}`).length)
    throw new AccountError(409, 'Your clan already owns this logo.')
  if (Number(owner.crystals) < logo.price) throw new AccountError(409, 'Insufficient crystals.')
  const purchase = randomUUID()
  await tx`insert into clan_logos(id,clan,logo,buyer,price) values(${purchase},${clan},${logo.id},${buyer},${logo.price})`
  await changeBalance(tx, buyer, 'crystals', -logo.price, 'clan-logo', purchase)
  await tx`update social_groups set logo=${logo.id} where id=${clan}`
}
/** Selects an owned catalog logo, or with null falls back to the custom logo, then the name. */
export async function selectClanLogo(tx: TransactionSql, clan: string, id: unknown) {
  if (id !== null) {
    if (
      typeof id !== 'string' ||
      !(await tx`select 1 from clan_logos where clan=${clan} and logo=${id}`).length
    )
      throw new AccountError(403, 'Buy this logo for your clan first.')
  }
  await tx`update social_groups set logo=${id} where id=${clan}`
}
/** Every catalog logo purchase has its crystal debit. */
export async function reconcileClanLogos(sql: Sql) {
  return sql`select * from (select l.id,l.logo,l.price,
    (select coalesce(-sum(amount),0)::int from currency_ledger c where c.account=l.buyer and c.reason='clan-logo' and c.source_event=l.id::text) debited
    from clan_logos l) x where debited<>price`
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
/** Ancillary chunks a browser canvas may write. Anything else, including text, is refused. */
const allowedChunks = new Set([
  'IHDR',
  'PLTE',
  'tRNS',
  'IDAT',
  'IEND',
  'sRGB',
  'gAMA',
  'cHRM',
  'pHYs',
])
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(bytes: Buffer) {
  let c = 0xffffffff
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
/**
 * Decodes and checks an uploaded logo: a square PNG of `customLogoSize` pixels, 8-bit RGB(A) or
 * palette, with intact chunks, only the allowed chunk types, and nothing after IEND.
 */
export function validLogoPng(encoded: unknown) {
  const invalid = () => new AccountError(400, 'Upload a square PNG logo.')
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw invalid()
  const png = Buffer.from(encoded, 'base64')
  if (png.length > clanRules.customLogoMaxBytes)
    throw new AccountError(413, 'The logo is too large.')
  if (png.length < 57 || !png.subarray(0, 8).equals(pngSignature)) throw invalid()
  let at = 8,
    first = true,
    data = false
  while (at + 12 <= png.length) {
    const length = png.readUInt32BE(at),
      type = png.toString('latin1', at + 4, at + 8),
      end = at + 12 + length
    if (end > png.length || !allowedChunks.has(type) || (first && type !== 'IHDR')) throw invalid()
    if (png.readUInt32BE(end - 4) !== crc32(png.subarray(at + 4, end - 4))) throw invalid()
    if (type === 'IHDR') {
      if (!first || length !== 13) throw invalid()
      const width = png.readUInt32BE(at + 8),
        height = png.readUInt32BE(at + 12),
        depth = png[at + 16],
        color = png[at + 17]
      if (
        width !== clanRules.customLogoSize ||
        height !== clanRules.customLogoSize ||
        depth !== 8 ||
        ![2, 3, 6].includes(color!) ||
        png[at + 20] !== 0
      )
        throw invalid()
    }
    if (type === 'IDAT') data = true
    first = false
    at = end
    if (type === 'IEND') {
      if (at !== png.length || !data) throw invalid()
      return png
    }
  }
  throw invalid()
}
/** Stores a validated upload for the leader's clan, spends a credit and shows it. */
export async function uploadClanLogo(
  tx: TransactionSql,
  clan: string,
  uploader: string,
  png: Buffer,
) {
  // The profile lock serialises credit spending, as for crystals.
  await tx`select 1 from profiles where id=${uploader} for update`
  if ((await logoCredits(tx, uploader)) < 1)
    throw new AccountError(402, 'Buy a custom logo upload first.')
  const id = randomUUID()
  await tx`insert into clan_custom_logos(id,clan,uploader,image,digest)
    values(${id},${clan},${uploader},${png},${createHash('sha256').update(png).digest('hex')})`
  await tx`update social_groups set custom_logo=${id},logo=null where id=${clan}`
  return id
}
/** The image of an unbanned upload, or undefined. */
export async function logoImage(sql: Sql, id: string) {
  const [row] = await sql`select image from clan_custom_logos where id=${id} and banned_at is null`
  return row ? Buffer.from(row.image as Uint8Array) : undefined
}
/** Uploads for moderator review, newest first. */
export async function logoReview(sql: Sql, limit = 50) {
  const rows = await sql`select c.id,c.uploaded_at,c.banned_at,c.ban_reason,g.name as clan,g.number,
    p.username as uploader from clan_custom_logos c left join social_groups g on g.id=c.clan
    left join social_players p on p.account=c.uploader order by c.uploaded_at desc limit ${limit}`
  return rows.map((r) => ({
    id: String(r.id),
    clan: r.clan === null ? null : String(r.clan),
    number: r.number === null ? null : Number(r.number),
    uploader: r.uploader === null ? null : String(r.uploader),
    uploadedAt: new Date(r.uploaded_at).toISOString(),
    bannedAt: r.banned_at ? new Date(r.banned_at).toISOString() : null,
    reason: r.ban_reason === null ? null : String(r.ban_reason),
  }))
}
/**
 * Bans an upload: it is no longer served or shown, and its clan falls back to its name. The credit
 * stays spent. Returns the clan whose members must be updated, or null.
 */
export async function banClanLogo(tx: TransactionSql, id: string, reason: string) {
  if (!reason.trim() || reason.length > 100) throw new AccountError(400, 'Give a short reason.')
  {
    const [row] =
      await tx`update clan_custom_logos set banned_at=now(),ban_reason=${reason.trim()} where id=${id} and banned_at is null returning clan`
    if (!row) throw new AccountError(404, 'Unknown or already banned logo.')
    await tx`update social_groups set custom_logo=null where custom_logo=${id}`
    // The leader learns why the logo disappeared.
    if (row.clan !== null)
      await tx`insert into social_notices(recipient,actor,kind)
        select account,null,'clan-logo-banned' from group_members where group_id=${row.clan} and role='leader'`
    return row.clan === null ? null : String(row.clan)
  }
}
