import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ANZEIGEGROESSEN, anzeigegroesseLesen, anzeigegroesseSchreiben, naechsteAnzeigegroesse } from './anzeige'

describe('Anzeigegröße (Menü „Darstellung“)', () => {
  it('⌘+ / ⌘− gehen in den vier Stufen und bleiben an den Enden stehen', () => {
    expect(ANZEIGEGROESSEN).toEqual([0.9, 1, 1.1, 1.2])
    expect(naechsteAnzeigegroesse(1, 1)).toBe(1.1)
    expect(naechsteAnzeigegroesse(1.1, 1)).toBe(1.2)
    expect(naechsteAnzeigegroesse(1.2, 1)).toBe(1.2)
    expect(naechsteAnzeigegroesse(1, -1)).toBe(0.9)
    expect(naechsteAnzeigegroesse(0.9, -1)).toBe(0.9)
  })
  it('wird in userData gespeichert und beim Start wieder gelesen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fehu-anzeige-'))
    expect(anzeigegroesseLesen(dir)).toBeNull()
    anzeigegroesseSchreiben(dir, 1.1)
    expect(JSON.parse(readFileSync(join(dir, 'anzeigegroesse.json'), 'utf8'))).toEqual({ faktor: 1.1 })
    expect(anzeigegroesseLesen(dir)).toBe(1.1)
  })
  it('kaputte oder fremde Werte gelten als nicht gespeichert', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fehu-anzeige-'))
    writeFileSync(join(dir, 'anzeigegroesse.json'), JSON.stringify({ faktor: 3 }))
    expect(anzeigegroesseLesen(dir)).toBeNull()
    writeFileSync(join(dir, 'anzeigegroesse.json'), '{kaputt')
    expect(anzeigegroesseLesen(dir)).toBeNull()
  })
})
