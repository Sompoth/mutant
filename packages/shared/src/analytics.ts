/**
 * Product analytics event catalog. Names are stable snake_case identifiers. Never rename one:
 * append a new name and document the change in PRODUCT_ANALYTICS_REPORT.md.
 *
 * Sources:
 * - `server`: recorded by the server where the fact happens. Never accepted from a browser.
 * - `browser`: a screen the player opened, sent by the client with the session cookie.
 * - `derived`: read at report time from an authoritative table the game already keeps.
 * - `visit`: the anonymous, opt-in visit funnel that predates Stage 10.7.
 */
export const analyticsEvents = {
  landing_visit: { source: 'visit', description: 'A consenting browser opened the site.' },
  guest_session_created: {
    source: 'server',
    description: 'The server issued a new guest account.',
  },
  google_sign_in_started: {
    source: 'server',
    description: 'The server issued a Google sign-in challenge. Detail: link or login.',
  },
  google_sign_in_completed: {
    source: 'server',
    description: 'Google returned and the session was issued. Detail: new, linked or existing.',
  },
  account_registered: {
    source: 'server',
    description: 'A guest account gained an email or Google identity. Detail: email or google.',
  },
  active_day: {
    source: 'server',
    description: 'First authenticated request or room join of an account on a UTC day.',
  },
  returning_player: {
    source: 'server',
    description: 'An active day of an account first seen on an earlier UTC day.',
  },
  game_joined: { source: 'server', description: 'An account took a seat in a room. Detail: mode.' },
  first_game_joined: {
    source: 'server',
    description: 'The first seat an account ever took. Detail: mode.',
  },
  first_food: {
    source: 'server',
    description: 'The first nutrient an account consumed in any room.',
  },
  first_absorb: {
    source: 'server',
    description: 'The first rival organism an account absorbed. Detail: human or bot.',
  },
  first_split: { source: 'server', description: 'The first voluntary split by an account.' },
  first_evolution: {
    source: 'server',
    description: 'The first evolution by an account. Detail: species.',
  },
  first_death: { source: 'server', description: 'The first life an account lost to absorption.' },
  life_completed: {
    source: 'server',
    description: 'A life ended in a room. Detail: absorbed or departure. Value: seconds.',
  },
  respawn: {
    source: 'server',
    description: 'A dead seat started a new life in the same room. Detail: mode.',
  },
  session_completed: {
    source: 'server',
    description: 'An account left a room for good, after any reconnection grace. Value: seconds.',
  },
  ranked_queue_entered: {
    source: 'server',
    description: 'An account entered a ranked queue. Detail: mode.',
  },
  ranked_queue_left: {
    source: 'server',
    description:
      'An account left a ranked queue before a match started. Detail: queued or declined.',
  },
  ranked_match_found: {
    source: 'server',
    description: 'Matchmaking proposed a match to an account. Detail: mode.',
  },
  ranked_match_completed: {
    source: 'derived',
    description: 'A rated result: competitive_history win, loss or draw without a reversal.',
  },
  mission_viewed: { source: 'browser', description: 'The Missions screen opened.' },
  mission_completed: {
    source: 'server',
    description: 'A life reached a mission target the host announced. Detail: mission name.',
  },
  reward_claimed: {
    source: 'derived',
    description: 'A mission, login, Battle Pass, season or event reward claim. Detail: kind.',
  },
  battle_pass_viewed: { source: 'browser', description: 'The Battle Pass screen opened.' },
  battle_pass_tier_unlocked: {
    source: 'server',
    description: 'Server XP crossed a Battle Pass tier. Detail: season. Value: tier.',
  },
  shop_viewed: { source: 'browser', description: 'The Shop screen opened.' },
  cosmetic_previewed: {
    source: 'browser',
    description: 'A shop design was opened for preview. Detail: design ID.',
  },
  premium_shop_viewed: {
    source: 'browser',
    description: 'The Shop opened with real-money offers on sale (payments enabled).',
  },
  premium_offer_previewed: {
    source: 'browser',
    description: 'A real-money offer was opened for preview in the Shop. Detail: offer ID.',
  },
  cosmetic_purchased: {
    source: 'derived',
    description: 'A cosmetic_purchases row: a virtual-currency purchase. Detail: design ID.',
  },
  cosmetic_equipped: {
    source: 'server',
    description: 'An owned design was equipped. Detail: design ID.',
  },
  friend_invited: {
    source: 'server',
    description: 'A friend request, party invitation or clan invitation. Detail: kind.',
  },
} as const satisfies Record<
  string,
  { source: 'server' | 'browser' | 'derived' | 'visit'; description: string }
