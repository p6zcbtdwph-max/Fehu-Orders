// Claude Desktop (MCP), Stufe 2: Schreiben nur in Claudes eigenen Entwürfen, mit Sicherung, Protokoll,
// Rückgängig und Löschen nur mit gültigem Code.
import { describe, it, expect, vi } from 'vitest'
vi.mock('electron', async () => (await import('./test-electron')).electronMock)
import { dir } from './test-electron'
import * as store from './store'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BACKUP_ABSTAND_MS, BESTAETIGUNG_GUELTIG_MS, erstelleMcpTools, type OrdersLesen, type OrdersSchreiben } from './mcp-tools'
import type { DraftDto } from '../shared/ipc'

// Börsen-Attrappe: BTC/EUR steht bei 60.000 €
vi.stubGlobal('fetch', async (url: string) => {
  const ep = url.split('/').pop()!.split('?')[0]
  let result: any = {}
  if (ep === 'AssetPairs') result = { XXBTZEUR: { status: 'online', wsname: 'XBT/EUR', base: 'XXBT', quote: 'ZEUR', pair_decimals: 1, lot_decimals: 8, ordermin: '0.0001', costmin: '0.5' } }
  if (ep === 'Ticker') result = { XXBTZEUR: { c: ['60000.0', '1'] } }
  return { status: 200, text: async () => JSON.stringify({ error: [], result }) }
})
const { mcpWerkzeuge: mcp } = await import('./index')

const KAUF = { paar: 'BTC/EUR', seite: 'buy', preis_start: 58000, preis_ende: 50000, stufen: 5, betrag: 200, name: 'Rücksetzer', gruppe: 'Crash' }
const datei = (n: string) => join(dir, n)
const lesen = (n: string) => (existsSync(datei(n)) ? readFileSync(datei(n), 'utf8') : null)
const entwurf = (id: string) => store.getDrafts().find((d) => d.id === id)
const anlegen = async (extra: Record<string, unknown> = {}) => (await mcp.aufrufen('orders_entwurf_anlegen', { ...KAUF, ...extra })) as any

