// The gate: sign up, log in, and the authenticator step.
//
// Which panel shows is driven by the auth status, not by local navigation, so a
// refresh mid-flow lands you back on the right step: signedOut shows login/signup,
// needsMfa shows the authenticator (enrol it the first time, enter a code after).

import { useEffect, useRef, useState } from 'react'

import { requireSupabase } from '../supa/client'
import { useAuth } from './AuthProvider'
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

function Enroll() {
  const { refresh, signOut, userId } = useAuth()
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
    <div className="auth-app">
      <a className={touch ? 'auth-submit auth-app-open' : 'auth-secondary auth-app-open'} href={setup.uri}>
        Open in authenticator app
      </a>
      <button type="button" className="auth-secondary" onClick={() => void copyKey()}>
        {copied ? 'Copied ✓ — paste it into your app' : 'Copy setup key'}
      </button>
      <code className="auth-key" aria-label="Setup key">
        {groupKey(setup.secret)}
      </code>
      <p className="auth-hint">
        “Open” hands the key straight to Google or Microsoft Authenticator, 1Password or iPhone
        Passwords. If nothing opens, copy the key and pick <i>Enter a setup key</i> in your app.
      </p>
    </div>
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