>

export type AnalyticsEvent = keyof typeof analyticsEvents
export const browserEvents = [
  'mission_viewed',
  'battle_pass_viewed',
  'shop_viewed',
  'cosmetic_previewed',
  'premium_shop_viewed',
  'premium_offer_previewed',
] as const
/** Browser events that name what was previewed. Every other browser event carries no detail. */
const detailedEvents: readonly string[] = ['cosmetic_previewed', 'premium_offer_previewed']
export type BrowserEvent = (typeof browserEvents)[number]

/** One browser report. `id` is a random per-event UUID, so a retried batch records nothing twice. */
export interface BrowserAnalyticsEvent {
  id: string
  name: BrowserEvent
  detail?: string
}
export const analyticsBatchLimit = 25
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const detailPattern = /^[a-z0-9][a-z0-9.-]{0,79}$/

/** Strict: unknown fields, unknown names and free text are refused. */
export function validBrowserBatch(value: unknown): value is { events: BrowserAnalyticsEvent[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { events, ...rest } = value as { events?: unknown }
  if (Object.keys(rest).length || !Array.isArray(events)) return false
  if (!events.length || events.length > analyticsBatchLimit) return false
  return events.every((e) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return false
    const { id, name, detail, ...extra } = e as Record<string, unknown>
    return (
      !Object.keys(extra).length &&
      typeof id === 'string' &&
      uuid.test(id) &&
      (browserEvents as readonly unknown[]).includes(name) &&
      (detail === undefined
        ? !detailedEvents.includes(name as string)
        : detailedEvents.includes(name as string) &&
          typeof detail === 'string' &&
          detailPattern.test(detail))
    )
  })
}

/** Development servers label the whole report: their database never holds production traffic. */
export type AnalyticsCohort = 'player' | 'internal'

