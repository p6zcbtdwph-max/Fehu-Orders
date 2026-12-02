// Claude Desktop (MCP), Stufe 1: Socket und Vermittler zusammen, Lesen ohne Spuren, keine Schlüssel nach außen.
import { describe, it, expect, vi, afterAll } from 'vitest'
vi.mock('electron', async () => (await import('./test-electron')).electronMock)
import { call, dir } from './test-electron'
import * as store from './store'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type net from 'node:net'
import { handleMcpRequest, mcpSocketPath, startMcpSocket } from './mcp-socket'

// Kraken-Attrappe: ein Paar, ein Kurs, Guthaben, eine geschlossene Order zu Plan 1
vi.stubGlobal('fetch', async (url: string) => {
  const ep = url.split('/').pop()!.split('?')[0]
  let result: any = {}
  if (ep === 'AssetPairs') result = { XXBTZEUR: { status: 'online', wsname: 'XBT/EUR', base: 'XXBT', quote: 'ZEUR', pair_decimals: 1, lot_decimals: 8, ordermin: '0.0001' } }
  if (ep === 'Ticker') result = { XXBTZEUR: { c: ['60000.0', '1'] } }
  if (ep === 'Balance') result = { ZEUR: '1000', XXBT: '0.5' }
  if (ep === 'BalanceEx') result = { ZEUR: { balance: '1000', hold_trade: '100' } }
  if (ep === 'OpenOrders') result = { open: {} }
  if (ep === 'ClosedOrders') result = { closed: { 'OFILL-1': { status: 'closed', vol: '0.001', vol_exec: '0.001', cost: '60', fee: '0.1', price: '60000', descr: { type: 'buy', price: '60000' }, userref: 1, closetm: Date.now() / 1000 } }, count: 1 }
  return { status: 200, text: async () => JSON.stringify({ error: [], result }) }
})
const { mcpWerkzeuge } = await import('./index')

const require = createRequire(import.meta.url)
const VERMITTLER = resolve(__dirname, '../../resources/mcp/orders-mcp.cjs')
const vermittler = require(VERMITTLER)

