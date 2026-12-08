/** Admin portal contracts. Served only to verified admin sessions under /admin/. */
export interface AdminMe {
  admin: boolean
  email: string | null
  /** False when no admin is configured on this server. */
  configured: boolean
  /** A payment owner (PAYMENT_OWNER_ACCOUNTS): the only role that sees and acts on payments. */
  paymentOwner: boolean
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

/** Stage 11.6 payment administration. Every figure comes from recorded payment data. */
export interface FinanceMoney {
  currency: string
  amountMinor: number
}
export interface FinanceDashboard {
  mode: string
  from: string
  to: string
  product: string | null
  /** Paid one-time orders and paid membership invoices in the range. */
  payments: { count: number; gross: FinanceMoney[] }
  orders: { pending: number; failed: number; fulfilled: number; unfulfilled: number }
  refunds: { succeeded: number; pending: number; failed: number; amount: FinanceMoney[] }
  disputes: { open: number; won: number; lost: number; lostAmount: FinanceMoney[] }
  /** Fees only for payments whose balance transaction was read from the provider. */
  fees: { verifiedPayments: number; unverifiedPayments: number; amount: FinanceMoney[] }
  /** Gross minus succeeded refunds, lost disputes and verified fees. Incomplete while any fee is unverified. */
  net: { amount: FinanceMoney[]; feesComplete: boolean }
  products: {
    product: string
    sales: number
    gross: FinanceMoney[]
    refunded: FinanceMoney[]
  }[]
}
export interface FinanceGrant {
  entitlement: string
  product: string
  invoice: string | null
  grantedAt: string
  endsAt: string | null
  revokedAt: string | null
  revokedReason: string | null
  crystals: number
  coins: number
  items: string[]
  reversal: {
    cause: string
    crystalsOwed: number
    crystalsReversed: number
    coinsOwed: number
    coinsReversed: number
    items: string[]
    at: string
  } | null
}
export interface FinanceRefundRequest {
  id: string
  amountMinor: number
  currency: string
  fullRefund: boolean
  policy: string
  reason: string
  status: string
  providerRefund: string | null
  error: string | null
  requestedAt: string
  requestedBy: string
}
export interface FinanceCase {
  id: string
  kind: 'spent-crystals' | 'dispute' | 'fulfillment'
  account: string
  order: string | null
  reference: string | null
  amount: number
  status: 'open' | 'resolved'
  openedAt: string
  resolvedAt: string | null
  resolution: string | null
  note: string | null
}
export interface FinanceRestriction {
  id: string
  account: string
  reason: string
  startsAt: string
  endsAt: string
  liftedAt: string | null
  active: boolean
}
/** Evidence an owner reviews for a refund or dispute. No card data is stored or shown. */
export interface FinanceOrderEvidence extends AdminOrderDetail {
  customer: string | null
  subscription: string | null
  refundable: {
    paymentIntent: string
    invoice: string | null
    amountMinor: number
    remainingMinor: number
  }[]
  grants: FinanceGrant[]
  refundRequests: FinanceRefundRequest[]
  cases: FinanceCase[]
  restrictions: FinanceRestriction[]
  accountActivity: {
    createdAt: string
    verified: boolean
    google: boolean
    balance: { coins: number; crystals: number }
    livesAfterPurchase: number
    lastLifeAt: string | null
    otherOrders: number
    priorDisputes: number
    /** Other orders of this account with a succeeded refund: repeated refunds need review. */
    priorRefunds: number
  }
  fee: { feeMinor: number; netMinor: number; currency: string } | null
  receipt: boolean
}
export interface FinanceRefundPreview {
  request: string
  amountMinor: number
  currency: string
  fullRefund: boolean
  expiresAt: string
  /** Type this to confirm. */
  confirmation: string
  /** What a full refund takes back under the refund policy. Empty for a partial refund. */
  impact: {
    product: string
    crystalsOwed: number
    crystalsAvailable: number
    coinsOwed: number
    items: string[]
    endsAccess: boolean
  }[]
}
