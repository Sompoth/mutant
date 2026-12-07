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
import {
  buyCosmetic,
  equipCosmetic,
  readShop,
  simulateDevelopmentPurchase,
} from '../network/account'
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

export function Shop({ refresh }: { refresh?: () => void }) {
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
  // Try-on: equipped designs, with the selected design replacing its slot.
  const wearing = useMemo(() => {
    if (!view) return []
    const worn = view.items
      .filter((i) => i.equipped)
      .map((i) => cosmeticsById.get(i.id)!)
      .filter((d) => !design || d.slot !== design.slot)
    return design ? [...worn, design] : worn
  }, [view, design])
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
        </span>
        <span className="currency-crystals">
          <Icon name="crystal" size={18} />
          <b>{view ? view.crystals.toLocaleString('en-US') : '—'}</b> crystals
        </span>
        <small>
          Coins come from public arenas, missions and login rewards. Crystals come from premium
          Battle Pass rewards. Every design is cosmetic only.
        </small>
      </div>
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
      {view && selected && design && (
        <div className="shop-hero">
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
                        : 'Crystals come from premium Battle Pass rewards. Crystal purchases open in a later update.'}
                    </p>
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      )}
      {view && featured.length > 0 && (
        <section className="shop-featured" aria-label="Featured">
          <h3>Featured</h3>
          <ul className="shop-grid">
            {featured.map((id) => (
              <ProductCard
                key={id}
                design={cosmeticsById.get(id)!}
                item={view.items.find((i) => i.id === id)!}
                selected={selected?.id === id}
                onSelect={() => {
                  setSelectedId(id)
                  trackView('cosmetic_previewed', id)
                  setConfirming(false)
                }}
              />
            ))}
          </ul>
        </section>
      )}
      {view && (
        <section className="shop-catalog" aria-label="Catalog">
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
                  onSelect={() => {
                    setSelectedId(i.id)
                    trackView('cosmetic_previewed', i.id)
                    setConfirming(false)
                  }}
                />
              ))}
            </ul>
          ) : (
            <p className="shop-empty">No designs match these filters.</p>
          )}
        </section>
      )}
      {view && (
        <section className="shop-products" aria-label="Premium offers">
          <h3>Premium offers</h3>
          <p>
            Crystal packs, bundles and memberships will open with payment processing in a later
            update. No real-money purchase is available yet.
          </p>
          <ul>
            {view.products.map((p) => (
              <li key={p.id}>
                <strong>{p.name}</strong>
                <small>{p.description}</small>
                {view.developmentPurchases ? (
                  <button
                    className="shop-action"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await simulateDevelopmentPurchase(p.id)
                        setStatus('Development simulation fulfilled ' + p.name + '.')
                        return readShop()
                      }, true)
                    }
                  >
                    Simulate purchase (development)
                  </button>
                ) : (
                  <span className="shop-unavailable">Not yet available</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  )
}