const GEHEIM = { key: 'GEHEIMER-SCHLUESSEL-123', secret: 'GEHEIMES-SECRET-456' }
store.saveCredentials(GEHEIM, 'kraken', 'read')
store.saveHomeIps([{ ip: '203.0.113.77' }])
store.addPlan({ userref: 1, createdAt: new Date().toISOString(), pairId: 'XXBTZEUR', pairName: 'BTC/EUR', side: 'buy', input: {} as any, sent: 1, failed: 0, totalCost: 60, levels: [{ price: 60000, volume: 0.001 } as any], sentIndices: [0] })
store.saveDraft({ id: 'd1', name: 'Crash', scenario: 'Crash', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', pairId: 'XXBTZEUR', pairName: 'BTC/EUR', side: 'buy', input: {} as any, postOnly: true, status: 'draft' })

const servers: net.Server[] = []
afterAll(() => servers.forEach((s) => s.close()))

/** Eigener kurzer Ordner für Sockets (Pfadlänge von Unix-Sockets ist begrenzt) */
const sockOrdner = () => mkdtempSync(join(tmpdir(), 'fo-'))
async function starte(ordner = sockOrdner()) {
  const s = await startMcpSocket({ userData: ordner, appVersion: '9.9.9', onQuit: () => {}, tools: mcpWerkzeuge })
  if (s) servers.push(s)
  return { s, pfad: mcpSocketPath(ordner), ordner }
}

/** Alle Dateien im Datenordner mit Inhalt und Zeitstempel (ohne Unterordner) */
function stand(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const n of readdirSync(dir)) {
    const f = join(dir, n)
    const st = statSync(f)
    if (st.isFile()) out[n] = `${st.mtimeMs}:${readFileSync(f).toString('base64')}`
  }
  return out
}

const SCHREIBEN = ['orders_entwurf_anlegen', 'orders_entwurf_aendern', 'orders_entwurf_loeschen', 'orders_portfolio_einstellungen', 'orders_claude_aenderungen', 'orders_claude_rueckgaengig']

const ALLE_AUFRUFE: [string, Record<string, unknown>][] = [
  ['orders_ueberblick', {}],
  ['orders_einstellungen', {}],
  ['orders_plaene', { mit_stufen: true }],
  ['orders_plan_status', { boerse: 'kraken' }],
  ['orders_entwuerfe', { status: 'all' }],
  ['orders_vorlagen', {}],
  ['orders_protokoll', {}],
  ['orders_guthaben', { boerse: 'kraken' }],
  ['orders_offene_orders', { boerse: 'kraken' }],
  ['orders_kurse', { boerse: 'kraken', paare: ['BTC/EUR'] }],
  ['orders_portfolio', {}],
  ['orders_haltefrist', { boerse: 'kraken' }],
]

describe('Socket und Vermittler zusammen', () => {
  it('listet lesende Werkzeuge mit readOnlyHint und die Entwurfs-Werkzeuge mit passenden Hinweisen, alle mit Präfix orders_', async () => {
    const { pfad } = await starte()
    const anfrage = vermittler.erstelleAppZugang({ socketPfad: pfad, starteApp: () => { throw new Error('darf nicht starten') } })
    const r = await vermittler.behandle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, anfrage)
    const namen = r.result.tools.map((t: any) => t.name)
    expect(namen).toEqual([...ALLE_AUFRUFE.map(([n]) => n), ...SCHREIBEN])
    for (const t of r.result.tools) {
      expect(t.name.startsWith('orders_')).toBe(true)
      expect(t.inputSchema.type).toBe('object')
      if (t.name === 'orders_entwurf_loeschen') expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
      else if (SCHREIBEN.includes(t.name) && t.name !== 'orders_claude_aenderungen') expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
      else expect(t.annotations).toEqual({ readOnlyHint: true })
    }
    // Nichts zum Senden, Stornieren, für Pläne, Vorlagen, allgemeine Einstellungen oder Schlüssel (nur die Portfolio-Einstellungen)
    expect(namen.filter((n: string) => /send|storn|cancel|plan_|vorlage|einstell|schluessel|key/.test(n) && !ALLE_AUFRUFE.some(([a]) => a === n))).toEqual(['orders_portfolio_einstellungen'])
  })

  it('ruft ein Werkzeug über den Socket auf und meldet Fehler als isError', async () => {
    const { pfad } = await starte()
    const anfrage = vermittler.erstelleAppZugang({ socketPfad: pfad })
    const r = await vermittler.behandle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'orders_plaene', arguments: {} } }, anfrage)
    const daten = JSON.parse(r.result.content[0].text)
    expect(daten.total).toBe(1)
    expect(daten.plans[0]).toMatchObject({ userref: 1, exchange: 'kraken', levelCount: 1 })
    expect(daten.plans[0].levels).toBeUndefined()
    const f = await vermittler.behandle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'orders_senden', arguments: {} } }, anfrage)
    expect(f.result.isError).toBe(true)
    expect(f.result.content[0].text).toContain('Unknown tool')
  })

  it('spricht MCP über stdio als eigener Prozess', async () => {
    const { pfad } = await starte()
    const kind = spawn(process.execPath, [VERMITTLER], { env: { ...process.env, FEHU_ORDERS_SOCKET: pfad }, stdio: ['pipe', 'pipe', 'pipe'] })
    const zeilen: any[] = []
    let puffer = ''
    kind.stdout.setEncoding('utf8')
    kind.stdout.on('data', (s: string) => {
      puffer += s
      let nl: number
      while ((nl = puffer.indexOf('\n')) >= 0) { zeilen.push(JSON.parse(puffer.slice(0, nl))); puffer = puffer.slice(nl + 1) }
    })
    const senden = (m: object) => kind.stdin.write(JSON.stringify(m) + '\n')
    senden({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    senden({ jsonrpc: '2.0', method: 'notifications/initialized' })
    senden({ jsonrpc: '2.0', id: 2, method: 'ping' })
    senden({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    senden({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'orders_ueberblick', arguments: {} } })
    kind.stdin.end()
    const code = await new Promise((r) => kind.on('close', r))
    expect(code).toBe(0)
    const nachId = Object.fromEntries(zeilen.map((z) => [z.id, z]))
    expect(zeilen).toHaveLength(4) // die Benachrichtigung bekommt keine Antwort
    expect(nachId[1].result.serverInfo.name).toBe('fehu-orders')
    expect(nachId[2].result).toEqual({})
    expect(nachId[3].result.tools.length).toBe(ALLE_AUFRUFE.length + SCHREIBEN.length)
    expect(JSON.parse(nachId[4].result.content[0].text)).toMatchObject({ app: 'Fehu Orders', plans: { kraken: 1 } })
  })

  it('startet die App, wenn sie nicht läuft, und wartet auf sie', async () => {
    const ordner = sockOrdner()
    let starts = 0
    const anfrage = vermittler.erstelleAppZugang({
      socketPfad: mcpSocketPath(ordner),
      startWartenMs: 5000,
      starteApp: () => { starts++; setTimeout(() => starte(ordner), 600) },
    })
    const r = await anfrage({ id: 1, methode: 'hallo' })
    expect(r).toMatchObject({ ok: true, ergebnis: { app: 'Fehu Orders', schreiben: true } })
    expect(starts).toBe(1)
  })

  it('die Werkzeugliste startet die App nie, sie kommt dann mitgeliefert', async () => {
    let starts = 0
    const anfrage = vermittler.erstelleAppZugang({ socketPfad: mcpSocketPath(sockOrdner()), startWartenMs: 500, starteApp: () => { starts++ } })
    const r = await vermittler.behandle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, anfrage)
    expect(starts).toBe(0)
    expect(r.result.tools.map((t: any) => t.name)).toEqual(mcpWerkzeuge.listMcpTools().map((t) => t.name))
    expect(r.result.tools.find((t: any) => t.name === 'orders_entwurf_loeschen').annotations.destructiveHint).toBe(true)
  })

  it('ein Werkzeug-Aufruf startet die App höchstens einmal in 5 Minuten', async () => {
    let starts = 0
    const anfrage = vermittler.erstelleAppZugang({ socketPfad: mcpSocketPath(sockOrdner()), startWartenMs: 300, starteApp: () => { starts++ } })
    const aufruf = () => vermittler.behandle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'orders_ueberblick', arguments: {} } }, anfrage)
    expect((await aufruf()).result.isError).toBe(true)
    expect((await aufruf()).result.isError).toBe(true)
    expect(starts).toBe(1)
  })

  it('gibt nach der Wartezeit eine verständliche Meldung, wenn die App nicht kommt', async () => {
    const anfrage = vermittler.erstelleAppZugang({ socketPfad: mcpSocketPath(sockOrdner()), startWartenMs: 800, starteApp: () => {} })
    await expect(anfrage({ id: 1, methode: 'hallo' })).rejects.toThrow('Fehu Orders ist nicht erreichbar')
  })
})

