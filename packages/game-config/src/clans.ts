/**
 * Clan identity. Every clan receives a permanent number when it is created; a clan without a chosen
 * name is called `Team <number>`. A leader can buy catalog logos with crystals, or upload a custom
 * logo with a purchased credit (`clan.custom-logo`). Above a member's cells the arena shows the
 * clan's logo when it has one, and its name otherwise.
 */
export interface ClanLogo {
  id: string
  glyph: string
  label: string
  /** Crystals. */
  price: number
}
export const clanLogos: readonly ClanLogo[] = [
  { id: 'wolf', glyph: '🐺', label: 'Wolf', price: 120 },
  { id: 'lion', glyph: '🦁', label: 'Lion', price: 120 },
  { id: 'shark', glyph: '🦈', label: 'Shark', price: 120 },
  { id: 'eagle', glyph: '🦅', label: 'Eagle', price: 120 },
  { id: 'octopus', glyph: '🐙', label: 'Octopus', price: 120 },
  { id: 'microbe', glyph: '🦠', label: 'Microbe', price: 120 },
  { id: 'skull', glyph: '💀', label: 'Skull', price: 160 },
  { id: 'fire', glyph: '🔥', label: 'Flame', price: 160 },
  { id: 'lightning', glyph: '⚡', label: 'Lightning', price: 160 },
  { id: 'star', glyph: '⭐', label: 'Star', price: 160 },
  { id: 'moon', glyph: '🌙', label: 'Moon', price: 160 },
  { id: 'wave', glyph: '🌊', label: 'Wave', price: 160 },
  { id: 'shield', glyph: '🛡️', label: 'Shield', price: 200 },
  { id: 'swords', glyph: '⚔️', label: 'Crossed swords', price: 200 },
  { id: 'crown', glyph: '👑', label: 'Crown', price: 240 },
  { id: 'dragon', glyph: '🐉', label: 'Dragon', price: 240 },
  { id: 'alien', glyph: '👾', label: 'Invader', price: 240 },
  { id: 'gem', glyph: '💎', label: 'Gem', price: 300 },
]
export const clanLogosById = new Map(clanLogos.map((l) => [l.id, l]))
export const clanRules = Object.freeze({
  /** The name a clan carries until its leader chooses one: `Team <number>`. */
  defaultNamePrefix: 'Team ',
  /** Pixels per side of an uploaded custom logo. */
  customLogoSize: 128,
  /** Bytes of PNG. The client downscales and re-encodes before uploading. */
  customLogoMaxBytes: 48_000,
  /** The product that grants one custom-logo upload. */
  customLogoProduct: 'clan.custom-logo',
})
/** The name a clan carries until its leader chooses one. */
export const defaultClanName = (number: number) => clanRules.defaultNamePrefix + number
