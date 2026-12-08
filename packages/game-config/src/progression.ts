import { shopDesigns } from './shop-catalog.js'
import { membershipDesigns } from './membership.js'
import { earnedDesigns } from './seasonal-events.js'
export type CosmeticSlot =
  | 'skin'
  | 'membrane'
  | 'nucleus'
  | 'trail'
  | 'spawn'
  | 'emote'
  | 'badge'
  | 'banner'
  | 'elimination'
  | 'victory'
export type Rarity = 'Common' | 'Rare' | 'Epic' | 'Legendary' | 'Mythic'
export const rarities: readonly Rarity[] = ['Common', 'Rare', 'Epic', 'Legendary', 'Mythic']
export interface Cosmetic {
  id: string
  name: string
  slot: CosmeticSlot
  rarity: Rarity
  price: number
  color: string
  glyph: string
  variant: 1 | 2
  /** Battle Pass designs cannot be bought. The season's reward track is their only source. */
  source?: 'battle-pass' | 'event' | 'ranked' | 'membership' | 'membership-reward'
  description?: string
  /** Stage 10.5 procedural design drawn by the client. `glyph` designs show their glyph only. */
  pattern?: string
  /** Shop currency. Coins unless stated. Battle Pass designs are never sold. */
  currency?: 'coins' | 'crystals'
}
export const cosmeticSlots: CosmeticSlot[] = [
  'skin',
  'membrane',
  'nucleus',
  'trail',
  'spawn',
  'emote',
  'badge',
  'banner',
  'elimination',
  'victory',
]
/** Every slot is presentation only. Equipping never changes collision geometry, mass or input. */
const passItem = (
  id: string,
  name: string,
  slot: CosmeticSlot,
  rarity: Rarity,
  color: string,
  glyph: string,
  variant: 1 | 2,
  description: string,
): Cosmetic => ({
  id,
  name,
  slot,
  rarity,
  price: 0,
  color,
  glyph,
  variant,
  source: 'battle-pass',
  description,
})
export const cosmeticCatalog: readonly Cosmetic[] = [
  {
    id: 'tidal-ink',
    name: 'Tidal Ink',
    slot: 'skin',
    rarity: 'Common',
    price: 8,
    color: '#78dad2',
    glyph: '≈',
    variant: 1,
  },
  {
    id: 'orchid-vein',
    name: 'Orchid Vein',
    slot: 'skin',
    rarity: 'Epic',
    price: 85,
    color: '#e3a4f0',
    glyph: '⋔',
    variant: 2,
  },
  {
    id: 'ion-lace',
    name: 'Ion Lace',
    slot: 'membrane',
    rarity: 'Rare',
    price: 36,
    color: '#99ddfa',
    glyph: '◌',
    variant: 1,
  },
  {
    id: 'solar-suture',
    name: 'Solar Suture',
    slot: 'membrane',
    rarity: 'Legendary',
    price: 160,
    color: '#ffc173',
    glyph: '☼',
    variant: 2,
  },
  {
    id: 'spore-drift',
    name: 'Spore Drift',
    slot: 'trail',
    rarity: 'Common',
    price: 12,
    color: '#a3edaf',
    glyph: '⠇',
    variant: 1,
  },
  {
    id: 'comet-stitch',
    name: 'Comet Stitch',
    slot: 'trail',
    rarity: 'Rare',
    price: 42,
    color: '#91bdff',
    glyph: '≋',
    variant: 2,
  },
  {
    id: 'tidal-echo',
    name: 'Tidal Echo',
    slot: 'spawn',
    rarity: 'Rare',
    price: 32,
    color: '#84e5dc',
    glyph: '◎',
    variant: 1,
  },
  {
    id: 'prism-bloom',
    name: 'Prism Bloom',
    slot: 'spawn',
    rarity: 'Epic',
    price: 75,
    color: '#eaa4cd',
    glyph: '✧',
    variant: 2,
  },
  {
    id: 'hello-spore',
    name: 'Hello Spore',
    slot: 'emote',
    rarity: 'Common',
    price: 10,
    color: '#a4eee0',
    glyph: '✿',
    variant: 1,
  },
  {
    id: 'star-call',
    name: 'Star Call',
    slot: 'emote',
    rarity: 'Rare',
    price: 30,
    color: '#ffda87',
    glyph: '✦',
    variant: 2,
  },
  {
    id: 'field-scout',
    name: 'Field Scout',
    slot: 'badge',
    rarity: 'Common',
    price: 0,
    color: '#9bd3c9',
    glyph: '◇',
    variant: 1,
  },
  {
    id: 'deep-orbit',
    name: 'Deep Orbit',
    slot: 'badge',
    rarity: 'Epic',
    price: 62,
    color: '#b8abff',
    glyph: '✥',
    variant: 2,
  },
  // Genesis Battle Pass. Original procedural marks drawn from these colors and glyphs.
  passItem(
    'genesis-spark',
    'Genesis Spark',
    'badge',
    'Common',
    '#9fe6c8',
    '✳',
    1,
    'A badge awarded to every Genesis field researcher.',
  ),
  passItem(
    'field-wave',
    'Field Wave',
    'emote',
    'Common',
    '#8fd8ff',
    '〰',
    1,
    'A friendly ripple sent across the basin.',
  ),
  passItem(
    'basin-banner',
    'Basin Banner',
    'banner',
    'Rare',
    '#72c8b8',
    '▤',
    1,
    'A profile banner striped with basin currents.',
  ),
  passItem(
    'drift-pollen',
    'Drift Pollen',
    'trail',
    'Rare',
    '#d7f29a',
    '⁘',
    1,
    'Pollen grains that trail behind a moving culture.',
  ),
  passItem(
    'culture-burst',
    'Culture Burst',
    'elimination',
    'Rare',
    '#ffb38a',
    '✺',
    1,
    'A ring of spores where a rival is fully absorbed.',
  ),
  passItem(
    'first-light',
    'First Light',
    'spawn',
    'Epic',
    '#fff0a8',
    '☀',
    2,
    'A star of light that greets each new life.',
  ),
  passItem(
    'genesis-laurel',
    'Genesis Laurel',
    'victory',
    'Epic',
    '#f5d37a',
    '❦',
    1,
    'A laurel of cilia raised after a victory.',
  ),
  passItem(
    'genesis-vanguard',
    'Genesis Vanguard',
    'badge',
    'Legendary',
    '#ffd27f',
    '✪',
    2,
    'The final free reward of the Genesis track.',
  ),
  passItem(
    'aurora-cilia',
    'Aurora Cilia',
    'skin',
    'Epic',
    '#a7b8ff',
    '≀',
    1,
    'Shifting aurora bands across the membrane surface.',
  ),
  passItem(
    'nebula-veil',
    'Nebula Veil',
    'membrane',
    'Epic',
    '#c9a2ff',
    '◍',
    2,
    'A slow veil of orbiting nebula dust.',
  ),
  passItem(
    'helix-wake',
    'Helix Wake',
    'trail',
    'Epic',
    '#7ee0ff',
    '§',
    2,
    'A double-helix wake behind fast movement.',
  ),
  passItem(
    'ember-pulse',
    'Ember Pulse',
    'spawn',
    'Rare',
    '#ff9e7a',
    '◉',
    1,
    'Warm pulses that mark a new life.',
  ),
  passItem(
    'prism-shatter',
    'Prism Shatter',
    'elimination',
    'Epic',
    '#e9a8ff',
    '✦',
    2,
    'A prism of shards where a rival is fully absorbed.',
  ),
  passItem(
    'orbit-salute',
    'Orbit Salute',
    'emote',
    'Rare',
    '#9ed0ff',
    '⊛',
    2,
    'A salute traced in orbiting dots.',
  ),
  passItem(
    'tidal-crown',
    'Tidal Crown',
    'victory',
    'Legendary',
    '#7fe9d9',
    '♛',
    2,
    'A crown of tidal light raised after a victory.',
  ),
  passItem(
    'genesis-standard',
    'Genesis Standard',
    'banner',
    'Epic',
    '#b39cff',
    '▥',
    2,
    'A banner for premium Genesis researchers.',
  ),
  passItem(
    'solar-genome',
    'Solar Genome',
    'skin',
    'Legendary',
    '#ffcf6b',
    '⚘',
    2,
    'Golden genome strands. The final premium Genesis reward.',
  ),
  passItem(
    'pioneer-sigil',
    'Pioneer Sigil',
    'badge',
    'Epic',
    '#94f0c4',
    '⚑',
    1,
    'A sigil for premium Genesis researchers.',
  ),
  ...shopDesigns,
  ...earnedDesigns,
  ...membershipDesigns,
]
/** Designs a player may buy. Battle Pass designs never enter a season's coin catalog. */
export const shopCatalog = () => cosmeticCatalog.filter((item) => !item.source)
export const cosmeticsById = new Map(cosmeticCatalog.map((item) => [item.id, item]))
export const progressionRules = {
  sessionDays: 30,
  admissionSeconds: 45,
  xpPerLevel: 100,
  dailyGameplayCoins: 120,
  dailyGameplayXp: 900,
  devCrystals: 25,
  xp: { foodInterval: 5, survivalInterval: 15, human: 12, bot: 3, species: 5, event: 8 },
  xpPerCoin: 4,
  eventExposureSeconds: 2,
  starter: 'field-scout',
} as const
export type Appearance = Partial<Record<CosmeticSlot, string>>
/** Permanent achievements, including the five Stage 8 IDs. [Definitions](./missions.ts) */
export { achievementDefinitions as achievements } from './missions.js'
