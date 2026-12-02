import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mitEintrag, ohneEintrag, verbinden, konfigDatei, nodePfad, EINTRAG_NAME, VERMITTLER } from './claude-verbinden.mjs'

const APP = '/Applications/Fehu Orders.app'
const NODE = '/opt/homebrew/bin/node'

/** Eigenes Zuhause mit installierter App (im Build-Ordner, wie der Launcher sie baut) */
function zuhause({ app = true, vermittler = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'fo-home-'))
  const appPfad = join(home, 'Documents', 'KI', 'Fehu Orders', 'dist', 'mac-arm64', 'Fehu Orders.app')
  if (app) mkdirSync(join(appPfad, 'Contents', 'Resources', 'mcp'), { recursive: true })
  if (app && vermittler) writeFileSync(join(appPfad, VERMITTLER), '')
  // Nur Orte im Test-Zuhause, nie eine echte App unter /Applications
  return { home, appPfad, datei: konfigDatei(home), orte: [join(home, 'Applications', 'Fehu Orders.app'), appPfad] }
}

describe('claude-verbinden', () => {
  it('trägt den Server mit dem Node vom Mac ein und lässt andere Einträge stehen', () => {
    const alt = { mcpServers: { anderer: { command: 'x' } }, globalShortcut: 'Cmd+K' }
    const neu = mitEintrag(alt, APP, NODE)
    expect(neu.mcpServers.anderer).toEqual({ command: 'x' })
    expect(neu.globalShortcut).toBe('Cmd+K')
    expect(neu.mcpServers[EINTRAG_NAME]).toEqual({ command: NODE, args: [`${APP}/Contents/Resources/mcp/orders-mcp.cjs`] })
    expect(EINTRAG_NAME).toBe('fehu-orders')
    expect(alt.mcpServers[EINTRAG_NAME]).toBeUndefined()
  })

  it('nimmt einen festen Node-Pfad, sonst den laufenden', () => {
    expect(nodePfad('/x/node', (p) => p === '/usr/local/bin/node')).toBe('/usr/local/bin/node')
    expect(nodePfad('/x/node', () => false)).toBe('/x/node')
  })

  it('trägt nur den eigenen Eintrag wieder aus', () => {
    const neu = ohneEintrag(mitEintrag({ mcpServers: { anderer: { command: 'x' } } }, APP, NODE))
    expect(neu.mcpServers).toEqual({ anderer: { command: 'x' } })
  })

  it('legt vorher eine Sicherung an, schreibt atomar und trägt mit --entfernen wieder aus', () => {
    const { home, appPfad, datei, orte } = zuhause()
    mkdirSync(join(datei, '..'), { recursive: true })
    const alt = JSON.stringify({ mcpServers: { 'fehu-lifemanager': { command: 'l' } } })
    writeFileSync(datei, alt)
    const r = verbinden({ home, orte, node: NODE, jetzt: new Date('2026-12-02T10:00:00Z') })
    expect(r.ok).toBe(true)
    expect(readFileSync(r.sicherung, 'utf8')).toBe(alt)
    const neu = JSON.parse(readFileSync(datei, 'utf8'))
    expect(neu.mcpServers['fehu-lifemanager']).toEqual({ command: 'l' })
    expect(neu.mcpServers[EINTRAG_NAME].args[0]).toBe(join(appPfad, VERMITTLER))
    expect(readdirSync(join(datei, '..')).some((n) => n.endsWith('.fehu-tmp'))).toBe(false)

    const weg = verbinden({ home, entfernen: true, jetzt: new Date('2026-12-02T11:00:00Z') })
    expect(weg.ok).toBe(true)
    expect(JSON.parse(readFileSync(datei, 'utf8')).mcpServers).toEqual({ 'fehu-lifemanager': { command: 'l' } })
  })

  it('ändert nichts bei kaputter Konfiguration, fehlender oder zu alter App', () => {
    const a = zuhause()
    mkdirSync(join(a.datei, '..'), { recursive: true })
    writeFileSync(a.datei, '{kaputt')
    expect(verbinden({ home: a.home, orte: a.orte, node: NODE }).ok).toBe(false)
    expect(readFileSync(a.datei, 'utf8')).toBe('{kaputt')

    const b = zuhause({ app: false })
    expect(verbinden({ home: b.home, orte: b.orte, node: NODE }).ok).toBe(false)
    expect(existsSync(b.datei)).toBe(false)

    const c = zuhause({ vermittler: false })
    const r = verbinden({ home: c.home, orte: c.orte, node: NODE })
    expect(r.ok).toBe(false)
    expect(r.meldungen[0]).toContain('zu alt')
  })

  it('nimmt die App mit Claude-Schnittstelle, auch wenn vorne noch eine alte Kopie liegt', () => {
    const { home, appPfad, datei, orte } = zuhause()
    mkdirSync(orte[0], { recursive: true }) // alte App ohne Vermittler
    expect(verbinden({ home, orte, node: NODE }).ok).toBe(true)
    expect(JSON.parse(readFileSync(datei, 'utf8')).mcpServers[EINTRAG_NAME].args[0]).toBe(join(appPfad, VERMITTLER))
  })
})
