#!/usr/bin/env node
// Vermittler zwischen Claude Desktop (MCP über stdin/stdout) und dem laufenden Fehu Orders
// (Unix-Socket im Datenordner der App, siehe src/main/mcp-socket.ts). Fehu-MCP-Standard wie im Lifemanager.
//
// Keine Abhängigkeiten. Läuft mit dem Node vom Mac (node <diese Datei>), nicht mit dem Node in der App:
// In Fehu Orders ist die Electron-Sperre runAsNode bewusst aus (Schutz der Börsen-Schlüssel im
// Schlüsselbund, Entscheidung 02.12.2026). ELECTRON_RUN_AS_NODE=1 mit der App ginge deshalb nicht.
// Fasst die Dateien der App nie selbst an.
//
// Läuft die App nicht, startet der Vermittler sie im Hintergrund (ohne Fenster) und wartet, bis sie
// bereit ist, aber nur für einen echten Werkzeug-Aufruf (tools/call). Die Werkzeugliste, nach der
// Claude Desktop bei jedem Start fragt, kommt dann aus orders-werkzeuge.json neben dieser Datei,
// ohne die App zu öffnen. Zwischen zwei Startversuchen liegen mindestens 5 Minuten.
'use strict'

const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const SERVER_NAME = 'fehu-orders'
const SERVER_VERSION = '2.0.0'
const BUNDLE_ID = 'com.fehufinance.orders'
const START_WARTEN_MS = 30000
const ANTWORT_WARTEN_MS = 30000
const STARTPAUSE_MS = 5 * 60 * 1000
const WERKZEUG_LISTE = path.join(__dirname, 'orders-werkzeuge.json')

function socketPfad(env = process.env) {
  return env.FEHU_ORDERS_SOCKET || path.join(os.homedir(), 'Library', 'Application Support', 'Fehu Orders', 'mcp.sock')
}

function log(...teile) {
  process.stderr.write(`[${SERVER_NAME}] ${teile.join(' ')}\n`)
}

/** Eine Anfrage an die App: verbinden, eine Zeile schicken, eine Zeile lesen. */
function frageApp(pfad, anfrage, wartenMs = ANTWORT_WARTEN_MS) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pfad)
    let puffer = ''
    let fertig = false
    const ende = (fn, wert) => {
      if (fertig) return
      fertig = true
      clearTimeout(uhr)
      socket.destroy()
      fn(wert)
    }
    const uhr = setTimeout(() => ende(reject, Object.assign(new Error('Die App antwortet nicht'), { code: 'ETIMEDOUT' })), wartenMs)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(JSON.stringify(anfrage) + '\n'))
    socket.on('data', (stueck) => {
      puffer += stueck
      const nl = puffer.indexOf('\n')
      if (nl < 0) return
      try {
        ende(resolve, JSON.parse(puffer.slice(0, nl)))
      } catch (err) {
        ende(reject, err)
      }
    })
    socket.on('error', (err) => ende(reject, err))
    socket.on('close', () => ende(reject, Object.assign(new Error('Verbindung zur App beendet'), { code: 'ECONNRESET' })))
  })
}

const NICHT_ERREICHBAR = new Set(['ENOENT', 'ECONNREFUSED'])