// Eigene Daten des Nutzers, die Claude nie anfassen darf
store.saveDraft({ id: 'meiner', name: 'Mein Entwurf', scenario: '', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', pairId: 'XXBTZEUR', pairName: 'BTC/EUR', side: 'buy', input: { side: 'buy', priceStart: 55000, priceEnd: 50000, steps: 3, total: 100, spacing: 'linear', curve: 'flat', ratio: 2 }, postOnly: true, status: 'draft' })
store.addPlan({ userref: 9, createdAt: '2026-12-01T00:00:00Z', pairId: 'XXBTZEUR', pairName: 'BTC/EUR', side: 'buy', input: {} as any, sent: 1, failed: 0, totalCost: 60 })
store.saveTemplate({ id: 't1', name: 'Vorlage', pairName: 'BTC/EUR', input: {} as any, postOnly: true })
store.saveSettings({ maxPlanEur: 123 })

describe('Entwurf anlegen', () => {
  it('legt einen Entwurf mit Kennzeichen von Claude an, vorher eine Sicherung, mit Protokoll und aufruf_id', async () => {
    const r = await anlegen()
    expect(r.angelegt).toBe(true)
    expect(r.aufruf_id).toMatch(/^mcp-/)
    expect(r.vorschau.stufen).toBe(5)
    const d = entwurf(r.entwurf.id)!
    expect(d).toMatchObject({ by: 'claude', status: 'draft', exchange: 'kraken', pairName: 'BTC/EUR', name: 'Rücksetzer', scenario: 'Crash', postOnly: true, alarm: true })
    // Sicherung: Kopie der JSON-Dateien, ohne Schlüssel
    const ordner = readdirSync(datei(store.CLAUDE_SICHERUNGEN))
    expect(ordner).toHaveLength(1)
    const kopie = readdirSync(join(datei(store.CLAUDE_SICHERUNGEN), ordner[0]))
    expect(kopie).toEqual(expect.arrayContaining(['drafts.json', 'plans.json', 'settings.json', 'templates.json']))
    expect(kopie.some((n) => n.endsWith('.bin'))).toBe(false)
    // Die Sicherung zeigt den Stand vor der Änderung
    expect(readFileSync(join(datei(store.CLAUDE_SICHERUNGEN), ordner[0], 'drafts.json'), 'utf8')).not.toContain(r.entwurf.id)
    expect(store.getClaudeAenderungen()[0]).toMatchObject({ aufruf_id: r.aufruf_id, entwurf_id: d.id, vorher: null })
    expect(store.getLog()[0]).toMatchObject({ action: 'claude', success: true })
  })

  it('prüft wie der Planer und gegen den Kurs, schreibt bei Fehlern nichts', async () => {
    const vorher = lesen('drafts.json')
    await expect(anlegen({ preis_start: 61000 })).rejects.toThrow('above the current price')
    await expect(anlegen({ seite: 'sell', preis_start: 59000, preis_ende: 65000, betrag: 0.01 })).rejects.toThrow('below the current price')
    await expect(anlegen({ preis_ende: 59000 })).rejects.toThrow('does not fit')
    await expect(anlegen({ stufen: 500 })).rejects.toThrow('does not fit')
    await expect(anlegen({ paar: 'FOO/EUR' })).rejects.toThrow('Unknown pair')
    await expect(anlegen({ boerse: 'binance' })).rejects.toThrow('Unknown exchange')
    await expect(anlegen({ verteilung: 'custom' })).rejects.toThrow('verteilung')
    expect(lesen('drafts.json')).toBe(vorher)
  })

  it('übernimmt nur bekannte Felder, kürzt Texte und lässt Steuerzeichen weg', async () => {
    const r = await anlegen({ name: `a\nb${'x'.repeat(300)}`, status: 'released', by: 'user', userref: 5, id: 'meiner', zones: [{}] })
    const d = entwurf(r.entwurf.id)!
    expect(d.id).not.toBe('meiner')
    expect(d.status).toBe('draft')
    expect(d.by).toBe('claude')
    expect(d.userref).toBeUndefined()
    expect(d.input.zones).toBeUndefined()
    expect(d.name.length).toBe(100)
    expect(d.name).not.toContain('\n')
    expect(entwurf('meiner')!.name).toBe('Mein Entwurf')
  })
})

describe('Nur Claudes eigene, offene Entwürfe', () => {
  it('ändert einen eigenen Entwurf, nur die genannten Felder', async () => {
    const { entwurf: e } = await anlegen()
    const r = (await mcp.aufrufen('orders_entwurf_aendern', { entwurf_id: e.id, betrag: 300, notiz: 'mehr' })) as any
    expect(r.geaendert).toBe(true)
    expect(entwurf(e.id)).toMatchObject({ name: 'Rücksetzer', note: 'mehr', input: { total: 300, priceStart: 58000 } })
  })

  it('lässt die Entwürfe des Nutzers und gesendete Entwürfe in Ruhe', async () => {
    const meiner = lesen('drafts.json')!.length
    await expect(mcp.aufrufen('orders_entwurf_aendern', { entwurf_id: 'meiner', betrag: 1 })).rejects.toThrow('belongs to the user')
    await expect(mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: 'meiner' })).rejects.toThrow('belongs to the user')
    const { entwurf: e } = await anlegen()
    store.markDraftReleased(e.id, 77)
    await expect(mcp.aufrufen('orders_entwurf_aendern', { entwurf_id: e.id, betrag: 1 })).rejects.toThrow('already sent')
    await expect(mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: e.id })).rejects.toThrow('already sent')
    expect(entwurf('meiner')!.input.total).toBe(100)
    expect(meiner).toBeGreaterThan(0)
  })

  it('ein im Planer neu gespeicherter Entwurf gehört dem Nutzer', async () => {
    const { entwurf: e } = await anlegen()
    const { by: _, ...ohne } = entwurf(e.id)!
    store.saveDraft(ohne as DraftDto)
    await expect(mcp.aufrufen('orders_entwurf_aendern', { entwurf_id: e.id, betrag: 1 })).rejects.toThrow('belongs to the user')
  })

  it('Pläne, Vorlagen, Einstellungen und Schlüssel ändern sich bei keinem Schreib-Werkzeug', async () => {
    store.saveCredentials({ key: 'k', secret: 's' }, 'kraken', 'read')
    const geschuetzt = ['plans.json', 'templates.json', 'settings.json', 'kraken-read-key.bin', 'home-ip.bin', 'fills.json'].map((n) => [n, lesen(n)])
    const { entwurf: e } = await anlegen()
    await mcp.aufrufen('orders_entwurf_aendern', { entwurf_id: e.id, stufen: 4 })
    const { bestaetigung } = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: e.id })) as any
    const weg = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: e.id, bestaetigung })) as any
    await mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: weg.aufruf_id })
    expect(['plans.json', 'templates.json', 'settings.json', 'kraken-read-key.bin', 'home-ip.bin', 'fills.json'].map((n) => [n, lesen(n)])).toEqual(geschuetzt)
  })
})

