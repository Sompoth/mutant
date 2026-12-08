import { useState } from 'react'
import type { SocialMe } from '@mutant-io/shared'
import { field } from '../../network/social'
import { logoutGuest } from '../../network/account'
export type Perform = (work: () => Promise<void>, success?: string) => Promise<void>
export function Account({
  me,
  perform,
  link,
  consumed,
  initialMode,
  signedOut,
  purchaseHistory,
}: {
  purchaseHistory?: (() => void) | undefined
  signedOut: () => void
  initialMode: 'login' | 'register'
  me: SocialMe
  perform: Perform
  link: { kind: string; token: string } | null
  consumed: () => void
}) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>(initialMode)
  const [closing, close] = useState(false)
  function google(intent: 'login' | 'link') {
    void perform(async () =>
      location.assign((await field<{ url: string }>('auth/google', { intent })).url),
    )
  }
  const linked = link?.kind === 'verify' || link?.kind === 'reset'
  const command = linked ? link.kind : mode
  return (
    <section className="social-section">
      <h3>{me.registered ? 'Registered account' : 'Guest account'}</h3>
      <p>
        {me.registered
          ? 'Your collection and match history follow this account.'
          : 'Register this guest to keep its collection across devices. Signing in opens the collection already attached to that identity.'}
      </p>
      {link?.kind === 'account-error' && (
        <p role="alert">
          Google sign-in expired or the identity belongs to another account. Start again or sign in
          to the existing account.
        </p>
      )}
      {me.googleEnabled && !linked && (
        <div className="field-switch">
          {(!me.registered || !me.google) && (me.registered || mode === 'register') && (
            <button className="lobby-primary" onClick={() => google('link')}>
              {me.registered ? 'Link Google to this account' : 'Register with Google'}
            </button>
          )}
          {!me.registered && mode !== 'register' && (
            <button onClick={() => google('login')}>Sign in with Google</button>
          )}
        </div>
      )}
      {(!me.registered || linked) && (
        <>
          {!linked && (
            <div className="field-switch">
              {(['login', 'register', 'forgot'] as const).map((x) => (
                <button aria-pressed={x === mode} key={x} onClick={() => setMode(x)}>
                  {x === 'login'
                    ? 'Sign in'
                    : x === 'register'
                      ? 'Register guest'
                      : 'Forgot password'}
                </button>
              ))}
            </div>
          )}
          {(linked || me.emailEnabled || mode === 'login') && (
            <form
              key={command}
              onSubmit={(e) => {
                e.preventDefault()
                const d = new FormData(e.currentTarget)
                void perform(
                  async () => {
                    await field(
                      'auth/' + command,
                      linked
                        ? { token: link.token, password: d.get('password') }
                        : {
                            email: d.get('email'),
                            ...(mode === 'login' ? { password: d.get('password') } : {}),
                          },
                    )
                    if (linked) consumed()
                  },
                  command === 'register' || command === 'forgot'
                    ? 'If eligible, check your email for a link. Open registration links in this browser.'
                    : command === 'login'
                      ? 'Signed in.'
                      : 'Account updated.',
                )
              }}
            >
              {!linked && (
                <label>
                  Email address
                  <input type="email" name="email" required autoComplete="email" maxLength={254} />
                </label>
              )}
              {(linked || mode === 'login') && (
                <label>
                  {linked ? 'Choose a password' : 'Password'}
                  <input
                    type="password"
                    name="password"
                    autoComplete={linked ? 'new-password' : 'current-password'}
                    minLength={linked ? 12 : 1}
                    required
                    maxLength={128}
                  />
                </label>
              )}
              <button className="lobby-primary">
                {linked
                  ? 'Save password'
                  : mode === 'login'
                    ? 'Sign in with email'
                    : mode === 'register'
                      ? 'Email verification link'
                      : 'Send reset link'}
              </button>
            </form>
          )}
          {!linked && !me.emailEnabled && mode !== 'login' && (
            <p role="status">
              {me.googleEnabled
                ? 'Email delivery is unavailable. Use Google to register or sign in.'
                : mode === 'register'
                  ? 'New account registration is unavailable on this server. Guests can still play Endless Arena and Practice.'
                  : 'Password reset is unavailable until email delivery is enabled.'}
            </p>
          )}
        </>
      )}
      {me.registered && purchaseHistory && (
        <button onClick={purchaseHistory}>Purchase history</button>
      )}
      {me.registered && (
        <button
          onClick={() =>
            void perform(async () => {
              await logoutGuest()
              signedOut()
              consumed()
            }, 'Signed out.')
          }
        >
          Sign out
        </button>
      )}
      <details open={closing} onToggle={(e) => close(e.currentTarget.open)}>
        <summary>Delete account</summary>
        <p>
          This removes your login, profile and social memberships. Access to this collection ends
          permanently.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const confirmation = new FormData(e.currentTarget).get('confirmation')
            void perform(async () => {
              await field('auth/delete', { confirmation })
              signedOut()
              close(false)
              consumed()
            }, 'Account deleted. A new guest is available.')
          }}
        >
          <label>
            Type DELETE to confirm
            <input name="confirmation" required pattern="DELETE" autoComplete="off" />
          </label>
          <button>Delete account permanently</button>
        </form>
      </details>
    </section>
  )
}
