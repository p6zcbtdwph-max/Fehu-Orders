// Die Werkzeugliste, die der Vermittler ohne laufende App an Claude Desktop gibt, muss genau der Liste der App
// entsprechen. Neu schreiben: MCP_LISTE_SCHREIBEN=1 npx vitest run src/main/mcp-liste.test.ts
import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { erstelleMcpTools, type OrdersLesen, type OrdersSchreiben } from './mcp-tools'

const DATEI = resolve(__dirname, '../../resources/mcp/orders-werkzeuge.json')

describe('mitgelieferte Werkzeugliste', () => {
  it('entspricht der Liste der App', () => {
    const liste = erstelleMcpTools({} as OrdersLesen, {} as OrdersSchreiben).listMcpTools()
    const text = JSON.stringify(liste, null, 2) + '\n'
    if (process.env.MCP_LISTE_SCHREIBEN === '1') writeFileSync(DATEI, text)
    expect(readFileSync(DATEI, 'utf8'), 'resources/mcp/orders-werkzeuge.json ist veraltet: MCP_LISTE_SCHREIBEN=1 npx vitest run src/main/mcp-liste.test.ts').toBe(text)
  })
})
