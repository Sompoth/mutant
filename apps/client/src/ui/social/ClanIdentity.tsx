import { clanLogos, clanLogosById, clanRules } from '@mutant-io/game-config'
import type { GroupView } from '@mutant-io/shared'
import { useEffect, useState } from 'react'
import { field } from '../../network/social'
import { logoPng } from './logo-png'
import {
  formatMoney,
  readPaymentCatalog,
  startCheckout,
  type CommercialOfferView,
} from '../../network/payments'

/** What the arena shows above members' cells: the logo when there is one, else the name. */
export function ClanMarkPreview({ clan }: { clan: GroupView }) {
  const glyph = clan.logo ? clanLogosById.get(clan.logo)?.glyph : undefined
  // A selected logo that is not built in is admin art, served like an upload.
  const image = glyph ? undefined : (clan.logo ?? clan.customLogo)
  return (
    <span className="clan-mark" aria-label="Arena mark">
      {glyph ? (
        <span aria-hidden="true">{glyph}</span>
      ) : image ? (
        <img src={'/arena-net/social/clan-logo/' + image} alt="" width={24} height={24} />
      ) : (
        <span>[{clan.name}]</span>
      )}
    </span>
  )
}

/** Leader tools: rename, buy and choose catalog logos, upload a custom logo. */
export function ClanIdentity({
  clan,
  cmd,
  run,
}: {
  clan: GroupView
  cmd: (action: string, data?: Record<string, unknown>, message?: string) => void
  run: (work: () => Promise<void>, message: string) => void
}) {
  const owned = new Set(clan.ownedLogos ?? [])
  const credits = clan.logoCredits ?? 0
  // The custom-logo offer, when this server sells it to this account.
  const [offer, setOffer] = useState<CommercialOfferView | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    readPaymentCatalog().then(
      (c) => {
        const o = c.enabled
          ? c.offers.find((x) => x.id === clanRules.customLogoProduct && x.purchasable)
          : undefined
        if (live) setOffer(o ?? null)
      },
      () => live && setOffer(null),
    )
    return () => {
      live = false
    }
  }, [])
  const buy = (o: CommercialOfferView) => {
    const price = formatMoney(o.amountMinor, o.currency)
    if (!window.confirm(`Buy one custom clan logo upload for ${price}? You will go to checkout.`))
      return
    run(async () => {
      const { url } = await startCheckout(o.id, crypto.randomUUID())
      location.assign(url)
    }, 'Opening checkout…')
  }
  return (
    <div className="clan-identity">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          cmd('rename', { name: new FormData(e.currentTarget).get('name') }, 'Clan renamed.')
        }}
      >
        <label>
          Clan name
          <input name="name" minLength={3} maxLength={24} required defaultValue={clan.name ?? ''} />
        </label>
        <button>Rename clan</button>
      </form>
      <h4>Clan logo</h4>
      <p>
        The arena shows your clan&apos;s logo above every member&apos;s cells, or its name when no
        logo is selected. Catalog logos are bought with your crystals.
      </p>
      <ul className="clan-logos">
        {clanLogos.map((logo) => {
          const shown = clan.logo === logo.id
          return (
            <li key={logo.id}>
              <button
                aria-pressed={shown}
                aria-label={
                  owned.has(logo.id)
                    ? (shown ? 'Showing ' : 'Show ') + logo.label
                    : `Buy ${logo.label} for ${logo.price} crystals`
                }
                onClick={() =>
                  owned.has(logo.id)
                    ? cmd('set-logo', { logo: logo.id }, 'Clan logo shown.')
                    : cmd('buy-logo', { logo: logo.id }, 'Clan logo bought.')
                }
              >
                <span aria-hidden="true">{logo.glyph}</span>
                <small>
                  {owned.has(logo.id) ? (shown ? 'Shown' : 'Owned') : `${logo.price} 💎`}
                </small>
              </button>
            </li>
          )
        })}
        {(clan.logoArt ?? []).map((art) => {
          const shown = clan.logo === art.id
          return (
            <li key={art.id}>
              <button
                aria-pressed={shown}
                aria-label={
                  owned.has(art.id)
                    ? (shown ? 'Showing ' : 'Show ') + art.label
                    : `Buy ${art.label} for ${art.price} crystals`
                }
                onClick={() =>
                  owned.has(art.id)
                    ? cmd('set-logo', { logo: art.id }, 'Clan logo shown.')
                    : cmd('buy-logo', { logo: art.id }, 'Clan logo bought.')
                }
              >
                <img src={'/arena-net/social/clan-logo/' + art.id} alt="" width={28} height={28} />
                <small>{owned.has(art.id) ? (shown ? 'Shown' : 'Owned') : `${art.price} 💎`}</small>
              </button>
            </li>
          )
        })}
      </ul>
      {clan.logo && (
        <button onClick={() => cmd('set-logo', { logo: null }, 'Clan logo hidden.')}>
          {clan.customLogo ? 'Show custom logo' : 'Show clan name instead'}
        </button>
      )}
      <h4>Custom logo</h4>
      <p>
        Each upload needs one Custom Clan Logo purchase. Logos appear at once; moderators remove
        offensive ones. You have {credits} upload{credits === 1 ? '' : 's'} available.
      </p>
      <div className="field-switch">
        {offer ? (
          <button onClick={() => buy(offer)}>
            Buy upload · {formatMoney(offer.amountMinor, offer.currency)}
          </button>
        ) : (
          offer === null && <small>Custom logo uploads are not on sale right now.</small>
        )}
        <label className="clan-upload" aria-disabled={credits < 1}>
          {credits < 1 ? 'Upload logo (buy an upload first)' : 'Upload logo (PNG, JPEG or WebP)'}
          <input
            type="file"
            disabled={credits < 1}
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file)
                run(async () => {
                  const image = await logoPng(file)
                  await field('group/upload-logo', { kind: 'clan', image })
                }, 'Custom logo uploaded.')
            }}
          />
        </label>
      </div>
      {clan.customLogo && !clan.logo && (
        <button onClick={() => cmd('clear-custom-logo', {}, 'Custom logo removed.')}>
          Remove custom logo
        </button>
      )}
    </div>
  )
}
