import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  cosmeticSlots,
  cosmeticsById,
  rarities,
  type Cosmetic,
  type CosmeticSlot,
  type Rarity,
} from '@mutant-io/game-config'
import type { ShopItemView, ShopView, StoreCollectionView } from '@mutant-io/shared'
import { buyCosmetic, equipCosmetic, readShop } from '../network/account'
import {
  MoneyPrice,
  OfferAction,
  OfferArt,
  OfferContentsList,
  PremiumStore,
  useCheckout,
  usePaymentCatalog,
} from './PremiumStore'
import {
  featuredOffers,
  listedOffers,
  offerContents,
  sectionOf,
  type PremiumSection,
} from '../game/premium-catalog'
import { CosmeticPreview } from './CosmeticPreview'
import { OrganismPreview, type PreviewSpecies } from './OrganismPreview'
import { Icon } from './Icons'
import { trackPlaytest } from '../network/playtest'
import { trackView } from '../network/analytics'
import './shop.css'

export const slotNames: Record<CosmeticSlot, string> = {
  skin: 'Skins',
  membrane: 'Membranes',
  nucleus: 'Nucleus effects',
  trail: 'Trails',
  spawn: 'Spawn effects',
  elimination: 'Elimination effects',
  victory: 'Victory animations',
  emote: 'Emotes',
  banner: 'Profile banners',
  badge: 'Profile badges',
}
const singular: Record<CosmeticSlot, string> = {
  skin: 'Skin',
  membrane: 'Membrane',
  nucleus: 'Nucleus effect',
  trail: 'Trail',
  spawn: 'Spawn effect',
  elimination: 'Elimination effect',
  victory: 'Victory animation',
  emote: 'Emote',
  banner: 'Profile banner',
  badge: 'Profile badge',
}
const utcDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
export function priceLabel(price: number, currency: 'coins' | 'crystals') {
  return price.toLocaleString('en-US') + ' ' + (currency === 'coins' ? 'coins' : 'crystals')
}
function availability(item: ShopItemView, collections: StoreCollectionView[]) {
  const listed = collections.filter((c) => item.listedIn.includes(c.id))
  if (!listed.length) return 'No longer listed. Owned designs stay in your inventory.'
  if (listed.some((c) => c.endsAt === null)) return 'Permanent listing'
  const last = listed.reduce((a, b) => (Date.parse(a.endsAt!) > Date.parse(b.endsAt!) ? a : b))
  return 'Listed in ' + last.name + ' until ' + utcDate(last.endsAt!) + ' UTC'
}

function Price({ item }: { item: ShopItemView }) {
  return (
    <span className={'shop-price currency-' + item.currency}>
      <Icon name={item.currency === 'coins' ? 'coin' : 'crystal'} size={15} />
      {item.price.toLocaleString('en-US')}
      <span className="visually-hidden">{item.currency}</span>
    </span>
  )
}

function ProductCard({
  design,
  item,
  selected,
  onSelect,
}: {
  design: Cosmetic
  item: ShopItemView
  selected: boolean
  onSelect: () => void
}) {
  return (
    <li>
      <button
        className={
          'shop-card rarity-' + design.rarity.toLowerCase() + (selected ? ' shop-selected' : '')
        }
        aria-pressed={selected}
        aria-label={
          design.name +
          ', ' +
          design.rarity +
          ' ' +
          singular[design.slot] +
          ', ' +
          (item.owned
            ? item.equipped
              ? 'equipped'
              : 'owned'
            : priceLabel(item.price, item.currency))
        }
        onClick={onSelect}
      >
        <CosmeticPreview item={design} />
        <strong>{design.name}</strong>
        <small>
          {design.rarity} · {singular[design.slot]}
        </small>
        {item.owned ? (
          <span className="shop-owned">{item.equipped ? 'Equipped' : 'Owned'}</span>
        ) : (
          <Price item={item} />
        )}
      </button>
    </li>
  )
}

/** In-page jump targets, in page order. */
const jumps: { id: 'featured' | 'designs' | PremiumSection; label: string }[] = [
  { id: 'featured', label: 'Featured' },
  { id: 'designs', label: 'Designs' },
  { id: 'crystals', label: 'Crystals' },
  { id: 'starter', label: 'Starter' },
  { id: 'bundles', label: 'Bundles' },
  { id: 'pass', label: 'Battle Pass' },
  { id: 'rooms', label: 'Rooms' },
  { id: 'vip', label: 'VIP' },
]