describe('Löschen nur mit gültigem Code', () => {
  it('erst Vorschau und Code, nichts gelöscht; falscher oder fremder Code löscht nicht; Code gilt nur einmal', async () => {
    const { entwurf: a } = await anlegen()
    const { entwurf: b } = await anlegen()
    const erst = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: a.id })) as any
    expect(erst).toMatchObject({ geloescht: false, bestaetigung_noetig: true, vorschau: { id: a.id } })
    expect(entwurf(a.id)).toBeDefined()

    const falsch = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: a.id, bestaetigung: 'ffffffff' })) as any
    expect(falsch.geloescht).toBe(false)
    expect(falsch.hinweis).toContain('invalid')
    // Code für a gilt nicht für b
    const fremd = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: b.id, bestaetigung: erst.bestaetigung })) as any
    expect(fremd.geloescht).toBe(false)
    expect(entwurf(b.id)).toBeDefined()

    const ok = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: a.id, bestaetigung: erst.bestaetigung })) as any
    expect(ok.geloescht).toBe(true)
    expect(entwurf(a.id)).toBeUndefined()
    // derselbe Code ein zweites Mal: wieder nur Vorschau
    await mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: ok.aufruf_id })
    const nochmal = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: a.id, bestaetigung: erst.bestaetigung })) as any
    expect(nochmal.geloescht).toBe(false)
    expect(entwurf(a.id)).toBeDefined()
  })
})

describe('Rückgängig', () => {
  it('nimmt Anlegen, Ändern und Löschen zurück, aber nur einmal', async () => {
    const neu = await anlegen()
    const id = neu.entwurf.id
    const geaendert = (await mcp.aufrufen('orders_entwurf_aendern', { entwurf_id: id, betrag: 999 })) as any
    await mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: geaendert.aufruf_id })
    expect(entwurf(id)!.input.total).toBe(200)
    await expect(mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: geaendert.aufruf_id })).rejects.toThrow('already undone')

    const { bestaetigung } = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: id })) as any
    const weg = (await mcp.aufrufen('orders_entwurf_loeschen', { entwurf_id: id, bestaetigung })) as any
    await mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: weg.aufruf_id })
    expect(entwurf(id)!.input.total).toBe(200)

    await mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: neu.aufruf_id })
    expect(entwurf(id)).toBeUndefined()
    const liste = (await mcp.aufrufen('orders_claude_aenderungen', { anzahl: 50 })) as any[]
    expect(liste.find((e) => e.aufruf_id === neu.aufruf_id).rueckgaengig_gemacht).toBe(true)
  })

  it('bricht ab, wenn der Entwurf seitdem bearbeitet oder gesendet wurde', async () => {
    const r1 = await anlegen()
    store.saveDraft({ ...entwurf(r1.entwurf.id)!, note: 'vom Nutzer' })
    await expect(mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: r1.aufruf_id })).rejects.toThrow('Nothing was undone')
    expect(entwurf(r1.entwurf.id)!.note).toBe('vom Nutzer')
    const r2 = await anlegen()
    store.markDraftReleased(r2.entwurf.id, 88)
    await expect(mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: r2.aufruf_id })).rejects.toThrow('Nothing was undone')
    expect(entwurf(r2.entwurf.id)!.status).toBe('released')
  })
})

