export type CosmeticSlot = 'skin' | 'membrane' | 'trail' | 'spawn' | 'emote' | 'badge'
export type Rarity = 'Common' | 'Rare' | 'Epic' | 'Legendary'
export interface Cosmetic {
  id: string
  name: string
  slot: CosmeticSlot
  rarity: Rarity
  price: number
  color: string
  glyph: string
  variant: 1 | 2
}
export const cosmeticSlots: CosmeticSlot[] = [
  'skin',
  'membrane',
  'trail',
  'spawn',
  'emote',
  'badge',
]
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
]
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
export const dailyMissions = [
  { id: 'hunt', name: 'Consume 10 human opponents', target: 10, coins: 30, xp: 60 },
  { id: 'survive', name: 'Survive five minutes', target: 300, coins: 12, xp: 25 },
  { id: 'event', name: 'Participate in a world event', target: 1, coins: 10, xp: 20 },
  { id: 'adapt', name: 'Try two different species', target: 2, coins: 12, xp: 25 },
  { id: 'grow', name: 'Reach 250 mass in one life', target: 250, coins: 12, xp: 25 },
] as const
export type MissionId = (typeof dailyMissions)[number]['id']
export type Appearance = Partial<Record<CosmeticSlot, string>>
export const achievements = [
  {
    id: 'forager',
    name: 'Field Forager',
    description: 'Consume 100 nutrients.',
    metric: 'food',
    target: 100,
  },
  {
    id: 'survivor',
    name: 'Long Watch',
    description: 'Survive 300 seconds in one life.',
    metric: 'bestSeconds',
    target: 300,
  },
  {
    id: 'hunter',
    name: 'First Rival',
    description: 'Fully consume a human opponent.',
    metric: 'humans',
    target: 1,
  },
  {
    id: 'escape',
    name: 'Clean Escape',
    description: 'Break a sustained pursuit and reach safety.',
    metric: 'escapes',
    target: 1,
  },
  {
    id: 'observer',
    name: 'Anomaly Witness',
    description: 'Participate in three events.',
    metric: 'events',
    target: 3,
  },
] as const
