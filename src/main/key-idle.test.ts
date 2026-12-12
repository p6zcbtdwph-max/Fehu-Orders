// Handels-Schlüssel nach x Tagen ohne Benutzung automatisch löschen
import { describe, it, expect, vi } from 'vitest'
vi.mock('electron', async () => (await import('./test-electron')).electronMock)
import { call } from './test-electron'
import * as store from './store'
import { DAY_MS, idleDeadline, isIdleDays, isIdleExpired } from '../shared/key-roles'

const TRADE = { key: 'T'.repeat(56), secret: Buffer.alloc(64, 2).toString('base64') }
const READ = { key: 'R'.repeat(56), secret: Buffer.alloc(64, 1).toString('base64') }
const { checkTradeKeyIdle } = await import('./index')

describe('Frist-Rechnung', () => {
  it('ist aus bei 0 Tagen oder ohne bekannte Benutzung', () => {
    expect(idleDeadline(1000, 0)).toBeNull()
    expect(idleDeadline(undefined, 7)).toBeNull()
    expect(isIdleExpired(undefined, 7, Date.now())).toBe(false)
  })
  it('läuft genau nach den eingestellten Tagen ab', () => {
    expect(isIdleExpired(0, 7, 7 * DAY_MS - 1)).toBe(false)
    expect(isIdleExpired(0, 7, 7 * DAY_MS)).toBe(true)
  })
  it('nimmt nur ganze Tage von 0 bis 365', () => {
    expect(isIdleDays(7)).toBe(true)
    expect(isIdleDays(-1)).toBe(false)
    expect(isIdleDays(1.5)).toBe(false)
    expect(isIdleDays('7')).toBe(false)
    expect(isIdleDays(366)).toBe(false)
  })
})

describe('Automatisch löschen', () => {
  it('löscht nichts, solange der Timer aus ist', async () => {
    store.saveCredentials(TRADE, 'kraken', 'trade')
    store.touchActivity(0, true)
    expect(checkTradeKeyIdle(100 * DAY_MS)).toEqual([])
    expect(store.loadCredentials('kraken', 'trade')).not.toBeNull()
  })

  it('Einschalten speichert die Tage und zählt als Benutzung', async () => {
    await call('settings:save', { tradeKeyIdleDays: 7 })
    expect(store.getSettings().tradeKeyIdleDays).toBe(7)
    expect(store.getActivity().lastActivityAt).toBeGreaterThan(Date.now() - 60_000)
  })

  it('löscht nach 7 Tagen nur den Handels-Schlüssel, der Nur-Lese-Schlüssel bleibt', async () => {
    store.saveCredentials(TRADE, 'kraken', 'trade')
    store.saveCredentials(READ, 'kraken', 'read')
    store.saveCredentials({ ...TRADE }, 'bitvavo', 'trade', { memoryOnly: true })
    const now = Date.UTC(2026, 11, 1)
    store.touchActivity(now, true)
    expect(checkTradeKeyIdle(now + 6 * DAY_MS)).toEqual([])
    expect(store.loadCredentials('kraken', 'trade')).not.toBeNull()
    expect(checkTradeKeyIdle(now + 7 * DAY_MS)).toEqual(['kraken', 'bitvavo'])
    expect(store.loadCredentials('kraken', 'trade')).toBeNull()
    expect(store.loadCredentials('bitvavo', 'trade')).toBeNull()
    expect(store.loadCredentials('kraken', 'read')).not.toBeNull()
    expect(store.getActivity().tradeKeyIdleClearedAt).toBe(now + 7 * DAY_MS)
    expect(store.getLog().some((l) => l.action === 'key-clear' && /automatisch|automatically/.test(l.message ?? ''))).toBe(true)
    // nichts mehr da: kein zweiter Eintrag
    expect(checkTradeKeyIdle(now + 8 * DAY_MS)).toEqual([])
  })

  it('zeigt die Einstellung im Schlüssel-Status', async () => {
    const s = await call('key:status')
    expect(s.value.tradeKeyIdleDays).toBe(7)
    expect(typeof s.value.lastActivityAt).toBe('number')
  })

  it('lehnt ungültige Tage ab', async () => {
    const r = await call('settings:save', { tradeKeyIdleDays: -3 })
    expect(r.ok).toBe(false)
    expect(store.getSettings().tradeKeyIdleDays).toBe(7)
    await call('settings:save', { tradeKeyIdleDays: 0 })
    expect(store.getSettings().tradeKeyIdleDays).toBe(0)
  })
})
