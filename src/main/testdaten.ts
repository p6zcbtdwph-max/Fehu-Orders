// Test-Daten-Schalter wie in den anderen Fehu-Apps (Family Office, Karrieremanager).
// FEHU_TEST_DATEN=<Ordner> startet die App mit einem eigenen Datenordner. Dann gilt:
// - userData (Pläne, Entwürfe, Einstellungen, Protokoll, Schlüsseldateien, Chromium-Daten) liegt im Testordner,
// - der macOS-Schlüsselbund wird nie gefragt: safeStorage ist durch einen Testtresor ersetzt, der nur
//   eigene Testdateien lesen kann (eine echte, verschlüsselte Schlüsseldatei bleibt unlesbar),
// - Chromium bekommt `--use-mock-keychain`, damit auch Cookies & Co. den Schlüsselbund nicht anfassen,
// - die App sendet keine Orders, auch keinen Probelauf (traderFor in index.ts).
// Dieses Modul muss als erstes im Hauptprozess geladen werden, vor allem, was den Datenordner liest.
import { app, safeStorage } from 'electron'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

/** Testordner aus FEHU_TEST_DATEN, sonst null */
export function testOrdner(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.FEHU_TEST_DATEN?.trim()
  return v ? resolve(v) : null
}

/** Läuft die App gerade als Testlauf? */
export const testlauf = (): boolean => testOrdner() !== null

/** Lenkt den Datenordner um. Gibt den Testordner zurück oder null, wenn kein Testlauf. */
export function testdatenEinrichten(env: NodeJS.ProcessEnv = process.env): string | null {
  const ordner = testOrdner(env)
  if (!ordner) return null
  mkdirSync(ordner, { recursive: true })
  app.setPath('userData', ordner)
  app.setPath('sessionData', ordner)
  app.commandLine.appendSwitch('use-mock-keychain')
  return ordner
}

const KENNUNG = 'FEHU-TESTDATEN:'

/** Ersatz für safeStorage im Testlauf: kein Schlüsselbund, liest nur Dateien mit eigener Kennung */
export const testTresor = {
  isEncryptionAvailable: (): boolean => true,
  encryptString: (s: string): Buffer => Buffer.from(KENNUNG + Buffer.from(s, 'utf8').toString('base64')),
  decryptString: (b: Buffer): string => {
    const t = b.toString('utf8')
    if (!t.startsWith(KENNUNG)) throw new Error('Keine Testdatei')
    return Buffer.from(t.slice(KENNUNG.length), 'base64').toString('utf8')
  },
}

/** Verschlüsselung für Schlüssel und IP-Adressen: echt über den Schlüsselbund, im Testlauf der Testtresor */
export const tresor = (): Pick<typeof safeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'> =>
  testlauf() ? testTresor : safeStorage

// Beim Laden sofort umlenken, bevor ein anderes Modul den Datenordner benutzt
testdatenEinrichten()
