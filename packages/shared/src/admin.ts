/** Admin portal contracts. Served only to verified admin sessions under /admin/. */
export interface AdminMe {
  admin: boolean
  email: string | null
  /** False when no admin is configured on this server. */
  configured: boolean
}

export interface AdminPlayerRow {
  account: string
  email: string | null
  username: string | null
  label: string | null
  restricted: boolean
  closed: boolean
  coins: number
  crystals: number
  createdAt: string
}

export interface AdminPlayerDetail extends AdminPlayerRow {
  google: boolean
  visibility: string | null
  cohort: string | null
  sessions: number
  lives: {
    endedAt: string
    seconds: number
    peak: number
    rank: number | null
    xp: number
    coins: number
  }[]
  purchases: {
    id: string
    item: string
    currency: string
    price: number
    at: string
    refunded: boolean
  }[]
  adjustments: { source: string; currency: string; amount: number; reason: string; at: string }[]
  orders: AdminOrderRow[]
  reports: { id: string; reason: string; day: string; status: string }[]
}

export interface AdminReport {
  id: string
  target: string
  username: string | null
  label: string | null
  reason: string
  day: string
  /** Open reports against the same player. */
  open: number
}

export interface AdminOrderRow {
  id: string
  account: string
  product: string
  mode: string
  amountMinor: number
  currency: string
  status: string
  statusReason: string | null
  createdAt: string
  updatedAt: string
}

export interface AdminOrderDetail extends AdminOrderRow {
  paymentIntent: string | null
  paidAt: string | null
  fulfilledAt: string | null
  attempts: { id: string; status: string; session: string | null; createdAt: string }[]
  events: {
    event: string
    type: string
    state: string
    outcome: string
    attempts: number
    lastError: string | null
    receivedAt: string
  }[]
  refunds: { refund: string; amountMinor: number; status: string; createdAt: string }[]
  disputes: { dispute: string; amountMinor: number; status: string; createdAt: string }[]
}

export interface AdminPaymentsStatus {
  /** Payments configured and running in this server process. */
  enabled: boolean
  mode: string | null
  checkoutEnabled: boolean | null
  pendingEvents: number
  review: number
  lastReconciliation: {
    mode: string
    trigger: string
    finishedAt: string | null
    summary: unknown
  } | null
}

export interface AdminWindow {
  id: string
  name: string
  startsAt: string
  /** Null for a permanent collection. */
  endsAt: string | null
  status: 'scheduled' | 'active' | 'ended'
}

export interface AdminLive {
  server: { uptimeSeconds: number; rssBytes: number; startedAt: string }
  occupancy: { rooms: number; connectedHumans: number; livingBots: number }
  seasons: AdminWindow[]
  events: AdminWindow[]
  collections: AdminWindow[]
}

export interface AdminUser {
  email: string
  /** Configured on the server. Cannot be removed in the portal. */
  locked: boolean
  addedAt: string | null
}

export interface AdminAuditRow {
  id: string
  actorEmail: string
  action: string
  target: string | null
  detail: unknown
  at: string
}
