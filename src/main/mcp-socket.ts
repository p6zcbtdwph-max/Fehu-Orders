// Schnittstelle für Claude Desktop (MCP) nach dem Fehu-MCP-Standard, Vorbild ist der Fehu Lifemanager.
// Die Werkzeuge und ihre Sicherungen stehen in mcp-tools.ts.
//
// Die App öffnet einen Unix-Socket im eigenen Datenordner (Rechte 600: nur dieser Benutzer darf ihn
// öffnen, kein Netzwerk, kein Port). Der kleine Vermittler resources/mcp/orders-mcp.cjs spricht MCP mit
// Claude Desktop und reicht jede Anfrage hierher weiter. So laufen alle Werkzeuge über die Logik der App
// mit denselben Prüfungen wie in der Oberfläche, und kein zweiter Prozess fasst die Dateien an.
//
// Protokoll: eine JSON-Zeile pro Anfrage, eine JSON-Zeile pro Antwort.
//   { id, methode: 'hallo' | 'werkzeuge' | 'aufrufen', name?, eingabe? }
//   { id, ok: true, ergebnis } oder { id, ok: false, fehler }
import net from 'node:net'
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

export const MCP_SOCKET_NAME = 'mcp.sock'
/** Versionsnummer des Socket-Protokolls, damit der Vermittler alte Apps erkennt. */
export const MCP_PROTOKOLL = 1
/** Größte Anfrage in Bytes; alles darüber ist kein sinnvoller Werkzeugaufruf. */
const MAX_ZEILE = 1_000_000

export function mcpSocketPath(userData: string): string {
  return join(userData, MCP_SOCKET_NAME)
}

export interface McpAnfrage {
  id?: unknown
  methode?: unknown
  name?: unknown
  eingabe?: unknown
}

/** Was der Socket von den Werkzeugen braucht (siehe erstelleMcpTools) */
export interface McpToolsZugang {
  listMcpTools: () => unknown[]
  aufrufen: (name: string, eingabe: unknown) => Promise<unknown>
  schreiben: boolean
}

export async function handleMcpRequest(anfrage: McpAnfrage, appVersion: string, tools: McpToolsZugang): Promise<Record<string, unknown>> {
  const id = anfrage?.id ?? null
  try {
    switch (anfrage?.methode) {
      case 'hallo':
        return { id, ok: true, ergebnis: { app: 'Fehu Orders', version: appVersion, protokoll: MCP_PROTOKOLL, schreiben: tools.schreiben } }
      case 'werkzeuge':
        return { id, ok: true, ergebnis: tools.listMcpTools() }
      case 'aufrufen':
        if (typeof anfrage.name !== 'string') throw new Error('Tool name missing')
        return { id, ok: true, ergebnis: (await tools.aufrufen(anfrage.name, anfrage.eingabe)) ?? null }
      default:
        throw new Error(`Unknown method: ${String(anfrage?.methode)}`)
    }
  } catch (err) {
    return { id, ok: false, fehler: err instanceof Error ? err.message : String(err) }
  }
}

/** Liest JSON-Zeilen von einem Socket und beantwortet jede einzeln. */
export function bedieneVerbindung(socket: net.Socket, antworte: (anfrage: McpAnfrage) => Promise<Record<string, unknown>>): void {
  let puffer = ''
  // Anfragen einer Verbindung nacheinander, Antworten in derselben Reihenfolge
  let kette: Promise<void> = Promise.resolve()
  socket.setEncoding('utf8')
  socket.on('data', (stueck: string) => {
    puffer += stueck
    if (puffer.length > MAX_ZEILE && !puffer.includes('\n')) {
      socket.end(JSON.stringify({ id: null, ok: false, fehler: 'Request too large' }) + '\n')
      puffer = ''
      return
    }
    let nl: number
    while ((nl = puffer.indexOf('\n')) >= 0) {
      const zeile = puffer.slice(0, nl).trim()
      puffer = puffer.slice(nl + 1)
      if (!zeile) continue
      kette = kette.then(async () => {
        let antwort: Record<string, unknown>
        try {
          antwort = await antworte(JSON.parse(zeile) as McpAnfrage)
        } catch {
          antwort = { id: null, ok: false, fehler: 'Invalid JSON' }
        }
        if (!socket.destroyed) socket.write(JSON.stringify(antwort) + '\n')
      })
    }
  })
  socket.on('error', () => socket.destroy())
}

/** Läuft unter dem Pfad schon ein Server (z. B. eine zweite App-Instanz)? */
function socketAntwortet(pfad: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(pfad)
    probe.once('connect', () => { probe.destroy(); resolve(true) })
    probe.once('error', () => resolve(false))
  })
}

/** Entfernt eine liegengebliebene Socket-Datei, aber nie eine normale Datei. */
function entferneAltenSocket(pfad: string): void {
  try {
    if (lstatSync(pfad).isSocket()) unlinkSync(pfad)
  } catch { /* gibt es nicht */ }
}

/**
 * Öffnet den Socket. Gibt null zurück, wenn schon eine andere Instanz ihn anbietet oder unter dem Namen
 * eine normale Datei liegt (die wird nie gelöscht). Die App läuft in beiden Fällen ganz normal weiter.
 */
export async function startMcpSocket(opts: {
  userData: string
  appVersion: string
  onQuit: (fn: () => void) => void
  tools: McpToolsZugang
}): Promise<net.Server | null> {
  if (process.platform === 'win32') return null
  const pfad = mcpSocketPath(opts.userData)
  if (await socketAntwortet(pfad)) {
    console.warn('MCP: Socket ist schon belegt, diese Instanz bietet keinen an')
    return null
  }
  entferneAltenSocket(pfad)
  const server = net.createServer((socket) => {
    bedieneVerbindung(socket, (anfrage) => handleMcpRequest(anfrage, opts.appVersion, opts.tools))
  })
  // Schon beim Anlegen nur für diesen Benutzer (umask), danach noch einmal ausdrücklich 600
  const alteMaske = process.umask(0o177)
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(pfad, () => { server.off('error', reject); resolve() })
    })
  } catch (err) {
    console.warn('MCP: Socket lässt sich nicht öffnen', (err as Error).message)
    return null
  } finally {
    process.umask(alteMaske)
  }
  server.on('error', (err) => console.error('MCP-Socket', err))
  try { chmodSync(pfad, 0o600) } catch (err) { console.error('MCP-Socket chmod', err) }
  opts.onQuit(() => {
    server.close()
    entferneAltenSocket(pfad)
  })
  return server
}
