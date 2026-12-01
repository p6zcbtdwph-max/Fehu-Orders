import type { Api } from '../shared/ipc'

declare global {
  interface Window {
    api: Api
    /** Nur in Electron vorhanden, im Browser (Tests, Vorschau) fehlt es */
    fehuDisplay?: {
      /** Stufe setzen, der Hauptprozess speichert sie und meldet sie über onChange zurück */
      setZoom(factor: number): void
      /** Gespeicherte Stufe, null wenn noch nie gespeichert */
      get(): Promise<number | null>
      /** Meldet jede Änderung, auch über das Menü „Darstellung“ und ⌘+ / ⌘− / ⌘0 */
      onChange(cb: (factor: number) => void): () => void
    }
  }
}
