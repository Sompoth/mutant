import type { Cosmetic } from './progression.js'

/**
 * Stage 11.5 VIP membership: an optional monthly subscription with cosmetic benefits only. Nothing
 * here touches mass, speed, collisions, abilities, matchmaking, rewards from play or ranked rating.
 *
 * Access follows paid billing periods. Each paid invoice grants membership until that period's end;
 * nothing is granted from a browser redirect. Benefits are of two kinds:
 *
 * - `active`: usable only while a paid period is current. The designs stay in the inventory, but
 *   they cannot be equipped, and are not shown to other players, after the membership lapses.
 * - `permanent`: kept forever once the period that granted it was paid.
 */
export const vipOffer = 'membership.vip'

export type MembershipBenefitKind = 'active' | 'permanent'
export interface MembershipBenefit {
  id: string
  title: string
  description: string
  kind: MembershipBenefitKind
}
export const membershipBenefits: readonly MembershipBenefit[] = [
  {
    id: 'badge',
    title: 'VIP profile badge',
    description: 'The Vanguard Crest badge on your profile and in the arena.',
    kind: 'active',
  },
  {
    id: 'effects',
    title: 'Exclusive visual effects',
    description: 'The Crown Halo nucleus effect and the Stardust Wake trail.',
    kind: 'active',
  },
  {
    id: 'customization',
    title: 'Additional customization',
    description: 'The Vanguard Field profile banner, for members only.',
    kind: 'active',
  },
  {
    id: 'insights',
    title: 'Expanded personal analytics',
    description:
      'A 30-day breakdown of your own play: daily peaks, survival time, ranks and species.',
    kind: 'active',
  },
  {
    id: 'monthly',
    title: 'Monthly cosmetic reward',
    description: 'One design for each paid month, yours to keep even after you cancel.',
    kind: 'permanent',
  },
]

const design = (
  id: string,
  name: string,
  slot: Cosmetic['slot'],
  rarity: Cosmetic['rarity'],
  color: string,
  glyph: string,
  source: 'membership' | 'membership-reward',
  description: string,
  pattern?: string,
): Cosmetic => ({
  id,
  name,
  slot,
  rarity,
  price: 0,
  color,
  glyph,
  variant: 1,
  source,
  description,
  ...(pattern ? { pattern } : {}),
})

/** Usable only while the membership is active. Granted with the first paid period. */
export const membershipExclusives: readonly Cosmetic[] = [
  design(
    'vanguard-crest',
    'Vanguard Crest',
    'badge',
    'Legendary',
    '#f3d58a',
    '♛',
    'membership',
    'The VIP member badge.',
  ),
  design(
    'crown-halo',
    'Crown Halo',
    'nucleus',
    'Legendary',
    '#ffe39a',
    '✧',
    'membership',
    'A slow crown of light around the nucleus. Members only.',
    'crown',
  ),
  design(
    'stardust-wake',
    'Stardust Wake',
    'trail',
    'Legendary',
    '#e7d6ff',
    '⁂',
    'membership',
    'Twinkling motes that trail and fade. Members only.',
    'stardust',
  ),
  design(
    'vanguard-field',
    'Vanguard Field',
    'banner',
    'Epic',
    '#d9c27a',
    '❖',
    'membership',
    'A gilded profile banner for members.',
  ),
]

/**
 * Monthly rewards, kept permanently. Each paid period grants the next design in this order that the
 * account does not own yet; once all are owned, it grants `completeCrystals` instead.
 */
export const membershipRewards: readonly Cosmetic[] = [
  design(
    'gilded-lattice',
    'Gilded Lattice',
    'skin',
    'Epic',
    '#e8c66e',
    '⬢',
    'membership-reward',
    'Monthly VIP reward: calcified chambers edged in gold.',
    'lattice',
  ),
  design(
    'moonlit-film',
    'Moonlit Film',
    'membrane',
    'Epic',
    '#c9d8ff',
    '◍',
    'membership-reward',
    'Monthly VIP reward: a cool, rippling membrane.',
    'aurora',
  ),
  design(
    'velvet-ember',
    'Velvet Ember',
    'nucleus',
    'Epic',
    '#ff9fb4',
    '✺',
    'membership-reward',
    'Monthly VIP reward: three embers circling a soft core.',
    'ember',
  ),
  design(
    'silk-ribbon',
    'Silk Ribbon',
    'trail',
    'Epic',
    '#f6c9ff',
    '∿',
    'membership-reward',
    'Monthly VIP reward: a ribbon that ripples behind you.',
    'ribbon',
  ),
  design(
    'nova-spores',
    'Nova Spores',
    'spawn',
    'Epic',
    '#a9f0ff',
    '✹',
    'membership-reward',
    'Monthly VIP reward: a ring of spores when you enter the arena.',
    'spores',
  ),
  design(
    'regal-spiral',
    'Regal Spiral',
    'elimination',
    'Epic',
    '#ffd27a',
    '꩜',
    'membership-reward',
    'Monthly VIP reward: a golden spiral when a cell is absorbed.',
    'spiral',
  ),
]
export const membershipDesigns: readonly Cosmetic[] = [
  ...membershipExclusives,
  ...membershipRewards,
]

export const membershipRules = {
  /** Granted for a paid period once every monthly design is owned. */
  completeCrystals: 120,
  /** Days of personal analytics shown to members. */
  insightDays: 30,
  /**
   * Stripe retries a failed renewal on its own schedule. Access is never extended on credit: it
   * ends with the last paid period and returns with the next paid invoice.
   */
  accessAfterFailedPayment: 'until-paid-period-end' as const,
  /** Who sees VIP when `VIP_MEMBERSHIP` is unset: nobody in production, everyone in development. */
  defaultAudience: { production: 'off', development: 'everyone' } as const,
}
