// Die Werkzeugliste, die der Vermittler ohne laufende App an Claude Desktop gibt, muss genau der Liste der App
// entsprechen. Neu schreiben: MCP_LISTE_SCHREIBEN=1 npx vitest run src/main/mcp-liste.test.ts
import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { erstelleMcpTools, type OrdersLesen, type OrdersSchreiben } from './mcp-tools'

const DATEI = resolve(__dirname, '../../resources/mcp/orders-werkzeuge.json')

describe('Laufzeit-Markierung für den Launcher', () => {
  it('mcp-laufzeit.txt verlangt den Node vom Mac (runAsNode-Sperre bleibt aus)', () => {
    expect(readFileSync(resolve(__dirname, '../../resources/mcp/mcp-laufzeit.txt'), 'utf8').trim()).toBe('node')
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'))
    expect(pkg.build.electronFuses.runAsNode).toBe(false)
  })

  it('erkennt einen Start als MCP-Server mit der App als Programm', async () => {
    const { istFalscherMcpStart } = await import('./mcp-falscher-start')
    expect(istFalscherMcpStart(['/Applications/Fehu Orders.app/Contents/MacOS/Fehu Orders', '/Applications/Fehu Orders.app/Contents/Resources/mcp/orders-mcp.cjs'])).toBe(true)
    expect(istFalscherMcpStart(['/Applications/Fehu Orders.app/Contents/MacOS/Fehu Orders', '--hintergrund'])).toBe(false)
    expect(istFalscherMcpStart(['/Applications/Fehu Orders.app/Contents/MacOS/Fehu Orders'])).toBe(false)
  })
})

describe('mitgelieferte Werkzeugliste', () => {
  it('entspricht der Liste der App', () => {
    const liste = erstelleMcpTools({} as OrdersLesen, {} as OrdersSchreiben).listMcpTools()
    const text = JSON.stringify(liste, null, 2) + '\n'
    if (process.env.MCP_LISTE_SCHREIBEN === '1') writeFileSync(DATEI, text)
    expect(readFileSync(DATEI, 'utf8'), 'resources/mcp/orders-werkzeuge.json ist veraltet: MCP_LISTE_SCHREIBEN=1 npx vitest run src/main/mcp-liste.test.ts').toBe(text)
  })
})
