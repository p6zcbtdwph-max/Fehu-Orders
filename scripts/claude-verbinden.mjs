// Trägt Fehu Orders als MCP-Server „fehu-orders“ in Claude Desktop ein (Fehu-MCP-Standard).
//
//   node scripts/claude-verbinden.mjs             eintragen (vorher Sicherung der alten Datei)
//   node scripts/claude-verbinden.mjs --entfernen  wieder austragen
//   oder per Doppelklick: scripts/claude-verbinden.command
//
// Andere Einträge in der Claude-Konfiguration bleiben unverändert. Vor jeder Änderung liegt eine Kopie als
// claude_desktop_config.vor-fehu-<Zeit>.json daneben. Geschrieben wird erst in eine Nachbardatei, dann
// umbenannt: Die Konfiguration ist nie halb geschrieben. Danach Claude Desktop neu starten.
//
// Anders als beim Lifemanager startet Claude den Vermittler mit dem Node vom Mac, nicht mit dem Node in
// der App: In Fehu Orders ist die Electron-Sperre runAsNode bewusst aus (Schutz der Börsen-Schlüssel).
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const EINTRAG_NAME = 'fehu-orders'
export const VERMITTLER = join('Contents', 'Resources', 'mcp', 'orders-mcp.cjs')

/** Orte wie im Fehu-Finance-Launcher (apps.json) */
export function appOrte(home = homedir()) {
  return [
    '/Applications/Fehu Orders.app',
    join(home, 'Applications', 'Fehu Orders.app'),
    join(home, 'Documents', 'KI', 'Fehu Orders', 'dist', 'mac-arm64', 'Fehu Orders.app'),
  ]
}

/** Ein fester Node-Pfad überlebt Node-Updates besser als der genaue Pfad einer Version */
export function nodePfad(execPath = process.execPath, gibtEs = existsSync) {
  for (const p of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) if (gibtEs(p)) return p
  return execPath
}

export function serverEintrag(appPfad, node) {
  return { command: node, args: [join(appPfad, VERMITTLER)] }
}

/** Gibt die neue Konfiguration zurück, ohne die alte zu verändern. */
export function mitEintrag(alt, appPfad, node) {
  const config = alt && typeof alt === 'object' && !Array.isArray(alt) ? { ...alt } : {}
  const server = config.mcpServers && typeof config.mcpServers === 'object' ? { ...config.mcpServers } : {}
  server[EINTRAG_NAME] = serverEintrag(appPfad, node)
  config.mcpServers = server
  return config
}

export function ohneEintrag(alt) {
  const config = alt && typeof alt === 'object' && !Array.isArray(alt) ? { ...alt } : {}
  if (config.mcpServers && typeof config.mcpServers === 'object') {
    const server = { ...config.mcpServers }
    delete server[EINTRAG_NAME]
    config.mcpServers = server
  }
  return config
}

export function konfigDatei(home = homedir()) {
  return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
}

/**
 * Trägt ein oder aus. Gibt { ok, meldungen, sicherung? } zurück, wirft nie.
 * opts: home, entfernen, node, jetzt, orte (für Tests)
 */
export function verbinden(opts = {}) {
  const home = opts.home ?? homedir()
  const datei = konfigDatei(home)
  const meldungen = []

  let alt = {}
  if (existsSync(datei)) {
    try {
      alt = JSON.parse(readFileSync(datei, 'utf8'))
    } catch {
      return { ok: false, meldungen: [`Die Claude-Konfiguration ist kein gültiges JSON, ich ändere nichts:\n  ${datei}`] }
    }
  }

  let neu
  if (opts.entfernen) {
    neu = ohneEintrag(alt)
  } else {
    // Die erste App mit Claude-Schnittstelle; liegt irgendwo noch eine alte Kopie, stört sie nicht
    const orte = opts.orte ?? appOrte(home)
    const app = orte.find((p) => existsSync(join(p, VERMITTLER)))
    if (!app) {
      const alt = orte.some((p) => existsSync(p))
      return { ok: false, meldungen: [alt
        ? 'Die installierte App ist zu alt (ohne Claude-Schnittstelle). Bitte erst über den Launcher aktualisieren.'
        : 'Fehu Orders.app nicht gefunden (/Applications, ~/Applications oder der Build-Ordner). Bitte erst über den Launcher installieren.'] }
    }
    neu = mitEintrag(alt, app, opts.node ?? nodePfad())
    meldungen.push(`App: ${app}`)
  }

  mkdirSync(dirname(datei), { recursive: true })
  let sicherung
  if (existsSync(datei)) {
    const zeit = (opts.jetzt ?? new Date()).toISOString().replace(/[:.]/g, '-')
    sicherung = join(dirname(datei), `claude_desktop_config.vor-fehu-${zeit}.json`)
    copyFileSync(datei, sicherung)
    meldungen.push(`Sicherung: ${sicherung}`)
  }
  const tmp = `${datei}.fehu-tmp`
  writeFileSync(tmp, JSON.stringify(neu, null, 2) + '\n', 'utf8')
  renameSync(tmp, datei)
  meldungen.push(opts.entfernen ? 'Fehu Orders aus Claude Desktop ausgetragen.' : 'Fehu Orders in Claude Desktop eingetragen.')
  meldungen.push('Jetzt Claude Desktop ganz beenden (⌘Q) und neu öffnen.')
  return { ok: true, meldungen, sicherung }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = verbinden({ entfernen: process.argv.includes('--entfernen') })
  for (const m of r.meldungen) (r.ok ? console.log : console.error)(m)
  process.exit(r.ok ? 0 : 1)
}
