import type { PolicyStatus } from '@mutant-io/shared'
import { GuestError, session } from './account'

/**
 * Real-money checkout. The browser names an offer only; the server sets the price and opens Stripe's
 * hosted Checkout page, where payment details are entered. No card data or Stripe key reaches this
 * code, and nothing here grants a purchase: the server confirms payment with Stripe itself.
 */
export interface CommercialOfferView {
  id: string
  name: string
  amountMinor: number
  currency: string
  billing: 'one-time' | 'per-season' | 'monthly'
  limit: 'none' | 'account' | 'season'
  purchasable: boolean
  /** A limited offer the signed-in account already holds. */
  owned: boolean
}
export interface PaymentCatalog {
  enabled: boolean
  mode: 'sandbox' | 'live' | null
  /** A verified account is signed in, so checkout can open. */
  signedIn: boolean
  /** Where players ask for purchase help, when configured. */
  supportEmail: string | null
  /** The commercial policy version and whether the owner approved it. */
  policies?: PolicyStatus
  /** Whether Stripe adds tax at checkout. */
  tax?: 'calculated-at-checkout' | 'none'
  offers: CommercialOfferView[]
}
export interface OrderStatus {
  id: string
  offer: string
  name: string
  season: string | null
  status:
    | 'open'
    | 'paid'
    | 'fulfilled'
    | 'failed'
    | 'expired'
    | 'refunded'
    | 'disputed'
    | 'charged-back'
    | 'review'
  cancelled: boolean
  amountMinor: number
  currency: string
}

/** One order in the account's purchase history. Only the signed-in account's own orders are listed. */
export interface PurchaseRecord extends OrderStatus {
  createdAt: string
  paidAt: string | null
  fulfillment: 'delivered' | 'pending' | 'revoked' | 'none'
  fulfilledAt: string | null
  refund: 'none' | 'pending' | 'partial' | 'full'
  refundedMinor: number
  receipt: boolean
}
export interface PurchaseHistoryPage {
  mode: 'sandbox' | 'live'
  supportEmail: string | null
  orders: PurchaseRecord[]
  /** Cursor for the next, older page. */
  more: string | null
}

/** Hosted Checkout lives here. Any other address from the server is refused. */
export const checkoutOrigin = 'https://checkout.stripe.com'
const orderId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function request<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const response = await fetch('/arena-net/payments/' + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
          body: JSON.stringify(body),
        }
      : {}),
  }).catch(() => {
    throw new GuestError(503, 'Payments are unreachable. Check your connection and retry.')
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new GuestError(
      response.ok ? 503 : response.status,
      result?.error || 'Payments are temporarily unavailable.',
    )
  return result as T
}

export const readPaymentCatalog = () => request<PaymentCatalog>('catalog')

/**
 * Opens checkout for one offer. `requestId` is created when the player confirms, so a repeated click
 * or a retry returns the same checkout instead of a second one.
 */
export async function startCheckout(offer: string, requestId: string, season?: string) {
  await session()
  const result = await request<{ order: string; url: string }>('checkout', {
    offer,
    quantity: 1,
    requestId,
    ...(season ? { season } : {}),
  })
  if (!result.url.startsWith(checkoutOrigin + '/') || !orderId.test(result.order))
    throw new GuestError(503, 'Checkout returned an unexpected address. No payment was taken.')
  return result
}

export const readOrder = (order: string) =>
  request<OrderStatus>('orders/' + encodeURIComponent(order))
export const cancelOrder = (order: string) =>
  request<OrderStatus>('orders/' + encodeURIComponent(order) + '/cancel', {})

export const readPurchaseHistory = (before?: string) =>
  request<PurchaseHistoryPage>('orders' + (before ? '?before=' + encodeURIComponent(before) : ''))

/** Stripe serves receipts from these origins only. */
const receiptOrigins = ['https://pay.stripe.com', 'https://invoice.stripe.com']
/** The provider's receipt page for one of the account's paid orders, or null when there is none yet. */
export async function readReceipt(order: string) {
  const { url } = await request<{ url: string | null }>(
    'orders/' + encodeURIComponent(order) + '/receipt',
  )
  if (url && !receiptOrigins.includes(new URL(url).origin))
    throw new GuestError(503, 'The receipt address was not recognized.')
  return url
}

/** A short, readable order reference for support conversations. */
export const orderReference = (id: string) => id.slice(0, 8).toUpperCase()

/** The order named by a Checkout return URL, if the page was opened from one. */
export function purchaseReturn(href = location.href) {
  const params = new URL(href).searchParams
  const order = params.get('purchase')
  if (!order || !orderId.test(order)) return null
  return { order, result: params.get('result') === 'cancel' ? 'cancel' : 'success' } as const
}
/** Removes the return parameters, so reloading the page does not reopen the status screen. */
export function clearPurchaseReturn() {
  const url = new URL(location.href)
  url.searchParams.delete('purchase')
  url.searchParams.delete('result')
  history.replaceState(null, '', url)
}

export function formatMoney(amountMinor: number, currency: string) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(amountMinor / 100)
}

/** The VIP membership page's view. Every field comes from the server's verified records. */
export interface MembershipBenefitView {
  id: string
  title: string
  description: string
  /** `active`: only while a paid period lasts. `permanent`: kept after the membership ends. */
  kind: 'active' | 'permanent'
}
export interface MembershipView {
  amountMinor: number
  currency: string
  interval: 'month'
  active: boolean
  accessUntil: string | null
  status: string
  renews: boolean
  cancelAtPeriodEnd: boolean
  currentPeriodEnd: string | null
  canManageBilling: boolean
  periods: {
    paidAt: string
    periodEnd: string
    amountMinor: number
    currency: string
    reward: string | null
    rewardCrystals: number
    refunded: boolean
  }[]
  rewards: { id: string; kind: 'exclusive' | 'monthly'; owned: boolean }[]
  benefits: MembershipBenefitView[]
}
export interface MembershipInsights {
  days: number
  totals: {
    lives: number
    averageSeconds: number
    longestSeconds: number
    averagePeak: number
    food: number
    humans: number
    bots: number
    firstPlaces: number
  }
  daily: { day: string; lives: number; peak: number; seconds: number; bestRank: number | null }[]
  species: { species: string; lives: number }[]
}

export const readMembership = () => request<MembershipView>('membership')
export const readMembershipInsights = () => request<MembershipInsights>('membership/insights')
/** Cancels at the end of the paid period (`true`) or keeps the membership renewing (`false`). */
export const setMembershipCancel = (cancel: boolean) =>
  request<MembershipView>('membership/cancel', { cancel })

/** Stripe's Customer Portal lives here. Any other address from the server is refused. */
export const portalOrigin = 'https://billing.stripe.com'
export async function openBillingPortal() {
  const { url } = await request<{ url: string }>('membership/portal', {})
  if (!url.startsWith(portalOrigin + '/'))
    throw new GuestError(503, 'Billing returned an unexpected address.')
  location.assign(url)
}

/** The Customer Portal returns the player here. */
export const membershipReturn = (href = location.href) =>
  new URL(href).searchParams.has('membership')
export function clearMembershipReturn() {
  const url = new URL(location.href)
  url.searchParams.delete('membership')
  history.replaceState(null, '', url)
}
