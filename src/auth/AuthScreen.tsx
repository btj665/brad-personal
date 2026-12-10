// The gate: sign up, log in, and the authenticator step.
//
// Which panel shows is driven by the auth status, not by local navigation, so a
// refresh mid-flow lands you back on the right step: signedOut shows login/signup,
// needsMfa shows the authenticator (enrol it the first time, enter a code after).

import { useEffect, useRef, useState } from 'react'

import { requireSupabase } from '../supa/client'
import { useAuth } from './AuthProvider'
import {
  accountFromUri,
  appsFor,
  detectPlatform,
  openLinkFor,
  preferredApp,
  rememberApp,
  type AuthAppId,
} from './authenticatorApps'
import {
  clearPending,
  codeDigits,
  groupKey,
  loadPending,
  savePending,
  type PendingEnroll,
} from './pendingEnroll'

type Panel = 'login' | 'signup'

export function AuthScreen() {
  const { status, hasFactor } = useAuth()

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="auth-brand">The Tables</div>
        {status === 'needsMfa' ? hasFactor ? <Challenge /> : <Enroll /> : <Gate />}
        <p className="auth-fineprint">
          Play money only. A username, an email, and an authenticator app (Google
          Authenticator, Authy, 1Password…) are all you need.
        </p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- login / signup

function Gate() {
  const { refresh } = useAuth()
  const [panel, setPanel] = useState<Panel>('login')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [loginId, setLoginId] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    const supabase = requireSupabase()
    try {
      if (panel === 'signup') {
        if (username.trim().length < 3) throw new Error('Pick a username of at least 3 characters.')
        if (password.length < 8) throw new Error('Use a password of at least 8 characters.')
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { username: username.trim() } },
        })
        if (error) throw error
        // Email confirmation off (recommended): a session comes back and the auth
        // provider moves us to the authenticator step. On: no session yet.
        if (!data.session) {
          setNotice('Check your email to confirm the account, then come back and log in.')
          setPanel('login')
        }
      } else {
        // Log in with either a username or an email: resolve it to the account's
        // email server-side (only when the password matches), then sign in.
        const { data: resolved, error: rpcErr } = await supabase.rpc('email_for_login', {
          p_login: loginId.trim(),
          p_password: password,
        })
        if (rpcErr) throw rpcErr
        const loginEmail = (resolved as string | null) ?? null
        if (!loginEmail) throw new Error('Wrong username/email or password.')
        const { error } = await supabase.auth.signInWithPassword({ email: loginEmail, password })
        if (error) throw error
      }
      await refresh()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <div className="auth-tabs">
        <button
          type="button"
          className={`auth-tab${panel === 'login' ? ' on' : ''}`}
          onClick={() => setPanel('login')}
        >
          Log in
        </button>
        <button
          type="button"
          className={`auth-tab${panel === 'signup' ? ' on' : ''}`}
          onClick={() => setPanel('signup')}
        >
          Sign up
        </button>
      </div>

      {panel === 'signup' ? (
        <>
          <label className="auth-field">
            <span>Username</span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              placeholder="how you'll show at the table"
              required
            />
          </label>
          <label className="auth-field">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
          </label>
        </>
      ) : (
        <label className="auth-field">
          <span>Username or email</span>
          <input
            value={loginId}
            onChange={(e) => setLoginId(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
      )}
      <label className="auth-field">
        <span>Password</span>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete={panel === 'signup' ? 'new-password' : 'current-password'}
          required
        />
      </label>

      {error && <div className="auth-error">{error}</div>}
      {notice && <div className="auth-notice">{notice}</div>}

      <button className="auth-submit" disabled={busy} type="submit">
        {busy ? 'One moment…' : panel === 'signup' ? 'Create account' : 'Log in'}
      </button>
    </form>
  )
}

// ---------------------------------------------------------------- enrol TOTP

/** What the authenticator app shows as the account's name. Without it Supabase
 *  falls back to the project's Site URL host, which reads as "localhost:3000"
 *  until that's configured. */
const ISSUER = 'The Tables'

/** A touch-first device — almost always the phone the authenticator is on — so
 *  lead with "open the app on this device" rather than a QR code it can't scan. */
function isTouchDevice(): boolean {
  try {
    return window.matchMedia('(pointer: coarse)').matches
  } catch {
    return false
  }
}

const canPaste = () => typeof navigator !== 'undefined' && !!navigator.clipboard?.readText

/** The 6-digit code box, shared by setup and login. Takes the code however it
 *  arrives — typed, pasted as "123 456", or offered by iOS autofill — and submits
 *  itself the moment six digits are in, so coming back from the authenticator is
 *  one paste and done. */
