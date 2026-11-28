// Anzeigegröße (Fehu Design): feste Schriftstufen, das ganze Fenster wird über den Zoom-Faktor
// größer oder kleiner (90 / 100 / 110 / 120 %). Gespeichert in userData/anzeigegroesse.json,
// wie im Karrieremanager. Menü „Darstellung“ und Einstellungen › Anzeige nutzen dieselbe Datei.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const ANZEIGEGROESSEN = [0.9, 1, 1.1, 1.2] as const
export type Anzeigegroesse = (typeof ANZEIGEGROESSEN)[number]

export const istAnzeigegroesse = (v: unknown): v is Anzeigegroesse => (ANZEIGEGROESSEN as readonly unknown[]).includes(v)

const datei = (ordner: string) => join(ordner, 'anzeigegroesse.json')

/** Gespeicherte Stufe, null wenn noch nie gespeichert (oder Datei kaputt) */
export function anzeigegroesseLesen(ordner: string): Anzeigegroesse | null {
  try {
    const v = JSON.parse(readFileSync(datei(ordner), 'utf8')).faktor
    return istAnzeigegroesse(v) ? v : null
  } catch {
    return null
  }
}

export function anzeigegroesseSchreiben(ordner: string, faktor: Anzeigegroesse): void {
  const f = datei(ordner)
  writeFileSync(`${f}.tmp`, JSON.stringify({ faktor }))
  renameSync(`${f}.tmp`, f)
}

/** Nächste Stufe für ⌘+ (1) und ⌘− (−1); an den Enden bleibt sie stehen. */
export function naechsteAnzeigegroesse(jetzt: Anzeigegroesse, richtung: 1 | -1): Anzeigegroesse {
  const i = ANZEIGEGROESSEN.indexOf(jetzt)
  return ANZEIGEGROESSEN[Math.min(ANZEIGEGROESSEN.length - 1, Math.max(0, i + richtung))]
}
