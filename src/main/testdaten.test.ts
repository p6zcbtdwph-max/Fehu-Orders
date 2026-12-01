import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Eigene Electron-Attrappe: zählt, was umgelenkt wird, und schlägt Alarm, sobald der Schlüsselbund gefragt wird
const m = vi.hoisted(() => {
  const paths: Record<string, string> = {}
  const keychain = vi.fn(() => { throw new Error('Schlüsselbund im Testlauf gefragt') })
  return {
    paths,
    keychain,
    switches: [] as string[],
    electron: {
      app: {
        getPath: (n: string) => paths[n] ?? '/echter/ordner/fehu-orders',
        setPath: (n: string, p: string) => { paths[n] = p },
        commandLine: { appendSwitch: (s: string) => m.switches.push(s) },
        whenReady: () => new Promise(() => {}),
        on: () => {},
      },
      safeStorage: { isEncryptionAvailable: keychain, encryptString: keychain, decryptString: keychain },
    },
  }
})
vi.mock('electron', () => m.electron)

let ordner = ''
beforeEach(() => {
  ordner = mkdtempSync(join(tmpdir(), 'fehu-testdaten-'))
  vi.stubEnv('FEHU_TEST_DATEN', ordner)
  for (const k of Object.keys(m.paths)) delete m.paths[k]
  m.switches.length = 0
  m.keychain.mockClear()
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(ordner, { recursive: true, force: true })
})

describe('Test-Daten-Schalter FEHU_TEST_DATEN', () => {
  it('lenkt userData schon beim Laden um und schaltet den Schlüsselbund ab', async () => {
    await import('./testdaten')
    expect(m.paths.userData).toBe(ordner)
    expect(m.paths.sessionData).toBe(ordner)
    expect(m.switches).toContain('use-mock-keychain')
  })

  it('ohne Variable bleibt alles, wie es ist', async () => {
    vi.stubEnv('FEHU_TEST_DATEN', '')
    const t = await import('./testdaten')
    expect(m.paths.userData).toBeUndefined()
    expect(t.testlauf()).toBe(false)
    expect(t.tresor()).toBe(m.electron.safeStorage)
  })

  it('Schlüssel landen im Testordner, ohne den Schlüsselbund zu fragen', async () => {
    const store = await import('./store')
    store.saveCredentials({ key: 'test-key', secret: 'test-secret' }, 'kraken', 'read')
    expect(existsSync(join(ordner, 'kraken-read-key.bin'))).toBe(true)
    expect(readFileSync(join(ordner, 'kraken-read-key.bin'), 'utf8')).toMatch(/^FEHU-TESTDATEN:/)
    expect(store.loadCredentials('kraken', 'read')).toEqual({ key: 'test-key', secret: 'test-secret' })
    expect(m.keychain).not.toHaveBeenCalled()
  })

  it('eine echte (mit dem Schlüsselbund verschlüsselte) Schlüsseldatei bleibt unlesbar', async () => {
    writeFileSync(join(ordner, 'kraken-key.bin'), Buffer.from([0x76, 0x31, 0x30, 0x01, 0x02, 0x03]))
    const store = await import('./store')
    expect(store.loadCredentials('kraken', 'trade')).toBeNull()
    expect(m.keychain).not.toHaveBeenCalled()
  })

  it('Einstellungen und Pläne gehen in den Testordner', async () => {
    const store = await import('./store')
    store.saveSettings({ maxPlanEur: 20 })
    expect(existsSync(join(ordner, 'settings.json'))).toBe(true)
  })
})