function CodeField({
  value,
  onChange,
  onComplete,
  disabled,
  autoFocus,
  inputRef,
}: {
  value: string
  onChange: (digits: string) => void
  onComplete: (digits: string) => void
  disabled: boolean
  autoFocus?: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
}) {
  const [pasteNote, setPasteNote] = useState<string | null>(null)

  const take = (raw: string) => {
    const digits = codeDigits(raw)
    onChange(digits)
    if (digits.length === 6) onComplete(digits)
    return digits
  }

  async function paste() {
    setPasteNote(null)
    try {
      const digits = take(await navigator.clipboard.readText())
      if (!digits) setPasteNote("There's no code on the clipboard yet — copy it in your authenticator first.")
    } catch {
      // Permission refused or unsupported: fall back to the keyboard's own paste.
      inputRef.current?.focus()
    }
  }

  return (
    <div className="auth-field">
      <span>6-digit code</span>
      <div className="auth-code-row">
        <input
          ref={inputRef}
          className="auth-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label="6-digit code"
          placeholder="••••••"
          value={value}
          onChange={(e) => take(e.target.value)}
          disabled={disabled}
          autoFocus={autoFocus}
          required
        />
        {canPaste() && (
          <button type="button" className="auth-paste" onClick={() => void paste()} disabled={disabled}>
            Paste
          </button>
        )}
      </div>
      {pasteNote && <div className="auth-hint">{pasteNote}</div>}
    </div>
  )
}

/** When the player comes back from the authenticator app, put the cursor in the
 *  code box so the paste is the next thing they do. */
function useFocusOnReturn(inputRef: React.RefObject<HTMLInputElement | null>, code: string) {
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !code) inputRef.current?.focus()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [inputRef, code])
}

