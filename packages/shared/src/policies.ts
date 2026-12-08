/**
 * Commercial policy pages (Stage 11.7). The pages are editable drafts in `apps/client/*.html`.
 * Raise `commercialPolicyVersion` whenever their text changes. Live payments refuse to start until
 * the owner has reviewed this exact version and set `COMMERCIAL_POLICIES_APPROVED` to it.
 */
export const commercialPolicyVersion = '2026-12-08'

export const policyPages = [
  { id: 'terms', path: '/terms.html', title: 'Terms of Service' },
  { id: 'privacy', path: '/privacy.html', title: 'Privacy Policy' },
  { id: 'refunds', path: '/refund-policy.html', title: 'Refund Policy' },
  { id: 'virtual-currency', path: '/virtual-currency.html', title: 'Virtual Currency Terms' },
  { id: 'subscriptions', path: '/subscription-terms.html', title: 'Subscription Terms' },
  { id: 'support', path: '/support.html', title: 'Contact and Support' },
] as const
export type PolicyPage = (typeof policyPages)[number]['id']

/** Whether the policies shown are the reviewed version. Drafts carry a visible notice. */
export interface PolicyStatus {
  version: string
  approved: boolean
}
