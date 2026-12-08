import { commercialPolicyVersion, policyPages, type PolicyStatus } from '@mutant-io/shared'
import './legal.css'

/**
 * Adds what the static policy pages cannot know: whether the owner approved this version, the
 * support address configured on the server, and links between the pages. The text stays in HTML.
 */
const current = location.pathname

const nav = document.querySelector<HTMLElement>('[data-policy-nav]')
if (nav) {
  const list = document.createElement('ul')
  for (const page of policyPages) {
    const item = document.createElement('li')
    const link = document.createElement('a')
    link.href = page.path
    link.textContent = page.title
    if (page.path === current) link.setAttribute('aria-current', 'page')
    item.append(link)
    list.append(item)
  }
  const home = document.createElement('li')
  const back = document.createElement('a')
  back.href = '/'
  back.textContent = 'Return to the game'
  home.append(back)
  list.append(home)
  nav.append(list)
}
for (const el of document.querySelectorAll<HTMLElement>('[data-policy-version]'))
  el.textContent = commercialPolicyVersion

function showStatus(status: PolicyStatus | null) {
  const box = document.querySelector<HTMLElement>('[data-policy-status]')
  if (!box) return
  const approved = !!status?.approved && status.version === commercialPolicyVersion
  box.dataset.approved = String(approved)
  box.textContent = approved
    ? `Version ${commercialPolicyVersion}.`
    : `Draft (version ${commercialPolicyVersion}). This text has not been reviewed by the operator and is not yet in force. No real-money purchases are offered under it.`
}

function showSupport(email: string | null) {
  for (const el of document.querySelectorAll<HTMLElement>('[data-support-email]')) {
    if (!email) {
      el.textContent = 'The support address will be published here before purchases open.'
      el.classList.add('todo')
      continue
    }
    const link = document.createElement('a')
    link.href = 'mailto:' + email
    link.textContent = email
    el.replaceChildren(link)
  }
}

fetch('/arena-net/payments/catalog', { credentials: 'same-origin', cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : null))
  .then((c: { policies?: PolicyStatus; supportEmail?: string | null } | null) => {
    showStatus(c?.policies ?? null)
    showSupport(c?.supportEmail ?? null)
  })
  .catch(() => {
    showStatus(null)
    showSupport(null)
  })