function warte(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/** Erstellt die Verbindung zur App, die bei Bedarf die App startet. */
function erstelleAppZugang(opts = {}) {
  const pfad = opts.socketPfad || socketPfad()
  const starteApp = opts.starteApp || (() => {
    if (process.platform !== 'darwin') return
    const kind = spawn('open', ['-g', '-b', BUNDLE_ID, '--args', '--hintergrund'], { stdio: 'ignore', detached: true })
    kind.on('error', (err) => log('App-Start fehlgeschlagen:', err.message))
    kind.unref()
  })
  const startWartenMs = opts.startWartenMs ?? START_WARTEN_MS
  const startpauseMs = opts.startpauseMs ?? STARTPAUSE_MS
  let letzterStart = -Infinity

  /** starten: false = nur fragen, wenn die App schon läuft (wirft sonst mit code NICHT_GESTARTET) */
  return async function anfrage(nachricht, { starten = true } = {}) {
    try {
      return await frageApp(pfad, nachricht)
    } catch (err) {
      if (!NICHT_ERREICHBAR.has(err && err.code)) throw err
      if (!starten) throw Object.assign(new Error('Fehu Orders läuft nicht'), { code: 'NICHT_GESTARTET' })
    }
    if (Date.now() - letzterStart >= startpauseMs) {
      letzterStart = Date.now()
      log('App läuft nicht, starte sie im Hintergrund (für einen Werkzeug-Aufruf)')
      starteApp()
    }
    const bis = Date.now() + startWartenMs
    let letzter
    while (Date.now() < bis) {
      await warte(400)
      try {
        return await frageApp(pfad, nachricht)
      } catch (err) {
        letzter = err
        if (!NICHT_ERREICHBAR.has(err && err.code)) throw err
      }
    }
    throw new Error(`Fehu Orders ist nicht erreichbar. Bitte die App öffnen und es noch einmal versuchen. (${letzter ? letzter.message : 'keine Antwort'})`)
  }
}

/** Werkzeugliste, die mit der App ausgeliefert wird (gleich der Liste der App, siehe mcp-liste.test.ts) */
function mitgelieferteListe(datei = WERKZEUG_LISTE) {
  return JSON.parse(require('node:fs').readFileSync(datei, 'utf8'))
}

/** Hinweise für Claude Desktop: lesen, ändern oder löschen. Alte Apps ohne art gelten als lesend. */
function annotationen(art) {
  if (art === 'delete') return { readOnlyHint: false, destructiveHint: true, idempotentHint: false }
  if (art === 'upsert') return { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  return { readOnlyHint: true }
}

const ANLEITUNG =
  'Zugriff auf Fehu Orders, die App für gestaffelte Krypto-Orders (Kraken, Bitvavo, Coinbase). Lesen: Pläne, ' +
  'Entwürfe, Vorlagen, Einstellungen, Protokoll, Haltefrist und live bei der Börse Guthaben, offene Orders, ' +
  'Plan-Status, Kurse und Portfolio. Schreiben geht nur bei Entwürfen und den Portfolio-Einstellungen: Claude kann ' +
  'Entwürfe anlegen, die eigenen, noch offenen Entwürfe ändern oder löschen und im Portfolio Soll-Aufteilung, ' +
  'Cash-Töpfe und eigene Einträge setzen. Die Entwürfe des Nutzers, Pläne, übrigen Einstellungen und ' +
  'Schlüssel sind tabu. Nichts davon sendet etwas an eine Börse; senden kann nur der Nutzer selbst in der App. ' +
  'Vor dem ersten Schreiben sichert die App die Daten. Löschen geht nur in zwei Schritten: Der erste Aufruf zeigt ' +
  'eine Vorschau und einen Bestätigungscode. Zeig die Vorschau dem Nutzer und lösche erst nach seinem ' +
  'ausdrücklichen Ja. Jede Änderung hat eine aufruf_id; orders_claude_rueckgaengig nimmt sie zurück. ' +
  'Beträge in Euro, Zeiten in UTC. Die Daten gehören dem Nutzer; erfinde nichts dazu und gib keine Anlageempfehlung.'

/** Beantwortet eine JSON-RPC-Nachricht von Claude. Gibt null zurück, wenn keine Antwort nötig ist. */
async function behandle(nachricht, anfrage) {
  const { id, method, params } = nachricht || {}
  const istAnfrage = id !== undefined && id !== null
  const antwort = (result) => ({ jsonrpc: '2.0', id, result })
  const fehler = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })

  switch (method) {
    case 'initialize':
      return antwort({
        protocolVersion: (params && params.protocolVersion) || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: ANLEITUNG
      })
    case 'ping':
      return antwort({})
    case 'tools/list': {
      try {
        // Läuft die App, kommt die Liste von ihr. Sonst die mitgelieferte, ohne die App zu starten.
        let liste
        try {
          const r = await anfrage({ id: 1, methode: 'werkzeuge' }, { starten: false })
          if (!r.ok) return fehler(-32603, r.fehler || 'Fehler in der App')
          liste = r.ergebnis
        } catch (err) {
          if (!err || err.code !== 'NICHT_GESTARTET') throw err
          liste = mitgelieferteListe()
        }
        const tools = liste.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: annotationen(t.art)
        }))
        return antwort({ tools })
      } catch (err) {
        return fehler(-32603, err.message)
      }
    }
    case 'tools/call': {
      const name = params && params.name
      try {
        const r = await anfrage({ id: 1, methode: 'aufrufen', name, eingabe: (params && params.arguments) || {} })
        if (!r.ok) return antwort({ content: [{ type: 'text', text: r.fehler || 'Fehler in der App' }], isError: true })
        return antwort({ content: [{ type: 'text', text: JSON.stringify(r.ergebnis) }] })
      } catch (err) {
        return antwort({ content: [{ type: 'text', text: err.message }], isError: true })
      }
    }
    default:
      if (!istAnfrage) return null // Benachrichtigungen wie notifications/initialized
      return fehler(-32601, `Unbekannte Methode: ${method}`)
  }
}

function main() {
  const anfrage = erstelleAppZugang()
  let puffer = ''
  let offen = 0
  let eingabeZu = false
  const vielleichtEnde = () => { if (eingabeZu && offen === 0) process.exit(0) }
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (stueck) => {
    puffer += stueck
    let nl
    while ((nl = puffer.indexOf('\n')) >= 0) {
      const zeile = puffer.slice(0, nl).trim()
      puffer = puffer.slice(nl + 1)
      if (!zeile) continue
      let nachricht
      try {
        nachricht = JSON.parse(zeile)
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Ungültiges JSON' } }) + '\n')
        continue
      }
      offen++
      behandle(nachricht, anfrage).then((a) => {
        if (a) process.stdout.write(JSON.stringify(a) + '\n')
      }, (err) => log('Fehler:', err && err.message)).finally(() => { offen--; vielleichtEnde() })
    }
  })
  process.stdin.on('end', () => { eingabeZu = true; vielleichtEnde() })
  log('bereit, Socket:', socketPfad())
}

module.exports = { behandle, erstelleAppZugang, frageApp, socketPfad, mitgelieferteListe }

if (require.main === module) main()
