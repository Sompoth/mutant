import { useState } from 'react'
import { cosmeticsById } from '@mutant-io/game-config'
import { CosmeticPreview } from './CosmeticPreview'

const offers = [
  {
    name: 'Starter bundle',
    copy: 'Tidal Ink, Spore Drift and the Field Scout badge.',
    items: ['tidal-ink', 'spore-drift', 'field-scout'],
  },
  {
    name: 'Legendary animated skin',
    copy: 'An orchid-veined specimen with a rotating solar membrane.',
    items: ['orchid-vein', 'solar-suture'],
  },
  {
    name: 'Seasonal pass',
    copy: 'Preview cosmetic milestones along a season track.',
    items: ['hello-spore', 'ion-lace', 'deep-orbit'],
  },
  {
    name: 'Private-room customization',
    copy: 'Aurora lighting for a private observation field.',
    items: [],
  },
  { name: 'Crystal packs', copy: 'Reserved premium currency for cosmetic offers.', items: [] },
]
export function OfferPreviews() {
  const [index, setIndex] = useState(0),
    offer = offers[index]!
  return (
    <details className="commercial-preview">
      <summary>Development-only offer previews</summary>
      <label>
        Offer concept{' '}
        <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
          {offers.map((o, i) => (
            <option key={o.name} value={i}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
      <div className={'offer-art concept-' + index} aria-hidden="true">
        {offer.items.length ? (
          offer.items.map((id) => <CosmeticPreview key={id} item={cosmeticsById.get(id)!} />)
        ) : (
          <span>{index === 4 ? '◈ ◈ ◈' : '✧　·　✦　·　✧'}</span>
        )}
      </div>
      <p>{offer.copy} Preview only. Payments are disabled.</p>
    </details>
  )
}
