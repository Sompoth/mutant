import { randomUUID } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { it, expect } from 'vitest'
import { clanLogosById, clanRules } from '@mutant-io/game-config'
import { testDatabase } from './database.js'
import { Profiles } from '../src/social/profiles.js'
import { PresenceBook } from '../src/social/friends.js'
import { Groups } from '../src/social/groups.js'
import {
  banClanLogo,
  clanMark,
  logoImage,
  reconcileClanLogos,
  validLogoPng,
} from '../src/social/clan-identity.js'
import { adjustBalance, fulfillProduct } from '../src/progression/shop.js'
import { migrate, reconcile } from '../src/progression/schema.js'

function crc32(bytes: Buffer) {
  let c = 0xffffffff
  for (const b of bytes) {
    c ^= b
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])))
  return Buffer.concat([head, data, crc])
}
/** An RGBA PNG of one colour, with optional extra chunks before IEND. */
function png(size: number = clanRules.customLogoSize, extra: Buffer[] = []) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 4, 0x7f)])
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array(size).fill(row)))),
    ...extra,
    chunk('IEND', Buffer.alloc(0)),
  ])
}

it('numbers clans, names them after the number, sells logos and spends logo credits once', async () => {
  const db = await testDatabase()
  try {
    const presence = new PresenceBook({ where: () => undefined }),
      p = new Profiles(db.repo, { origin: 'http://localhost', clans: true }),
      g = new Groups(db.sql, presence, true)
    const players: string[] = []
    for (const name of ['lead', 'member', 'other']) {
      const id = await db.repo.authenticate(await db.repo.session())
      await p.me(id)
      await p.edit(id, {
        username: name,
        label: name,
        avatar: 'phage',
        visibility: 'public',
        show_presence: true,
        accept_requests: true,
      })
      players.push(id)
    }
    const [lead, member, other] = players as [string, string, string]
    const first = await g.mutate(lead, 'clan', 'create', {})
    const second = await g.mutate(other, 'clan', 'create', {})
    const a = (await g.list(lead, 'clan'))!,
      b = (await g.list(other, 'clan'))!
    expect(b.number).toBe(a.number! + 1)
    expect(a.name).toBe('Team ' + a.number)
    expect(await clanMark(db.sql, lead)).toEqual({ number: a.number, name: a.name })
    // “Team <number>” names stay reserved, and names stay unique.
    await expect(g.mutate(lead, 'clan', 'rename', { name: 'Team ' + b.number })).rejects.toThrow(
      'reserved',
    )
    await g.mutate(lead, 'clan', 'rename', { name: 'Deep Reef' })
    await expect(g.mutate(other, 'clan', 'rename', { name: 'deep reef' })).rejects.toThrow(
      'already in use',
    )
    await g.mutate(member, 'clan', 'apply', { group: first })
    await g.mutate(lead, 'clan', 'approve', { username: 'member' })
    await expect(g.mutate(member, 'clan', 'rename', { name: 'Mutiny' })).rejects.toThrow()
    await expect(g.mutate(member, 'clan', 'buy-logo', { logo: 'wolf' })).rejects.toThrow()

    // Two logos, crystals for one: concurrent purchases spend the balance once.
    const wolf = clanLogosById.get('wolf')!,
      lion = clanLogosById.get('lion')!
    await expect(g.mutate(lead, 'clan', 'buy-logo', { logo: 'wolf' })).rejects.toThrow(
      'Insufficient',
    )
    await adjustBalance(db.sql, {
      source: randomUUID(),
      account: lead,
      currency: 'crystals',
      amount: wolf.price + lion.price - 1,
      reason: 'test',
      at: new Date(),
    })
    const bought = await Promise.allSettled([
      g.mutate(lead, 'clan', 'buy-logo', { logo: 'wolf' }),
      g.mutate(lead, 'clan', 'buy-logo', { logo: 'lion' }),
    ])
    expect(bought.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const [{ crystals }] = (await db.sql`select crystals from profiles where id=${lead}`) as [
      { crystals: number },
    ]
    expect(crystals).toBeLessThan(lion.price)
    const owned = (await g.list(member, 'clan'))!.ownedLogos!
    expect(owned).toHaveLength(1)
    expect(await clanMark(db.sql, member)).toEqual({
      number: a.number,
      name: 'Deep Reef',
      logo: owned[0],
    })
    await expect(g.mutate(lead, 'clan', 'set-logo', { logo: 'gem' })).rejects.toThrow()
    await g.mutate(lead, 'clan', 'set-logo', { logo: null })
    expect((await clanMark(db.sql, member))?.logo).toBeUndefined()
    expect(await reconcile(db.sql)).toHaveLength(0)
    expect(await reconcileClanLogos(db.sql)).toHaveLength(0)

    // Custom logos: validated PNG, one credit per purchase, concurrent uploads spend it once.
    expect(() => validLogoPng(png(64).toString('base64'))).toThrow()
    expect(() =>
      validLogoPng(png(128, [chunk('tEXt', Buffer.from('Comment\0x'))]).toString('base64')),
    ).toThrow()
    const corrupt = png()
    corrupt[corrupt.length - 20]! ^= 1
    expect(() => validLogoPng(corrupt.toString('base64'))).toThrow()
    expect(() =>
      validLogoPng(Buffer.concat([png(), Buffer.from('x')]).toString('base64')),
    ).toThrow()
    const image = png().toString('base64')
    expect(validLogoPng(image).length).toBeGreaterThan(0)
    await expect(g.mutate(lead, 'clan', 'upload-logo', { image })).rejects.toThrow('Buy')
    await fulfillProduct(db.sql, {
      source: randomUUID(),
      account: lead,
      product: clanRules.customLogoProduct,
      at: new Date(),
      reason: 'test',
    })
    expect((await g.list(lead, 'clan'))!.logoCredits).toBe(1)
    const uploads = await Promise.allSettled([
      g.mutate(lead, 'clan', 'upload-logo', { image }),
      g.mutate(lead, 'clan', 'upload-logo', { image }),
    ])
    expect(uploads.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const view = (await g.list(member, 'clan'))!
    expect(view.customLogo).toBeTruthy()
    expect((await g.list(lead, 'clan'))!.logoCredits).toBe(0)
    expect(await clanMark(db.sql, member)).toEqual({
      number: a.number,
      name: 'Deep Reef',
      image: view.customLogo,
    })
    expect((await logoImage(db.sql, view.customLogo!))?.toString('base64')).toBe(image)

    // A ban hides the image everywhere and tells the leader. The credit stays spent.
    const clan = await db.sql.begin((tx) => banClanLogo(tx, view.customLogo!, 'offensive'))
    expect(clan).toBe(first)
    expect(await logoImage(db.sql, view.customLogo!)).toBeUndefined()
    expect(await clanMark(db.sql, member)).toEqual({ number: a.number, name: 'Deep Reef' })
    expect(
      await db.sql`select 1 from social_notices where recipient=${lead} and kind='clan-logo-banned'`,
    ).toHaveLength(1)
    expect((await g.list(lead, 'clan'))!.logoCredits).toBe(0)
    // Disbanding keeps the purchase records that the ledger debits refer to.
    await g.mutate(lead, 'clan', 'disband', {})
    expect(await db.sql`select 1 from clan_logos where clan is null`).toHaveLength(1)
    expect(await reconcileClanLogos(db.sql)).toHaveLength(0)
    expect(second).not.toBe(first)
  } finally {
    await db.close()
  }
})

it('numbers clans that existed before numbering, in name order', async () => {
  const db = await testDatabase()
  try {
    // Back to version 25: clans with required tags and no numbers.
    await db.sql.unsafe(`alter table social_groups drop constraint group_identity;
      alter table social_groups add check((kind='party' and name is null and tag is null) or (kind='clan' and name is not null and tag is not null));
      create unique index clan_tag on social_groups(tag);
      alter table social_groups drop constraint custom_logo_upload;
      drop table clan_logos; drop table clan_custom_logos;
      alter table social_groups drop constraint clan_number, drop column number, drop column logo, drop column custom_logo;
      drop sequence clan_numbers; delete from schema_versions where version in (26,27)`)
    for (const [name, tag] of [
      ['Zephyr', 'ZEP'],
      ['Abyss', 'ABY'],
    ] as const)
      await db.sql`insert into social_groups(id,kind,name,tag) values(${randomUUID()},'clan',${name},${tag})`
    await db.sql`insert into social_groups(id,kind) values(${randomUUID()},'party')`
    await migrate(db.sql)
    const rows = await db.sql`select name,number from social_groups order by number nulls last`
    expect(rows.map((r) => [r.name, r.number])).toEqual([
      ['Abyss', 1],
      ['Zephyr', 2],
      [null, null],
    ])
    // Tags are gone.
    expect(await db.sql`select 1 from social_groups where tag is not null`).toHaveLength(0)
    const [next] = await db.sql`select nextval('clan_numbers')::int as n`
    expect(next!.n).toBe(3)
    expect(
      await db.sql`select 1 from commercial_product_changes where product='clan.custom-logo'`,
    ).toHaveLength(1)
  } finally {
    await db.close()
  }
})