/** "Which app do you use?" — and the route that works best for that app. */
function AppPicker({
  setup,
  email,
  touch,
  copied,
  onCopy,
}: {
  setup: PendingEnroll
  email: string | null
  touch: boolean
  copied: boolean
  onCopy: () => void
}) {
  const [platform] = useState(() => detectPlatform())
  const apps = appsFor(platform)
  const [app, setApp] = useState<AuthAppId>(() => preferredApp(platform))
  const account = accountFromUri(setup.uri) || email || 'your account'
  const link = openLinkFor(app, platform, { uri: setup.uri, secret: setup.secret, account, issuer: ISSUER })
  const site = typeof window === 'undefined' ? 'this site' : window.location.hostname
  const name = apps.find((a) => a.id === app)?.name ?? 'your app'

  const pick = (id: AuthAppId) => {
    setApp(id)
    rememberApp(id)
  }

  // The big button: open the app when there's a link we trust, else copy the key.
  const primary = touch ? 'auth-submit' : 'auth-secondary'
  const openLabel =
    app === 'other' ? 'Open in authenticator app' : `Open in ${name}`
  const copyLabel = copied ? 'Copied ✓ — now paste it into your app' : 'Copy setup key'

  const steps: Record<AuthAppId, React.ReactNode[]> = {
    passwords: [
      <>Tap <b>Open in iPhone Passwords</b>. A <i>Set Up Verification Code</i> sheet appears.</>,
      <>Choose your saved login for <b>{site}</b> — the password Safari offered to save when you signed up. (No saved login? Pick another app above, or save the password in Passwords first.)</>,
      <>Come back here and tap the code box. Safari offers the code just above the keyboard — tap it and you're in. From now on Safari fills in your code every time you log in.</>,
    ],
    google: [
      <>Tap <b>Open in Google Authenticator</b> and confirm the import of 1 account.</>,
      <>Didn't open? Tap <b>Copy setup key</b>, then in Google Authenticator tap <b>+</b> → <b>Enter a setup key</b>, name it <b>{ISSUER}</b>, paste the key, keep <i>Time based</i> → <b>Add</b>.</>,
      <>Tap the 6-digit code for {ISSUER} to copy it, come back here and tap <b>Paste</b>.</>,
    ],
    microsoft: [
      <>Tap <b>Copy setup key</b>.</>,
      <>In Microsoft Authenticator tap <b>+</b> → <b>Other account (Google, Facebook, etc.)</b> → <b>Enter code manually</b>.</>,
      <>Account name <b>{ISSUER}</b>, paste the key as the <i>Secret key</i> → <b>Finish</b>.</>,
      <>Tap {ISSUER} to see its code, copy it, come back here and tap <b>Paste</b>.</>,
    ],
    onepassword: [
      <>Tap <b>Copy setup key</b>.</>,
      <>In 1Password open your login for <b>{site}</b> (or create one) → <b>Edit</b> → <b>Add More</b> → <b>One-Time Password</b>, paste the key → <b>Save</b>.</>,
      <>Copy the 6-digit code it shows, come back here and tap <b>Paste</b> — or let 1Password fill it in.</>,
    ],
    authy: [
      <>Tap <b>Copy setup key</b>.</>,
      <>In Authy tap <b>+</b> → <b>Enter key manually</b>, paste the key, name it <b>{ISSUER}</b> → <b>Save</b>.</>,
      <>Copy the 6-digit code, come back here and tap <b>Paste</b>.</>,
    ],
    other: [
      <>
        Tap <b>Open in authenticator app</b>
        {platform === 'android' ? ' and choose your app from the list.' : ' — your phone hands the key to its default authenticator.'}
      </>,
      <>Or tap <b>Copy setup key</b> and look for <i>Enter a setup key</i> or <i>Enter code manually</i> in your app.</>,
      <>Come back here with the 6-digit code and tap <b>Paste</b>.</>,
    ],
  }

  return (
    <div className="auth-app">
      <div className="auth-apps" role="radiogroup" aria-label="Your authenticator app">
        {apps.map((a) => (
          <button
            key={a.id}
            type="button"
            role="radio"
            aria-checked={a.id === app}
            className={`auth-app-chip${a.id === app ? ' on' : ''}`}
            onClick={() => pick(a.id)}
          >
            {a.name}
          </button>
        ))}
      </div>

      {link ? (
        <a className={`${primary} auth-app-open`} href={link}>
          {openLabel}
        </a>
      ) : null}
      <button
        type="button"
        className={link ? 'auth-secondary' : `${primary} auth-copy`}
        onClick={onCopy}
      >
        {copyLabel}
      </button>
      <code className="auth-key" aria-label="Setup key">
        {groupKey(setup.secret)}
      </code>

      <ol className="auth-howto">
        {steps[app].map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </div>
  )
}

function Enroll() {
  const { refresh, signOut, userId, email } = useAuth()
  const [setup, setSetup] = useState<PendingEnroll | null>(null)
  // A setup from before (an app switch that took too long) couldn't be resumed,
  // so the key was replaced — the player may need to swap the entry in their app.
  const [renewed, setRenewed] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const started = useRef(false)
  const codeRef = useRef<HTMLInputElement>(null)
  const [touch] = useState(isTouchDevice)

  useFocusOnReturn(codeRef, code)

  useEffect(() => {
    if (started.current || !userId) return
    started.current = true
    ;(async () => {
      const supabase = requireSupabase()
      try {
        // `all`, not `totp`: the totp bucket only lists verified factors, so the
        // half-finished ones from earlier attempts are only visible here.
        const { data: factors, error: fErr } = await supabase.auth.mfa.listFactors()
        if (fErr) throw fErr
        const unverified = (factors?.all ?? []).filter(
          (f) => f.factor_type === 'totp' && f.status !== 'verified',
        )

        // Back from the authenticator app (often to a reloaded tab): carry on with
        // the very same key instead of minting a new one.
        const pending = loadPending(userId)
        if (pending && unverified.some((f) => f.id === pending.factorId)) {
          setSetup(pending)
          return
        }
        if (pending) setRenewed(true)

        // Otherwise start clean. Abandoned unverified factors count against the
        // account's factor limit, so clear them before enrolling a new one.
        for (const f of unverified) await supabase.auth.mfa.unenroll({ factorId: f.id })
        let res = await supabase.auth.mfa.enroll({ factorType: 'totp', issuer: ISSUER })
        if (res.error) res = await supabase.auth.mfa.enroll({ factorType: 'totp' })
        if (res.error) throw res.error

        const next: PendingEnroll = {
          userId,
          factorId: res.data.id,
          secret: res.data.totp.secret,
          uri: res.data.totp.uri,
          qr: res.data.totp.qr_code,
          at: Date.now(),
        }
        savePending(next)
        setSetup(next)
      } catch (err) {
        setError(messageOf(err))
      }
    })()
  }, [userId])

  async function verify(digits: string) {
    if (!setup || busy) return
    if (digits.length !== 6) {
      setError('Enter the 6-digit code your authenticator shows.')
      return
    }
    setBusy(true)
    setError(null)
    const supabase = requireSupabase()
    try {
      const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId: setup.factorId })
      if (chErr) throw chErr
      const { error: vErr } = await supabase.auth.mfa.verify({
        factorId: setup.factorId,
        challengeId: ch.id,
        code: digits,
      })
      if (vErr) throw vErr
      clearPending()
      await refresh()
    } catch (err) {
      setError(messageOf(err))
      setCode('')
      codeRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  async function copyKey() {
    if (!setup) return
    try {
      await navigator.clipboard.writeText(setup.secret)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      // No clipboard access: the key is shown below, selectable with one tap.
    }
  }

  const appButtons = setup && (
    <AppPicker setup={setup} email={email} touch={touch} copied={copied} onCopy={() => void copyKey()} />
  )

  const qrCode = setup ? (
    <div className="auth-qr">
      <img src={setup.qr} alt="Authenticator QR code" />
    </div>
  ) : (
    <div className="auth-qr">
      <div className="auth-qr-wait">{error ? '—' : 'Loading…'}</div>
    </div>
  )

  return (
    <form
      className="auth-form"
      onSubmit={(e) => {
        e.preventDefault()
        void verify(code)
      }}
    >
      <h2 className="auth-h">Set up your authenticator</h2>
      <p className="auth-lead">
        {touch
          ? 'Add The Tables to the authenticator app on this phone, then come back here and enter the 6-digit code it shows.'
          : 'Scan the code with the authenticator app on your phone, then enter the 6-digit code it shows.'}{' '}
        You'll use a fresh code each time you log in.
      </p>

      {renewed && (
        <div className="auth-notice">
          That setup timed out, so here's a new key. If you already added The Tables to your app,
          delete that entry and add this one.
        </div>
      )}

      <div className="auth-step">
        <span className="auth-step-n">1</span>
        <div className="auth-step-body">
          <b className="auth-step-title">{touch ? 'Add it to your authenticator' : 'Scan with your authenticator'}</b>
          {touch ? (
            <>
              {setup ? appButtons : <div className="auth-hint">Preparing your key…</div>}
              <details className="auth-more">
                <summary>Setting up on a different device? Show the QR code</summary>
                {qrCode}
              </details>
            </>
          ) : (
            <>
              {qrCode}
              {setup && (
                <details className="auth-more">
                  <summary>Authenticator on this computer? Open it or copy the key</summary>
                  {appButtons}
                </details>
              )}
            </>
          )}
        </div>
      </div>

      <div className="auth-step">
        <span className="auth-step-n">2</span>
        <div className="auth-step-body">
          <b className="auth-step-title">Enter the code it shows</b>
          <CodeField
            value={code}
            onChange={setCode}
            onComplete={(d) => void verify(d)}
            disabled={busy || !setup}
            inputRef={codeRef}
          />
        </div>
      </div>

      {error && <div className="auth-error">{error}</div>}
      <button className="auth-submit" disabled={busy || !setup || code.length !== 6} type="submit">
        {busy ? 'Verifying…' : 'Verify and enter'}
      </button>
      <button
        type="button"
        className="auth-link"
        onClick={() => {
          clearPending()
          void signOut()
        }}
      >
        Cancel and sign out
      </button>
    </form>
  )
}

// ---------------------------------------------------------------- code challenge

function Challenge() {
  const { refresh, signOut } = useAuth()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const codeRef = useRef<HTMLInputElement>(null)

  useFocusOnReturn(codeRef, code)

  async function submit(digits: string) {
    if (busy) return
    if (digits.length !== 6) {
      setError('Enter the 6-digit code your authenticator shows.')
      return
    }
    setBusy(true)
    setError(null)
    const supabase = requireSupabase()
    try {
      const { data: factors, error: fErr } = await supabase.auth.mfa.listFactors()
      if (fErr) throw fErr
      const totp = (factors?.totp ?? []).find((f) => f.status === 'verified')
      if (!totp) throw new Error('No authenticator on file. Sign out and set one up.')
      const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId: totp.id })
      if (chErr) throw chErr
      const { error: vErr } = await supabase.auth.mfa.verify({
        factorId: totp.id,
        challengeId: ch.id,
        code: digits,
      })
      if (vErr) throw vErr
      await refresh()
    } catch (err) {
      setError(messageOf(err))
      setCode('')
      codeRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="auth-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit(code)
      }}
    >
      <h2 className="auth-h">Enter your code</h2>
      <p className="auth-lead">
        Open your authenticator app, copy the 6-digit code for The Tables, and paste it here — it
        goes in by itself.
      </p>
      <CodeField
        value={code}
        onChange={setCode}
        onComplete={(d) => void submit(d)}
        disabled={busy}
        autoFocus
        inputRef={codeRef}
      />
      {error && <div className="auth-error">{error}</div>}
      <button className="auth-submit" disabled={busy || code.length !== 6} type="submit">
        {busy ? 'Checking…' : 'Enter'}
      </button>
      <button type="button" className="auth-link" onClick={() => void signOut()}>
        Sign out
      </button>
    </form>
  )
}

// ---------------------------------------------------------------- util

function messageOf(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) return String((err as { message: unknown }).message)
  return 'Something went wrong. Try again.'
}