/** The owner dashboard's response. Every number is computed from recorded rows. */
export interface AnalyticsReport {
  range: {
    from: string
    to: string
    cohort: AnalyticsCohort
    lastCompleteDay: string
    environment: 'production' | 'development'
  }
  generatedAt: string
  /** Events this range had recorded at all. Zero means the dashboard shows empty states. */
  recordedEvents: number
  active: {
    days: { day: string; active: number; new: number; returning: number }[]
    dau: number | null
    wau: number | null
    mau: number | null
    newPlayers: number
    returningPlayers: number
  }
  retention: {
    cohorts: {
      day: string
      size: number
      d1: number | null
      d7: number | null
      d30: number | null
    }[]
    overall: Record<
      'd1' | 'd7' | 'd30',
      { retained: number; eligible: number; rate: number | null }
    >
  }
  sessions: {
    days: {
      day: string
      sessions: number
      medianSeconds: number | null
      meanSeconds: number | null
    }[]
    count: number
    meanSeconds: number | null
    medianSeconds: number | null
  }
  funnel: { step: string; players: number }[]
  registration: { guests: number; registered: number; rate: number | null }
  firstMatch: { joined: number; completed: number; rate: number | null }
  respawn: { deaths: number; respawns: number; rate: number | null }
  ranked: {
    active: number
    participants: number
    participation: number | null
    entered: number
    found: number
    left: number
    declined: number
    abandonment: number | null
    completed: number
    medianWaitSeconds: number | null
    modes: { mode: string; matches: number }[]
  }
  modes: { mode: string; sessions: number; players: number; seconds: number }[]
  missions: {
    assigned: number
    completed: number
    claimed: number
    completionRate: number | null
    claimRate: number | null
    viewers: number
  }
  battlePass: {
    season: string | null
    active: number
    viewers: number
    unlockers: number
    engagement: number | null
    tiers: { tier: number; players: number }[]
  }
  shop: {
    viewers: number
    buyers: number
    conversion: number | null
    previewers: number
    purchases: { item: string; purchases: number; coins: number; crystals: number }[]
    equipped: { item: string; players: number }[]
  }
  /**
   * Real-money commerce from verified payment records, for one payment mode. Amounts are in minor
   * units of `currency` and exclude tax. Definitions: docs/analytics.md#commerce.
   */
  commerce: CommerceReport
  economy: {
    flows: { currency: string; reason: string; credits: number; debits: number; entries: number }[]
    balances: { currency: string; total: number; holders: number; median: number | null }[]
  }
  server: {
    samples: {
      at: string
      rooms: number
      players: number
      tickP95Ms: number | null
      snapshotP95Ms: number | null
      loopP95Ms: number | null
      rssMiB: number
    }[]
    analyticsQueue: {
      recorded: number
      dropped: number
      flushes: number
      failures: number
      pending: number
      lastFlushMs: number | null
    }
  }
  landing: { visits: number; returning: number; consented: true } | null
}

export type PaymentReportMode = 'live' | 'sandbox'
export interface CommerceReport {
  /** Sandbox figures are test payments and never revenue. */
  mode: PaymentReportMode
  currency: string
  /** People who opened the Shop while real-money offers were on sale. */
  shopVisitors: number
  /** People who previewed a real-money offer. */
  previewers: number
  /** Orders created by checkout requests in the range, and how many of them Stripe confirmed paid. */
  checkouts: { started: number; starters: number; completed: number; rate: number | null }
  /** Shop visitors who made a verified payment in the range. */
  visitorConversion: { visitors: number; converted: number; rate: number | null }
  /** Distinct people with a verified payment in the range, and those with recorded activity. */
  payers: number
  /** Payers without recorded activity: opted out of analytics or since deleted. */
  untrackedPayers: number
  /** People with a recorded active day in the range: the ARPU denominator. */
  activePlayers: number
  /** Verified payments: one-time orders and each paid membership month. */
  payments: number
  grossMinor: number
  /** Refunds that succeeded on those payments, tax share removed. */
  refundedMinor: number
  /** Chargebacks lost on those payments, tax share removed. */
  chargebackMinor: number
  netMinor: number
  arppuMinor: number | null
  arpuMinor: number | null
  refunds: { payments: number; rate: number | null }
  disputes: { payments: number; rate: number | null }
  /** People who paid for more than one order in the range. Membership renewals are not repeats. */
  repeat: { buyers: number; repeaters: number; rate: number | null }
  products: {
    product: string
    payments: number
    payers: number
    grossMinor: number
    /** Refunds and lost chargebacks together, tax share removed. */
    refundedMinor: number
    netMinor: number
  }[]
  subscriptions: {
    /** The membership is on sale, or was bought in this mode. */
    offered: boolean
    subscribers: number
    started: number
    /** Paid months that ended in the range, and how many renewed. */
    renewalsDue: number
    renewed: number
    retention: number | null
    /** Memberships set to cancel or cancelled in the range. */
    cancellations: number
  }
}

export const analyticsSections = [
  'active',
  'retention',
  'sessions',
  'funnel',
  'ranked',
  'modes',
  'missions',
  'battle-pass',
  'shop',
  'commerce',
  'economy',
  'server',
] as const
export type AnalyticsSection = (typeof analyticsSections)[number]