describe('Socket-Regeln', () => {
  it('Socket hat Rechte 600', async () => {
    const { pfad } = await starte()
    expect(statSync(pfad).mode & 0o777).toBe(0o600)
  })

  it('eine zweite Instanz öffnet keinen eigenen Socket, wenn er schon belegt ist', async () => {
    const { ordner } = await starte()
    const zweite = await startMcpSocket({ userData: ordner, appVersion: '1', onQuit: () => {}, tools: mcpWerkzeuge })
    expect(zweite).toBeNull()
  })

  it('löscht nie eine normale Datei mit dem Namen mcp.sock', async () => {
    const ordner = sockOrdner()
    writeFileSync(mcpSocketPath(ordner), 'wichtig')
    const s = await startMcpSocket({ userData: ordner, appVersion: '1', onQuit: () => {}, tools: mcpWerkzeuge })
    expect(s).toBeNull()
    expect(readFileSync(mcpSocketPath(ordner), 'utf8')).toBe('wichtig')
  })

  it('räumt einen liegengebliebenen Socket weg und beantwortet hallo, werkzeuge und Unbekanntes', async () => {
    const ordner = sockOrdner()
    const erste = await starte(ordner)
    // wie nach einem Absturz: Server weg, Datei bleibt
    await new Promise((r) => (erste.s as net.Server).close(r))
    writeFileSync(join(ordner, 'leer'), '')
    const { s } = await starte(ordner)
    expect(s).not.toBeNull()
    expect(await handleMcpRequest({ id: 7, methode: 'hallo' }, '1.2.3', mcpWerkzeuge)).toMatchObject({ id: 7, ok: true, ergebnis: { version: '1.2.3', schreiben: true } })
    expect(await handleMcpRequest({ id: 8, methode: 'loeschen' }, '1', mcpWerkzeuge)).toMatchObject({ id: 8, ok: false })
  })
})