describe('Portfolio-Einstellungen', () => {
  const setzen = (e: Record<string, unknown>) => mcp.aufrufen('orders_portfolio_einstellungen', e) as Promise<any>

  it('setzt Soll-Aufteilung, Cash-Töpfe und eigene Einträge, sonst ändert sich keine Einstellung', async () => {
    const vorher = store.getSettings()
    const r = await setzen({ ziele: { btc: 50, ETH: 20, cash: 30 }, cash_toepfe: [{ name: 'Tagesgeld', betrag: 5000, reserve: true }], eigene_eintraege: [{ ort: 'Ledger', coin: 'btc', menge: 0.1, stand: '2026-12-01' }], entwuerfe_mitzaehlen: false })
    expect(r.geaendert).toBe(true)
    expect(r.hinweis).toBeUndefined()
    const s = store.getSettings()
    expect(s.portfolioTargets).toEqual({ BTC: 50, ETH: 20, cash: 30 })
    expect(s.cashPots).toMatchObject([{ name: 'Tagesgeld', amount: 5000, reserve: true }])
    expect(s.manualHoldings).toMatchObject([{ place: 'Ledger', coin: 'BTC', amount: 0.1, at: '2026-12-01' }])
    expect(s.portfolioDrafts).toBe(false)
    const { portfolioTargets: _a, cashPots: _b, manualHoldings: _c, portfolioDrafts: _d, ...rest } = s
    const { portfolioTargets: _e, cashPots: _f, manualHoldings: _g, portfolioDrafts: _h, ...restVorher } = vorher
    expect(rest).toEqual(restVorher)
    expect(s.maxPlanEur).toBe(123)
    expect(store.getClaudeAenderungen()[0]).toMatchObject({ aufruf_id: r.aufruf_id, bereich: 'portfolio' })
  })

  it('andere Einstellungen gehen nicht, ungültige Werte ändern nichts', async () => {
    const vorher = lesen('settings.json')
    await expect(setzen({ ziele: { BTC: 10 }, maxPlanEur: 100000 })).rejects.toThrow('Not allowed: maxPlanEur')
    await expect(setzen({ tradeKeyMode: 'keep' })).rejects.toThrow('Not allowed')
    await expect(setzen({ ziele: { 'BTC!': 50 } })).rejects.toThrow('nothing was changed')
    await expect(setzen({ ziele: { BTC: 150 } })).rejects.toThrow('nothing was changed')
    await expect(setzen({ cash_toepfe: [{ name: 'X', betrag: -5 }] })).rejects.toThrow('nothing was changed')
    await expect(setzen({ eigene_eintraege: [{ ort: 'Y', coin: 'B T C', menge: 1 }] })).rejects.toThrow('nothing was changed')
    await expect(setzen({})).rejects.toThrow('Nothing to change')
    expect(lesen('settings.json')).toBe(vorher)
  })

  it('meldet, wenn die Ziele nicht 100 % ergeben, und lässt sich rückgängig machen', async () => {
    const vorher = store.portfolioStand()
    const r = await setzen({ ziele: { BTC: 60 } })
    expect(r.hinweis).toContain('60')
    await mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: r.aufruf_id })
    expect(store.portfolioStand()).toEqual(vorher)
  })

  it('Rückgängig bricht ab, wenn du die Einstellungen seitdem geändert hast', async () => {
    const r = await setzen({ ziele: { BTC: 70, cash: 30 } })
    store.saveSettings({ portfolioTargets: { BTC: 80, cash: 20 } })
    await expect(mcp.aufrufen('orders_claude_rueckgaengig', { aufruf_id: r.aufruf_id })).rejects.toThrow('Nothing was undone')
    expect(store.getSettings().portfolioTargets).toEqual({ BTC: 80, cash: 20 })
  })
})