export function Shop({
  refresh,
  signIn = () => {},
  openHistory,
  openMembership,
}: {
  refresh?: () => void
  /** Opens the VIP membership page. */
  openMembership?: () => void
  /** Leaves the shop for sign-in. Purchases need a verified account. */
  signIn?: () => void
  /** Opens the account's purchase history. */
  openHistory?: () => void
}) {
  const { catalog, unreachable } = usePaymentCatalog()
  const checkout = useCheckout()
  const [previewOffer, setPreviewOffer] = useState<string | null>(null)
  const targets = useRef(new Map<string, HTMLElement>())
  const anchor = useCallback(
    (id: string) => (node: HTMLElement | null) => {
      if (node) targets.current.set(id, node)
      else targets.current.delete(id)
    },
    [],
  )
  const heroRef = useRef<HTMLDivElement>(null)
  const jump = (id: string) => {
    const node = targets.current.get(id)
    if (!node) return
    node.scrollIntoView({ block: 'start', behavior: 'smooth' })
    // Keyboard users land where they jumped.
    const focusable = node.querySelector<HTMLElement>('h3, h4')
    if (focusable) {
      focusable.tabIndex = -1
      focusable.focus({ preventScroll: true })
    }
  }
  const [view, setView] = useState<ShopView | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [slot, setSlot] = useState<CosmeticSlot | 'all'>('all')
  const [rarity, setRarity] = useState<Rarity | 'all'>('all')
  const [collection, setCollection] = useState<string>('all')
  const [species, setSpecies] = useState<PreviewSpecies>('protoform')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [status, setStatus] = useState('')
  const alive = useRef(true),
    pending = useRef(false),
    confirmButton = useRef<HTMLButtonElement>(null)
  // The lobby may pass a new callback on each render. Loading must not restart because of it.
  const changedRef = useRef(refresh)
  changedRef.current = refresh
  const run = useCallback(async (operation: () => Promise<ShopView>, changed = false) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const next = await operation()
      if (!alive.current) return
      setView(next)
      setConfirming(false)
      if (changed) changedRef.current?.()
    } catch (e) {
      if (alive.current) {
        setError(e instanceof Error ? e.message : 'The shop is unavailable.')
        setConfirming(false)
      }
    } finally {
      pending.current = false
      if (alive.current) setBusy(false)
    }
  }, [])
  useEffect(() => {
    alive.current = true
    trackPlaytest('shop_visit')
    trackView('shop_viewed')
    void run(readShop)
    return () => {
      alive.current = false
    }
  }, [run])
  useEffect(() => {
    if (confirming) confirmButton.current?.focus()
  }, [confirming])
  const featured = useMemo(() => {
    const ids = view?.collections.flatMap((c) => c.featured) ?? []
    return [...new Set(ids)].filter((id) => view?.items.some((i) => i.id === id))
  }, [view])
  const selected =
    view?.items.find((i) => i.id === selectedId) ??
    view?.items.find((i) => i.id === featured[0]) ??
    view?.items[0]
  const design = selected ? cosmeticsById.get(selected.id) : undefined
  const previewed = previewOffer
    ? (catalog?.offers.find((o) => o.id === previewOffer) ?? null)
    : null
  // Try-on: equipped designs, with the selected design (or a bundle's designs) replacing their slots.
  const wearing = useMemo(() => {
    if (!view) return []
    const trying = previewOffer ? offerContents(previewOffer).items : design ? [design] : []
    const slots = new Set(trying.map((d) => d.slot))
    const worn = view.items
      .filter((i) => i.equipped)
      .map((i) => cosmeticsById.get(i.id)!)
      .filter((d) => !slots.has(d.slot))
    return [...worn, ...trying]
  }, [view, design, previewOffer])
  const showBundle = (offer: { id: string }) => {
    setPreviewOffer(offer.id)
    setConfirming(false)
    trackView('premium_offer_previewed', offer.id)
    heroRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  const pick = (id: string) => {
    setSelectedId(id)
    setPreviewOffer(null)
    trackView('cosmetic_previewed', id)
    setConfirming(false)
  }
  const featuredPremium = catalog?.enabled ? featuredOffers(catalog.offers) : []
  const shown =
    view?.items.filter((i) => {
      const d = cosmeticsById.get(i.id)
      return (
        d &&
        (slot === 'all' || d.slot === slot) &&
        (rarity === 'all' || d.rarity === rarity) &&
        (collection === 'all' ||
          (collection === 'owned' ? i.owned : i.listedIn.includes(collection)))
      )
    }) ?? []
  const balance = selected && view ? view[selected.currency] : 0
  const short = selected && !selected.owned ? Math.max(0, selected.price - balance) : 0
  const listed = !!selected && selected.listedIn.length > 0
  return (
    <section className="shop" aria-label="Cosmetic shop">
      <div className="shop-wallet" aria-label="Currency balances">
        <span className="currency-coins">
          <Icon name="coin" size={18} />
          <b>{view ? view.coins.toLocaleString('en-US') : '—'}</b> coins
          <em className="wallet-kind">Earned</em>
        </span>
        <span className="currency-crystals">
          <Icon name="crystal" size={18} />
          <b>{view ? view.crystals.toLocaleString('en-US') : '—'}</b> crystals
          <em className="wallet-kind">Premium</em>
        </span>
        {openHistory && (
          <button className="shop-action shop-history-link" onClick={openHistory}>
            <Icon name="history" size={15} /> Purchase history
          </button>
        )}
        <small>
          Coins are earned in public arenas, missions and login rewards; they cannot be bought.
          Crystals come from crystal packs, bundles and premium Battle Pass rewards. Real-money
          prices are shown in US dollars.
        </small>
        <p className="shop-fairness">
          <Icon name="scope" size={15} /> Designs are cosmetic. Real-money purchases raise your
          priority level, which adds starting mass and a higher cell mass limit in Endless arenas
          only. Ranked and team modes stay equal for everyone.
        </p>
      </div>
      {view && (
        <nav className="shop-jumps" aria-label="Shop sections">
          {jumps
            .filter(
              (j) =>
                j.id === 'designs' ||
                (j.id === 'featured'
                  ? featured.length > 0 || featuredPremium.length > 0
                  : listedOffers(
                      catalog,
                      new Set(view.developmentPurchases ? view.products.map((p) => p.id) : []),
                    ).some((o) => sectionOf(o.id) === j.id)),
            )
            .map((j) => (
              <button key={j.id} onClick={() => jump(j.id)}>
                {j.label}
              </button>
            ))}
        </nav>
      )}
      {status && (
        <p role="status" className="shop-status">
          {status}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!view && !error && <p role="status">Loading shop…</p>}
      {!view && error && (
        <button className="shop-action" disabled={busy} onClick={() => void run(readShop)}>
          Retry shop
        </button>
      )}
      {view && previewed && catalog && (
        <div className="shop-hero" ref={heroRef}>
          <OrganismPreview items={wearing} species={species} onSpecies={setSpecies} />
          <section className="shop-detail" aria-label="Bundle preview">
            <span className="shop-rarity premium-kind">Bundle preview</span>
            <h3>{previewed.name}</h3>
            <OfferArt offer={previewed.id} large />
            <OfferContentsList offer={previewed.id} />
            <p>
              The organism wears every design in this bundle over your equipped look. Drag it or use
              the arrow keys to steer the trail; spawn and elimination effects replay on their own.
            </p>
            <div className="shop-buy">
              <MoneyPrice offer={previewed} />
              <OfferAction
                offer={previewed}
                catalog={catalog}
                checkout={checkout}
                place="hero"
                signIn={signIn}
              />
              {checkout.error && <p role="alert">{checkout.error}</p>}
              <button className="shop-action" onClick={() => setPreviewOffer(null)}>
                End preview
              </button>
            </div>
          </section>
        </div>
      )}
      {view && !previewed && selected && design && (
        <div className="shop-hero" ref={heroRef}>
          <OrganismPreview items={wearing} species={species} onSpecies={setSpecies} />
          <section className="shop-detail" aria-label="Product details">
            <span className={'shop-rarity rarity-' + design.rarity.toLowerCase()}>
              {design.rarity}
            </span>
            <h3>{design.name}</h3>
            <p className="shop-slot">{singular[design.slot]}</p>
            <p>{design.description ?? 'An original specimen design.'}</p>
            <p className="shop-availability">{availability(selected, view.collections)}</p>
            <div className="shop-buy">
              {selected.owned ? (
                <>
                  <span className="shop-owned">
                    {selected.equipped ? 'Owned · Equipped' : 'Owned'}
                  </span>
                  <button
                    className="shop-action"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await equipCosmetic(selected.id, selected.equipped)
                        setStatus(
                          (selected.equipped ? 'Removed ' : 'Equipped ') + design.name + '.',
                        )
                        return readShop()
                      }, true)
                    }
                  >
                    {selected.equipped ? 'Unequip' : 'Equip'}
                  </button>
                </>
              ) : (
                <>
                  <Price item={selected} />
                  {confirming ? (
                    <div className="shop-confirm" role="group" aria-label="Confirm purchase">
                      <p>
                        Buy {design.name} for {priceLabel(selected.price, selected.currency)}? Your
                        balance will be {priceLabel(balance - selected.price, selected.currency)}.
                      </p>
                      <button
                        ref={confirmButton}
                        className="lobby-primary"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await buyCosmetic(selected.id, selected.price, selected.currency)
                            setStatus('Purchased ' + design.name + '. It is in your inventory.')
                            return readShop()
                          }, true)
                        }
                      >
                        Confirm purchase
                      </button>
                      <button className="shop-action" onClick={() => setConfirming(false)}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      className="lobby-primary"
                      disabled={busy || short > 0 || !listed}
                      onClick={() => {
                        setStatus('')
                        setConfirming(true)
                      }}
                    >
                      Buy for {priceLabel(selected.price, selected.currency)}
                    </button>
                  )}
                  {short > 0 && (
                    <p className="shop-short">
                      You need {priceLabel(short, selected.currency)} more.{' '}
                      {selected.currency === 'coins'
                        ? 'Play public arenas, complete missions or collect login rewards to earn them.'
                        : catalog?.enabled
                          ? 'Crystal packs are in the premium offers below.'
                          : 'Crystals come from premium Battle Pass rewards. Crystal purchases open in a later update.'}
                    </p>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      )}
      {view && featuredPremium.length > 0 && catalog && (
        <section
          className="shop-featured-offers"
          aria-label="Featured offers"
          ref={featured.length ? undefined : anchor('featured')}
        >
          <h3>Featured offers</h3>
          <ul>
            {featuredPremium.map((offer) => (
              <li key={offer.id} className="premium-feature">
                <OfferArt offer={offer.id} large />
                <div>
                  <strong>{offer.name}</strong>
                  <OfferContentsList offer={offer.id} />
                  <MoneyPrice offer={offer} />
                  <div className="premium-actions">
                    <OfferAction
                      offer={offer}
                      catalog={catalog}
                      checkout={checkout}
                      place="featured"
                      signIn={signIn}
                    />
                    {offerContents(offer.id).items.length > 0 && (
                      <button className="shop-action" onClick={() => showBundle(offer)}>
                        Preview on organism
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {view && featured.length > 0 && (
        <section className="shop-featured" aria-label="Featured" ref={anchor('featured')}>
          <h3>Featured</h3>
          <ul className="shop-grid">
            {featured.map((id) => (
              <ProductCard
                key={id}
                design={cosmeticsById.get(id)!}
                item={view.items.find((i) => i.id === id)!}
                selected={selected?.id === id}
                onSelect={() => pick(id)}
              />
            ))}
          </ul>
        </section>
      )}
      {view && (
        <section className="shop-catalog" aria-label="Catalog" ref={anchor('designs')}>
          <h3>Designs</h3>
          <div className="shop-collections" role="group" aria-label="Collections">
            {[
              { id: 'all', label: 'All designs' },
              ...view.collections.map((c) => ({
                id: c.id,
                label: c.name + (c.endsAt ? ' · until ' + utcDate(c.endsAt) : ''),
              })),
              { id: 'owned', label: 'Owned' },
            ].map((c) => (
              <button
                key={c.id}
                aria-pressed={collection === c.id}
                onClick={() => setCollection(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
          <div className="shop-filters">
            <label>
              Category
              <select value={slot} onChange={(e) => setSlot(e.target.value as CosmeticSlot)}>
                <option value="all">All categories</option>
                {cosmeticSlots.map((s) => (
                  <option key={s} value={s}>
                    {slotNames[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Rarity
              <select value={rarity} onChange={(e) => setRarity(e.target.value as Rarity)}>
                <option value="all">All rarities</option>
                {rarities.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {shown.length ? (
            <ul className="shop-grid">
              {shown.map((i) => (
                <ProductCard
                  key={i.id}
                  design={cosmeticsById.get(i.id)!}
                  item={i}
                  selected={selected?.id === i.id}
                  onSelect={() => pick(i.id)}
                />
              ))}
            </ul>
          ) : (
            <p className="shop-empty">No designs match these filters.</p>
          )}
        </section>
      )}
      {view && (
        <PremiumStore
          view={view}
          catalog={catalog}
          unreachable={unreachable}
          checkout={checkout}
          signIn={signIn}
          preview={showBundle}
          previewing={previewOffer}
          anchors={anchor}
          openMembership={openMembership}
          onSimulated={(operation, name) =>
            void run(async () => {
              await operation()
              setStatus('Development simulation fulfilled ' + name + '.')
              return readShop()
            }, true)
          }
        />
      )}
    </section>
  )
}