describe('Lesen hinterlässt nie Spuren', () => {
  it('alle Werkzeuge zusammen ändern keine Datei im Datenordner', async () => {
    const vorher = stand()
    for (const [name, eingabe] of ALLE_AUFRUFE) await mcpWerkzeuge.aufrufen(name, eingabe)
    expect(stand()).toEqual(vorher)
  })

  it('der Plan-Status über Claude schreibt das Ausführungsbuch nicht, über die Oberfläche schon', async () => {
    const r = (await mcpWerkzeuge.aufrufen('orders_plan_status', { boerse: 'kraken' })) as any
    expect(r.status[0]).toMatchObject({ userref: 1 })
    expect(existsSync(join(dir, 'fills.json'))).toBe(false)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 30_000) // Zwischenspeicher (20 s) umgehen
    await call('plans:status')
    vi.useRealTimers()
    expect(existsSync(join(dir, 'fills.json'))).toBe(true)
  })

  it('eine kaputte Datei wird beim Lesen weder umbenannt noch repariert', async () => {
    const f = join(dir, 'plans.json')
    const gut = readFileSync(f, 'utf8')
    writeFileSync(`${f}.bak`, gut)
    writeFileSync(f, '{kaputt')
    const vorher = stand()
    const r = (await mcpWerkzeuge.aufrufen('orders_plaene', {})) as any
    expect(r.total).toBe(1) // aus der Reserve gelesen
    expect(stand()).toEqual(vorher)
    expect(readdirSync(dir).some((n) => n.includes('defekt'))).toBe(false)
    writeFileSync(f, gut)
  })

  it('Schlüssel ändern ist im Lesemodus ein Fehler', () => {
    expect(() => store.nurLesend(() => store.saveCredentials({ key: 'x', secret: 'y' }, 'kraken', 'trade'))).toThrow()
    expect(() => store.nurLesend(() => store.clearAllCredentials())).toThrow()
    expect(store.loadCredentials('kraken', 'read')).toEqual(GEHEIM)
  })

  it('Aufrufe aus dem App-Fenster laufen während eines Lese-Aufrufs normal weiter', async () => {
    let freigabe!: () => void
    const warte = new Promise<void>((r) => (freigabe = r))
    const lesen = store.nurLesend(async () => {
      await warte
      store.addLog({ action: 'test', success: true, message: 'innen' })
    })
    store.addLog({ action: 'test', success: true, message: 'außen' })
    freigabe()
    await lesen
    const texte = store.getLog().map((e) => e.message)
    expect(texte[0]).toBe('außen')
    expect(texte).not.toContain('innen')
  })
})

describe('Keine Geheimnisse über MCP', () => {
  it('kein Werkzeug gibt Schlüssel, Secret oder eigene IP-Adresse heraus', async () => {
    for (const [name, eingabe] of ALLE_AUFRUFE) {
      const text = JSON.stringify(await mcpWerkzeuge.aufrufen(name, eingabe).catch((e: Error) => e.message))
      expect(text, name).not.toContain(GEHEIM.key)
      expect(text, name).not.toContain(GEHEIM.secret)
      expect(text, name).not.toContain('203.0.113.77')
    }
    const ueberblick = (await mcpWerkzeuge.aufrufen('orders_ueberblick', {})) as any
    expect(ueberblick.keys.kraken).toEqual({ read: true, trade: false, tradeTemporary: false })
  })

  it('prüft die Börse und lehnt Unbekanntes ab', async () => {
    await expect(mcpWerkzeuge.aufrufen('orders_guthaben', { boerse: 'binance' })).rejects.toThrow('Unknown exchange')
    const k = (await mcpWerkzeuge.aufrufen('orders_kurse', { paare: ['BTC/EUR', 'FOO/EUR'] })) as any
    expect(k).toMatchObject({ prices: { 'BTC/EUR': 60000 }, unknownPairs: ['FOO/EUR'] })
  })
})
