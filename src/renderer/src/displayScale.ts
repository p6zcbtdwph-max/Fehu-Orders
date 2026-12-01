// Anzeigegröße nach Fehu Design: feste Schriftstufen, größer oder kleiner nur über den
// Zoom-Faktor des Fensters (90 / 100 / 110 / 120 %).
// In Electron führt der Hauptprozess die Stufe (userData/anzeigegroesse.json, Menü „Darstellung“,
// ⌘+ / ⌘− / ⌘0). Im Browser (Demo, Tests) bleibt sie im localStorage und wirkt über CSS-zoom.
const KEY = 'fehu-anzeigegroesse'
export const DISPLAY_SCALES = [0.9, 1, 1.1, 1.2] as const
export type DisplayScale = (typeof DISPLAY_SCALES)[number]

export const isDisplayScale = (v: unknown): v is DisplayScale => (DISPLAY_SCALES as readonly unknown[]).includes(v)

export function readDisplayScale(): DisplayScale {
  try {
    const v = Number(localStorage.getItem(KEY))
    return isDisplayScale(v) ? v : 1
  } catch { return 1 }
}

export function applyDisplayScale(s: DisplayScale): void {
  try { s === 1 ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, String(s)) } catch { /* egal */ }
  if (window.fehuDisplay) window.fehuDisplay.setZoom(s)
  else document.documentElement.style.setProperty('zoom', String(s))
}

/**
 * Beim Start: im Browser die gespeicherte Stufe anwenden. In Electron stellt der Hauptprozess sie selbst
 * wieder her; nur wenn er noch keine kennt, wird die frühere Stufe aus dem localStorage einmal übernommen.
 */
export function initDisplayScale(): void {
  if (!window.fehuDisplay) return applyDisplayScale(readDisplayScale())
  const local = readDisplayScale()
  window.fehuDisplay.get().then((v) => { if (v === null && local !== 1) window.fehuDisplay?.setZoom(local) }).catch(() => {})
}

/** Hält einen Zustand (Segment in den Einstellungen) mit dem Menü „Darstellung“ und ⌘-Kürzeln synchron */
export function watchDisplayScale(cb: (s: DisplayScale) => void): () => void {
  const d = window.fehuDisplay
  if (!d) return () => {}
  d.get().then((v) => { if (isDisplayScale(v)) cb(v) }).catch(() => {})
  return d.onChange((v) => {
    if (!isDisplayScale(v)) return
    try { v === 1 ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, String(v)) } catch { /* egal */ }
    cb(v)
  })
}