// ── Sicherungs-Takt und Fehler mit nachgebildeter App (eigene Uhr) ──
function attrappe(opts: { sicherungScheitert?: boolean } = {}) {
  let uhr = 1_000_000
  let drafts: DraftDto[] = []
  const sicherungen: number[] = []
  const app = {
    settings: () => ({ minOrderEur: 10 }),
    activeExchange: () => 'kraken',
    drafts: () => JSON.parse(JSON.stringify(drafts)),
    pairs: async () => [{ id: 'XXBTZEUR', name: 'BTC/EUR', priceDecimals: 1, volumeDecimals: 8, orderMin: 0.0001, costMin: 0.5 }],
    lastPrices: async () => ({ XXBTZEUR: 60000 }),
  } as unknown as OrdersLesen
  let aenderungen: any[] = []
  const schreiben: OrdersSchreiben = {
    saveDraft: (d) => { drafts = [JSON.parse(JSON.stringify(d)), ...drafts.filter((x) => x.id !== d.id)] },
    deleteDraft: (id) => { drafts = drafts.filter((x) => x.id !== id) },
    savePortfolio: () => {},
    portfolioStand: () => ({ portfolioTargets: {}, cashPots: [], manualHoldings: [], portfolioDrafts: true }),
    addLog: () => {},
    sicherung: () => { if (opts.sicherungScheitert) throw new Error('Platte voll'); sicherungen.push(uhr) },
    aenderungen: () => aenderungen,
    addAenderung: (e) => { aenderungen = [JSON.parse(JSON.stringify(e)), ...aenderungen] },
    markRueckgaengig: () => {},
    geaendert: () => {},
  }
  const tools = erstelleMcpTools(app, schreiben, { now: () => uhr })
  return { tools, sicherungen, drafts: () => drafts, vor: (ms: number) => { uhr += ms } }
}

describe('Sicherung vor dem Schreiben', () => {
  it('vor dem ersten Schreiben, danach höchstens alle 30 Minuten', async () => {
    const a = attrappe()
    await a.tools.aufrufen('orders_entwurf_anlegen', KAUF)
    a.vor(10 * 60_000)
    await a.tools.aufrufen('orders_entwurf_anlegen', KAUF)
    a.vor(BACKUP_ABSTAND_MS - 10 * 60_000 - 1)
    await a.tools.aufrufen('orders_entwurf_anlegen', KAUF)
    expect(a.sicherungen).toHaveLength(1)
    a.vor(2)
    await a.tools.aufrufen('orders_entwurf_anlegen', KAUF)
    expect(a.sicherungen).toHaveLength(2)
  })

  it('kein Schreiben ohne Sicherung', async () => {
    const a = attrappe({ sicherungScheitert: true })
    await expect(a.tools.aufrufen('orders_entwurf_anlegen', KAUF)).rejects.toThrow('Backup failed, nothing was changed')
    expect(a.drafts()).toHaveLength(0)
  })

  it('im Lesemodus legt der Store keine Sicherung an', () => {
    expect(() => store.nurLesend(() => store.claudeSicherungAnlegen())).toThrow()
  })

  it('Lösch-Code verfällt nach 10 Minuten', async () => {
    const a = attrappe()
    const { entwurf: e } = (await a.tools.aufrufen('orders_entwurf_anlegen', KAUF)) as any
    const { bestaetigung } = (await a.tools.aufrufen('orders_entwurf_loeschen', { entwurf_id: e.id })) as any
    a.vor(BESTAETIGUNG_GUELTIG_MS + 1)
    const r = (await a.tools.aufrufen('orders_entwurf_loeschen', { entwurf_id: e.id, bestaetigung })) as any
    expect(r.geloescht).toBe(false)
    expect(a.drafts()).toHaveLength(1)
  })

  it('ohne Schreib-Zugang gibt es keine Schreib-Werkzeuge', async () => {
    const nurLesen = erstelleMcpTools({} as OrdersLesen)
    expect(nurLesen.listMcpTools().every((t) => t.art === 'read')).toBe(true)
    await expect(nurLesen.aufrufen('orders_entwurf_anlegen', KAUF)).rejects.toThrow('Unknown tool')
  })
})
