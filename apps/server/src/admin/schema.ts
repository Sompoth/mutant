/**
 * Migration 21: the admin portal. Admins are stored by email, so an admin can be added before
 * their first sign-in. Every admin change is appended to the audit log, which is never edited.
 * Settings hold operator switches that must survive a restart, such as pausing checkout.
 */
export const adminSchema = `
create table admin_users (
 email text primary key check(email = lower(email) and email ~ '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$'),
 added_by uuid references profiles, added_at timestamptz not null
);
create table admin_audit (
 id bigint generated always as identity primary key, actor uuid not null references profiles,
 actor_email text not null, action text not null, target text, detail jsonb not null default '{}',
 at timestamptz not null
);
create index admin_audit_recent on admin_audit(at desc, id desc);
create trigger immutable_admin_audit before update or delete or truncate on admin_audit
 for each statement execute function reject_ledger_change();
create table admin_settings (
 key text primary key, value jsonb not null, updated_by uuid references profiles, updated_at timestamptz not null
);
`

const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** Server-only. The admins listed here always have access and cannot be removed in the portal. */
export function readAdminEmails(env: NodeJS.ProcessEnv) {
  const list = (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  for (const e of list)
    if (!email.test(e)) throw Error('ADMIN_EMAILS must list email addresses separated by commas.')
  return new Set(list)
}
const accountId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/**
 * Server-only. PAYMENT_OWNER_ACCOUNTS lists the account IDs (UUIDs, not emails, so a changed email
 * cannot gain access) of the admins who may see payment records, refund and resolve disputes.
 */
export function readPaymentOwners(env: NodeJS.ProcessEnv) {
  const list = (env.PAYMENT_OWNER_ACCOUNTS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  for (const e of list)
    if (!accountId.test(e))
      throw Error('PAYMENT_OWNER_ACCOUNTS must list account IDs separated by commas.')
  return new Set(list)
}
export const validEmail = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 254 && email.test(value)
