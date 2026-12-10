// Setting up an authenticator on the same phone it lives on.
//
// The hard part of same-device setup isn't the QR code (we offer a tap-to-open
// link and a copy button instead). It's the app switch. You leave the browser
// for the authenticator, add the key, come back — and mobile Safari has often
// reloaded the tab while it was in the background. If the page then enrols a
// fresh factor, the key you just added belongs to a factor that no longer
// matters and the code it shows will never verify.
//
// So the setup in progress is kept here and resumed on reload. It lives in
// sessionStorage — it survives the tab reload but not the tab — expires after
// half an hour, and is cleared the moment the code verifies or setup is
// cancelled, so the secret isn't left lying around.

export interface PendingEnroll {
  userId: string
  factorId: string
  secret: string
  /** The otpauth:// link an authenticator app opens directly. */
  uri: string
  /** The QR code as a data: URL, for setting up from a second device. */
  qr: string
  /** When it was created, ms since epoch. */
  at: number
}

/** The slice of the Storage API this needs, so tests can hand in a fake. */
export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const KEY = 'tables.mfa.pending'
export const PENDING_TTL_MS = 30 * 60 * 1000

function sessionStore(): KeyValueStore | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    // Storage can throw outright in private modes or with site data blocked.
    return null
  }
}

/** The setup in progress for this user, if there is a fresh one. */
export function loadPending(
  userId: string,
  now = Date.now(),
  store: KeyValueStore | null = sessionStore(),
): PendingEnroll | null {
  if (!store) return null
  try {
    const raw = store.getItem(KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as Partial<PendingEnroll>
    const complete =
      typeof p.userId === 'string' &&
      typeof p.factorId === 'string' &&
      typeof p.secret === 'string' &&
      typeof p.uri === 'string' &&
      typeof p.qr === 'string' &&
      typeof p.at === 'number'
    if (!complete || p.userId !== userId || now - (p.at as number) > PENDING_TTL_MS) {
      store.removeItem(KEY)
      return null
    }
    return p as PendingEnroll
  } catch {
    return null
  }
}

export function savePending(p: PendingEnroll, store: KeyValueStore | null = sessionStore()): void {
  try {
    store?.setItem(KEY, JSON.stringify(p))
  } catch {
    // No storage: setup still works, it just can't survive a reload.
  }
}

export function clearPending(store: KeyValueStore | null = sessionStore()): void {
  try {
    store?.removeItem(KEY)
  } catch {
    // Nothing to clear.
  }
}

/** A setup key in groups of four, the way authenticator apps print it, so it can
 *  be read and checked by eye. Apps accept it with or without the spaces. */
export function groupKey(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ')
}

/** The digits of a one-time code, however it arrived: typed, pasted as "123 456",
 *  or copied with a label around it. At most six. */
export function codeDigits(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6)
}
