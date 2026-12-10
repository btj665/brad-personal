import { describe, expect, it } from 'vitest'

import {
  accountFromUri,
  appsFor,
  base32Decode,
  detectPlatform,
  googleMigrationUri,
  openLinkFor,
} from './authenticatorApps'

/** A tiny protobuf reader — just enough to take Google's import link apart again
 *  and prove every field went in where Google Authenticator will look for it. */
function readProto(buf: Uint8Array): Map<number, Array<number | Uint8Array>> {
  const out = new Map<number, Array<number | Uint8Array>>()
  let i = 0
  const varint = () => {
    let shift = 0
    let v = 0
    for (;;) {
      const b = buf[i++]
      v |= (b & 0x7f) << shift
      if (!(b & 0x80)) return v >>> 0
      shift += 7
    }
  }
  while (i < buf.length) {
    const key = varint()
    const field = key >>> 3
    const wire = key & 7
    let val: number | Uint8Array
    if (wire === 0) val = varint()
    else if (wire === 2) {
      const len = varint()
      val = buf.slice(i, i + len)
      i += len
    } else throw new Error(`unexpected wire type ${wire}`)
    out.set(field, [...(out.get(field) ?? []), val])
  }
  return out
}

const text = (b: number | Uint8Array | undefined) => new TextDecoder().decode(b as Uint8Array)

describe('base32 setup keys', () => {
  it('decodes the RFC 4648 / Google Authenticator test key', () => {
    // "JBSWY3DPEHPK3PXP" is the textbook example: "Hello!" then 0xDEADBEEF.
    expect(Array.from(base32Decode('JBSWY3DPEHPK3PXP'))).toEqual([
      0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef,
    ])
  })

  it('ignores spaces, padding and case', () => {
    expect(base32Decode('jbsw y3dp ehpk 3pxp==')).toEqual(base32Decode('JBSWY3DPEHPK3PXP'))
  })
})

describe('the Google Authenticator import link', () => {
  const uri = googleMigrationUri('JBSWY3DPEHPK3PXP', 'player@example.com', 'The Tables', 7)

  it('is an otpauth-migration link, which Apple Passwords does not claim', () => {
    expect(uri.startsWith('otpauth-migration://offline?data=')).toBe(true)
  })

  it('carries exactly one TOTP account with the right key, name and issuer', () => {
    const data = decodeURIComponent(uri.split('data=')[1])
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const payload = readProto(bytes)

    expect(payload.get(1)).toHaveLength(1) // one account
    expect(payload.get(2)).toEqual([1]) // version
    expect(payload.get(3)).toEqual([1]) // batch size
    expect(payload.get(5)).toEqual([7]) // batch id

    const account = readProto(payload.get(1)![0] as Uint8Array)
    expect(Array.from(account.get(1)![0] as Uint8Array)).toEqual(Array.from(base32Decode('JBSWY3DPEHPK3PXP')))
    expect(text(account.get(2)![0])).toBe('player@example.com')
    expect(text(account.get(3)![0])).toBe('The Tables')
    expect(account.get(4)).toEqual([1]) // SHA1 — what Supabase uses
    expect(account.get(5)).toEqual([1]) // six digits
    expect(account.get(6)).toEqual([2]) // TOTP
  })

  it('handles a full-length Supabase key', () => {
    const key = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' // 32 chars = 20 bytes
    const data = decodeURIComponent(googleMigrationUri(key, 'a@b.c', 'The Tables').split('data=')[1])
    const payload = readProto(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
    const account = readProto(payload.get(1)![0] as Uint8Array)
    expect((account.get(1)![0] as Uint8Array).length).toBe(20)
  })
})

describe('choosing the app and the link', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15'
  const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
  const PIXEL = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131 Mobile'

  it('recognises iPhone, iPad (posing as a Mac) and Android', () => {
    expect(detectPlatform(IPHONE, 5)).toBe('ios')
    expect(detectPlatform(IPAD, 5)).toBe('ios')
    expect(detectPlatform(IPAD, 0)).toBe('other') // a real Mac
    expect(detectPlatform(PIXEL, 5)).toBe('android')
  })

  it('only offers iPhone Passwords on Apple devices', () => {
    expect(appsFor('ios').map((a) => a.id)).toContain('passwords')
    expect(appsFor('android').map((a) => a.id)).not.toContain('passwords')
  })

  const setup = {
    uri: 'otpauth://totp/The%20Tables:player%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=The%20Tables',
    secret: 'JBSWY3DPEHPK3PXP',
    account: 'player@example.com',
    issuer: 'The Tables',
  }

  it('sends Google Authenticator users on iPhone through Google’s own import link', () => {
    expect(openLinkFor('google', 'ios', setup)).toMatch(/^otpauth-migration:/)
    expect(openLinkFor('google', 'android', setup)).toBe(setup.uri) // Android shows a chooser
    expect(openLinkFor('passwords', 'ios', setup)).toBe(setup.uri)
  })

  it('falls back to the plain link rather than failing on a key it cannot decode', () => {
    expect(openLinkFor('google', 'ios', { ...setup, secret: 'NOT-BASE32!' })).toBe(setup.uri)
  })

  it('has no link for apps that need the key pasted in', () => {
    expect(openLinkFor('microsoft', 'ios', setup)).toBeNull()
    expect(openLinkFor('onepassword', 'ios', setup)).toBeNull()
    expect(openLinkFor('authy', 'android', setup)).toBeNull()
  })

  it('reads the account name out of an otpauth link', () => {
    expect(accountFromUri(setup.uri)).toBe('player@example.com')
    expect(accountFromUri('otpauth://totp/player%40example.com?secret=X')).toBe('player@example.com')
    expect(accountFromUri('not a url')).toBe('')
  })
})
