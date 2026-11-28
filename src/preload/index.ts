import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '../shared/ipc'

async function call(channel: string, ...args: unknown[]): Promise<any> {
  const r = await ipcRenderer.invoke(channel, ...args)
  if (!r.ok) throw new Error(r.error)
  return r.value
}

const api: Api = {
  keyStatus: () => call('key:status'),
  saveKey: (key, secret, opts) => call('key:save', key, secret, opts),
  verifyKey: (exchange, role) => call('key:verify', exchange, role),
  clearKey: (exchange, role) => call('key:clear', exchange, role),
  clearAllKeys: (opts) => call('key:clearAll', opts),
  lotEvents: () => call('tax:events'),
  pairs: () => call('pairs'),
  price: (pairId) => call('price', pairId),
  prices: (pairIds) => call('prices', pairIds),
  balances: () => call('balances'),
  openOrders: () => call('orders:open'),
  send: (req) => call('send', req),
  cancelPlan: (userref) => call('plan:cancel', userref),
  cancelOrder: (txid) => call('order:cancel', txid),
  cancelAll: () => call('orders:cancelAll'),
  systemStatus: () => call('system:status'),
  log: () => call('log'),
  backupExport: () => call('backup:export'),
  backupPick: () => call('backup:pick'),
  backupRestore: () => call('backup:restore'),
  plans: () => call('plans'),
  settings: () => call('settings'),
  saveSettings: (s) => call('settings:save', s),
  usdRate: () => call('usdRate'),
  sendRest: (userref, validate) => call('plan:rest', userref, validate),
  armZone: (userref, zone, validate, levels) => call('plan:zone', userref, zone, validate, levels),
  ohlc: (pairId, interval) => call('ohlc', pairId, interval),
  fees: (pairId) => call('fees', pairId),
  available: () => call('available'),
  templates: () => call('templates'),
  saveTemplate: (t) => call('template:save', t),
  deleteTemplate: (id) => call('template:delete', id),
  planStatus: () => call('plans:status'),
  portfolio: () => call('portfolio'),
  drafts: () => call('drafts'),
  saveDraft: (d) => call('draft:save', d),
  deleteDraft: (id) => call('draft:delete', id),
  homeIps: () => call('ip:list'),
  revealHomeIp: (index) => call('ip:reveal', index),
  copyHomeIp: (index) => call('ip:copy', index),
  addHomeIp: (ip, label) => call('ip:add', ip, label),
  deleteHomeIp: (index) => call('ip:delete', index),
  onFills: (cb) => {
    const h = () => cb()
    ipcRenderer.on('fills', h)
    return () => ipcRenderer.removeListener('fills', h)
  },
  onOpenPage: (cb) => {
    const h = (_e: unknown, page: string) => cb(page)
    ipcRenderer.on('open-page', h)
    return () => ipcRenderer.removeListener('open-page', h)
  },
}

contextBridge.exposeInMainWorld('api', api)

// Anzeigegröße (Fehu Design): vergrößert das ganze Fenster gleichmäßig über den Zoom-Faktor.
// Der Hauptprozess speichert sie (anzeigegroesse.json) und führt das Menü „Darstellung“ mit ⌘+ / ⌘− / ⌘0.
contextBridge.exposeInMainWorld('fehuDisplay', {
  setZoom: (factor: number) => { void call('anzeige:setzen', factor) },
  get: (): Promise<number | null> => call('anzeige:lesen'),
  onChange: (cb: (factor: number) => void) => {
    const h = (_e: unknown, factor: number) => cb(factor)
    ipcRenderer.on('anzeige:groesse', h)
    return () => ipcRenderer.removeListener('anzeige:groesse', h)
  },
})
