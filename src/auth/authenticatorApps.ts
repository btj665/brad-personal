// Which authenticator app to hand the key to.
//
// A web page can't choose the app that opens an otpauth:// link — the phone does.
// On iOS that's Apple Passwords, whatever else is installed. So instead of one
// "open" button we ask which app the player uses and give each the best route:
//
//   iPhone Passwords   the otpauth:// link, with steps through its add-code sheet.
//   Google Authenticator   Google's own account-import link (otpauth-migration://),
//                      which Apple Passwords doesn't claim, so it lands in Google
//                      Authenticator directly. Android gets the plain link, which
//                      shows the system's app chooser.
//   Microsoft, 1Password, Authy   no reliable link exists — copy the key, with
//                      the exact menu path in that app.

export type AuthAppId = 'passwords' | 'google' | 'microsoft' | 'onepassword' | 'authy' | 'other'
export type Platform = 'ios' | 'android' | 'other'

export interface AuthApp {
  id: AuthAppId
  name: string
}

const ALL: AuthApp[] = [
  { id: 'passwords', name: 'iPhone Passwords' },
  { id: 'google', name: 'Google Authenticator' },
  { id: 'microsoft', name: 'Microsoft Authenticator' },
  { id: 'onepassword', name: '1Password' },
  { id: 'authy', name: 'Authy' },
  { id: 'other', name: 'Another app' },
]

/** iPhone, iPad (which reports itself as a Mac with a touchscreen), or Android. */
export function detectPlatform(
  ua = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  touchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
): Platform {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Macintosh/i.test(ua) && touchPoints > 1) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'other'
}

/** The apps worth offering here: Apple Passwords only exists on Apple devices. */
export function appsFor(platform: Platform): AuthApp[] {
  return platform === 'ios' ? ALL : ALL.filter((a) => a.id !== 'passwords')
}

const APP_KEY = 'tables.mfa.app'

/** The app picked last time, else the platform's natural default. */
export function preferredApp(platform: Platform): AuthAppId {
  try {
    const saved = globalThis.localStorage?.getItem(APP_KEY) as AuthAppId | null
    if (saved && appsFor(platform).some((a) => a.id === saved)) return saved
  } catch {
    // Storage blocked: fall through to the default.
  }
  return platform === 'ios' ? 'passwords' : 'other'
}

export function rememberApp(id: AuthAppId): void {
  try {
    globalThis.localStorage?.setItem(APP_KEY, id)
  } catch {
    // Not remembered next time; no harm done.
  }
}

/** The link that opens a specific app with the key loaded, or null when the app
 *  has no link we can rely on and the key has to be copied in. */
export function openLinkFor(
  app: AuthAppId,
  platform: Platform,
  setup: { uri: string; secret: string; account: string; issuer: string },
): string | null {
  switch (app) {
    case 'passwords':
    case 'other':
      return setup.uri
    case 'google':
      if (platform !== 'ios') return setup.uri
      try {
        return googleMigrationUri(setup.secret, setup.account, setup.issuer)
      } catch {
        // A key that won't decode must never take the setup screen down with it;
        // the plain link still works, it just may land in Apple Passwords.
        return setup.uri
      }
    default:
      return null
  }
}

/** The account name inside an otpauth:// link (the part after "Issuer:"). */
export function accountFromUri(uri: string): string {
  try {
    const label = decodeURIComponent(new URL(uri).pathname.replace(/^\/+/, '').replace(/^totp\//, ''))
    return label.includes(':') ? label.slice(label.indexOf(':') + 1).trim() : label
  } catch {
    return ''
  }
}

// ---------------------------------------------------------------- google import

/** RFC 4648 base32, as TOTP keys are written. Spaces, padding and case ignored. */
export function base32Decode(input: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const clean = input.toUpperCase().replace(/[\s=]/g, '')
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const ch of clean) {
    const v = alphabet.indexOf(ch)
    if (v < 0) throw new Error(`not base32: ${ch}`)
    value = (value << 5) | v
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((value >>> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

function varint(n: number): number[] {
  const out: number[] = []
  let v = n >>> 0
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  out.push(v)
  return out
}
const tag = (field: number, wire: number) => varint((field << 3) | wire)
const bytesField = (field: number, bytes: ArrayLike<number>) => [
  ...tag(field, 2),
  ...varint(bytes.length),
  ...Array.from(bytes),
]
const intField = (field: number, value: number) => [...tag(field, 0), ...varint(value)]

/** Google Authenticator's account-transfer link: a MigrationPayload protobuf
 *  holding one TOTP account (SHA1, 6 digits, the 30-second default — exactly what
 *  Supabase issues), base64'd into otpauth-migration://offline?data=…. It's the
 *  same thing Google Authenticator's own "Transfer accounts" QR code contains. */
export function googleMigrationUri(secret: string, account: string, issuer: string, batchId = 1): string {
  const utf8 = (s: string) => new TextEncoder().encode(s)
  const params = [
    ...bytesField(1, base32Decode(secret)), // secret
    ...bytesField(2, utf8(account)), //         name
    ...bytesField(3, utf8(issuer)), //          issuer
    ...intField(4, 1), //                       algorithm: SHA1
    ...intField(5, 1), //                       digits: SIX
    ...intField(6, 2), //                       type: TOTP
  ]
  const payload = [
    ...bytesField(1, params), // otp_parameters
    ...intField(2, 1), //        version
    ...intField(3, 1), //        batch_size
    ...intField(4, 0), //        batch_index
    ...intField(5, batchId), //  batch_id
  ]
  const b64 = btoa(String.fromCharCode(...payload))
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`
}
