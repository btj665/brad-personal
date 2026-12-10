import { describe, expect, it } from 'vitest'

import {
  PENDING_TTL_MS,
  clearPending,
  codeDigits,
  groupKey,
  loadPending,
  savePending,
  type KeyValueStore,
  type PendingEnroll,
} from './pendingEnroll'

function memoryStore(): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

const SETUP: PendingEnroll = {
  userId: 'user-1',
  factorId: 'factor-1',
  secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  uri: 'otpauth://totp/The%20Tables:me@example.com?secret=JBSWY3DPEHPK3PXP&issuer=The%20Tables',
  qr: 'data:image/svg+xml;utf-8,<svg/>',
  at: 1_000_000,
}

describe('resuming an authenticator setup across the app switch', () => {
  it('hands back the same setup after a reload, for the same user', () => {
    const store = memoryStore()
    savePending(SETUP, store)
    expect(loadPending('user-1', SETUP.at + 60_000, store)).toEqual(SETUP)
  })

  it("won't hand one user's setup to another", () => {
    const store = memoryStore()
    savePending(SETUP, store)
    expect(loadPending('someone-else', SETUP.at, store)).toBeNull()
  })

  it('expires, and clears itself when it does', () => {
    const store = memoryStore()
    savePending(SETUP, store)
    expect(loadPending('user-1', SETUP.at + PENDING_TTL_MS - 1, store)).not.toBeNull()
    expect(loadPending('user-1', SETUP.at + PENDING_TTL_MS + 1, store)).toBeNull()
    expect(store.map.size).toBe(0)
  })

  it('is gone once cleared (verified or cancelled)', () => {
    const store = memoryStore()
    savePending(SETUP, store)
    clearPending(store)
    expect(loadPending('user-1', SETUP.at, store)).toBeNull()
  })

  it('shrugs off garbage and missing storage', () => {
    const store = memoryStore()
    store.setItem('tables.mfa.pending', '{not json')
    expect(loadPending('user-1', SETUP.at, store)).toBeNull()
    store.setItem('tables.mfa.pending', JSON.stringify({ userId: 'user-1' }))
    expect(loadPending('user-1', SETUP.at, store)).toBeNull()
    expect(loadPending('user-1', SETUP.at, null)).toBeNull()
    expect(() => savePending(SETUP, null)).not.toThrow()
  })
})

describe('reading keys and codes', () => {
  it('groups a setup key in fours, the way authenticator apps print it', () => {
    expect(groupKey('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP')
    expect(groupKey('ABCDEF')).toBe('ABCD EF')
    expect(groupKey('AB CD EF GH')).toBe('ABCD EFGH')
  })

  it('pulls the code out however it was pasted', () => {
    expect(codeDigits('123456')).toBe('123456')
    expect(codeDigits('123 456')).toBe('123456') // Google Authenticator's spacing
    expect(codeDigits(' 123-456\n')).toBe('123456')
    expect(codeDigits('Your code: 987654')).toBe('987654')
    expect(codeDigits('1234567')).toBe('123456') // never more than six
    expect(codeDigits('12a')).toBe('12')
  })
})
