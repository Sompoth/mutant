import type { PaymentStore } from './orders.js'

export interface PaymentJobOptions {
  /** How often due inbox events are retried. */
  inboxMs?: number
  /** How often open orders are compared with the provider. */
  reconcileMs?: number
  /** Only orders older than this are compared, so a player still on the Checkout page is left alone. */
  reconcileAgeMs?: number
  log?: (event: string, fields: Record<string, string | number>) => void
}

/**
 * Background payment work for this process: the inbox retry loop and periodic reconciliation. Both
 * run on timers in the HTTP process, never inside the arena tick, and both run once immediately, so
 * events and orders left behind by a crash or restart are recovered at start-up. Overlapping runs
 * are skipped. Safe with several processes: inbox rows are claimed with `SKIP LOCKED`.
 */
export function startPaymentJobs(store: PaymentStore, options: PaymentJobOptions = {}) {
  const { inboxMs = 15_000, reconcileMs = 10 * 60_000, reconcileAgeMs = 15 * 60_000 } = options
  const log = options.log ?? (() => {})
  let draining = false,
    reconciling = false
  const drain = async () => {
    if (draining) return
    draining = true
    try {
      const r = await store.drainInbox()
      if (r.applied || r.failed) log('payment_inbox', { ...r, mode: store.mode })
    } catch {
      log('payment_inbox_failed', { mode: store.mode })
    } finally {
      draining = false
    }
  }
  const reconcile = async () => {
    if (reconciling) return
    reconciling = true
    try {
      const r = await store.reconcileOrders({ olderThanMs: reconcileAgeMs })
      if (r.checked || r.abandoned || r.errors || r.review || r.paidUnfulfilled)
        log('payment_reconciliation', {
          mode: store.mode,
          checked: r.checked,
          fulfilled: r.fulfilled,
          expired: r.expired,
          abandoned: r.abandoned,
          errors: r.errors,
          review: r.review,
          paidUnfulfilled: r.paidUnfulfilled,
          pendingEvents: r.pendingEvents,
        })
    } catch {
      log('payment_reconciliation_failed', { mode: store.mode })
    } finally {
      reconciling = false
    }
  }
  void reconcile()
  const inbox = setInterval(() => void drain(), inboxMs)
  const orders = setInterval(() => void reconcile(), reconcileMs)
  inbox.unref()
  orders.unref()
  return () => {
    clearInterval(inbox)
    clearInterval(orders)
  }
}
