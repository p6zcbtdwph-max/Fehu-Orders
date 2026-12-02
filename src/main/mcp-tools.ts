// Werkzeuge für Claude Desktop (MCP), Stufe 1: nur Lesen.
//
// Jedes Werkzeug ruft dieselben Funktionen auf wie die Oberfläche der App (index.ts reicht sie herein),
// mit denselben Prüfungen. Dazu kommen diese Sicherungen:
// 1. Lesen hinterlässt nie Spuren: Jeder Aufruf läuft in nurLesend() (store.ts). Was dabei sonst in eine
//    JSON-Datei geschrieben würde (z. B. das Ausführungsbuch), wird verworfen, wie ein Savepoint, der
//    immer zurückgerollt wird. Eine kaputte Datei wird beim Lesen nicht repariert oder umbenannt.
// 2. Schlüssel, Geheimnisse und die eigenen IP-Adressen gibt kein Werkzeug heraus, nur ob ein Schlüssel da ist.
// 3. Kein Werkzeug sendet, storniert oder ändert Orders an einer Börse.
//
// Werkzeugnamen beginnen mit orders_, damit sie sich mit anderen Fehu-Apps nicht beißen.
// Beschreibungen für die KI sind englisch wie beim Lifemanager.
import type { PairInfo } from './exchange'
import type { PlanRecord, Settings, Template } from './store'
import { nurLesend } from './store'
import type { DraftDto, LogEntry, PlanStatusDto } from '../shared/ipc'
import type { LotEvent } from '../shared/holding-period'
import type { PortfolioSource } from '../shared/portfolio'
import { EXCHANGE_IDS, exchangeOf, isExchangeId, type ExchangeId } from '../shared/exchanges'

export const MCP_PRAEFIX = 'orders_'

export type McpArt = 'read' | 'upsert' | 'delete'

export interface McpJsonSchema {
  type: 'object'
  properties: Record<string, Record<string, unknown>>
  required?: string[]
}

export interface McpWerkzeug {
  name: string
  description: string
  inputSchema: McpJsonSchema
  art: McpArt
}

/** Rollen der Schlüssel je Börse: nur ob einer da ist, nie der Schlüssel selbst */
export type SchluesselStand = Record<ExchangeId, { read: boolean; trade: boolean; tradeTemporary: boolean }>

/** Die Logik der App, über die die Werkzeuge lesen (in index.ts dieselben Funktionen wie für die Oberfläche) */
export interface OrdersLesen {
  appVersion: string
  settings: () => Settings
  activeExchange: () => ExchangeId
  keys: () => SchluesselStand
  plans: () => PlanRecord[]
  drafts: () => DraftDto[]
  templates: () => Template[]
  log: () => LogEntry[]
  taxEvents: (ex: ExchangeId) => LotEvent[]
  planStatus: (ex: ExchangeId) => Promise<PlanStatusDto[]>
  balances: (ex: ExchangeId) => Promise<Record<string, number>>
  available: (ex: ExchangeId) => Promise<Record<string, number>>
  openOrders: (ex: ExchangeId) => Promise<unknown[]>
  pairs: (ex: ExchangeId) => Promise<PairInfo[]>
  lastPrices: (ex: ExchangeId, pairIds: string[]) => Promise<Record<string, number>>
  portfolio: () => Promise<PortfolioSource[]>
}

type Eingabe = Record<string, unknown>

interface LeseWerkzeug {
  name: string
  description: string
  inputSchema: McpJsonSchema
  run: (input: Eingabe) => unknown
}

const BOERSE = { type: 'string', enum: [...EXCHANGE_IDS], description: 'Exchange id. Default: the exchange currently chosen in the app.' }
const ANZAHL = (std: number, max: number) => ({ type: 'integer', description: `How many entries, newest first. Default ${std}, max ${max}.` })

function anzahl(v: unknown, std: number, max: number): number {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) && n >= 1 ? Math.min(max, n) : std
}

function boerse(app: OrdersLesen, v: unknown): ExchangeId {
  if (v === undefined || v === null || v === '') return app.activeExchange()
  if (!isExchangeId(v)) throw new Error(`Unknown exchange: ${String(v)}. Use one of: ${EXCHANGE_IDS.join(', ')}`)
  return v
}

/** Optionaler Börsen-Filter für gespeicherte Pläne und Entwürfe (ohne Angabe: alle Börsen) */
function filterBoerse(v: unknown): ExchangeId | null {
  if (v === undefined || v === null || v === '') return null
  if (!isExchangeId(v)) throw new Error(`Unknown exchange: ${String(v)}. Use one of: ${EXCHANGE_IDS.join(', ')}`)
  return v
}

/** Plan ohne die lange Stufenliste, außer sie ist ausdrücklich gewünscht */
function planAusgabe(p: PlanRecord, mitStufen: boolean) {
  const { levels, sentIndices, ...rest } = p
  return {
    ...rest,
    exchange: exchangeOf(p),
    levelCount: levels?.length ?? null,
    sentLevelCount: sentIndices?.length ?? null,
    ...(mitStufen ? { levels: levels ?? [], sentIndices: sentIndices ?? [] } : {}),
  }
}

function leseWerkzeuge(app: OrdersLesen): LeseWerkzeug[] {
  return [
    {
      name: 'orders_ueberblick',
      description:
        'Overview of Fehu Orders: app version, the exchange chosen in the app, for each exchange whether a read-only and/or trading API key is stored (never the key itself), and how many plans, open drafts and templates exist. Start here.',
      inputSchema: { type: 'object', properties: {} },
      run: () => {
        const plans = app.plans()
        const drafts = app.drafts()
        return {
          app: 'Fehu Orders',
          version: app.appVersion,
          activeExchange: app.activeExchange(),
          keys: app.keys(),
          plans: Object.fromEntries(EXCHANGE_IDS.map((ex) => [ex, plans.filter((p) => exchangeOf(p) === ex).length])),
          openDrafts: Object.fromEntries(EXCHANGE_IDS.map((ex) => [ex, drafts.filter((d) => exchangeOf(d) === ex && d.status === 'draft').length])),
          templates: app.templates().length,
          note: 'Read-only access. These tools never send, cancel or change orders.',
        }
      },
    },
    {
      name: 'orders_einstellungen',
      description:
        'Settings of Fehu Orders: chosen exchange, cap per send (maxPlanEur), minimum order value, watchlist, number format, language, trading key mode, portfolio targets, cash pots, manual holdings and manually entered older purchases.',
      inputSchema: { type: 'object', properties: {} },
      run: () => app.settings(),
    },
    {
      name: 'orders_plaene',
      description:
        'Saved order plans (staggered limit orders that were sent to an exchange), newest first. Each plan has userref (plan number), pair, side, input of the ladder, sent/failed counts, total cost and cancelledAt if cancelled in the app. Use orders_plan_status for live fill progress.',
      inputSchema: {
        type: 'object',
        properties: {
          boerse: { ...BOERSE, description: 'Only plans of this exchange. Default: all exchanges.' },
          anzahl: ANZAHL(20, 500),
          mit_stufen: { type: 'boolean', description: 'Include every price level of each plan (long). Default false.' },
          userref: { type: 'integer', description: 'Only the plan with this plan number.' },
        },
      },
      run: (input) => {
        const ex = filterBoerse(input.boerse)
        const ref = input.userref === undefined ? null : Number(input.userref)
        const liste = app.plans().filter((p) => (!ex || exchangeOf(p) === ex) && (ref === null || p.userref === ref))
        return { total: liste.length, plans: liste.slice(0, anzahl(input.anzahl, 20, 500)).map((p) => planAusgabe(p, input.mit_stufen === true)) }
      },
    },
    {
      name: 'orders_plan_status',
      description:
        'Live progress of the plans on one exchange, asked at the exchange with the stored read-only key (or the trading key if there is no read-only key): open, filled and cancelled orders per plan, average price, fees, zones. Needs a stored key and internet.',
      inputSchema: { type: 'object', properties: { boerse: BOERSE } },
      run: async (input) => {
        const ex = boerse(app, input.boerse)
        return { exchange: ex, status: await app.planStatus(ex) }
      },
    },
    {
      name: 'orders_entwuerfe',
      description:
        'Drafts: planned order groups that are only sent after the user releases them in the app. Grouped by scenario, with price alert state. Released drafts show the plan number (userref).',
      inputSchema: {
        type: 'object',
        properties: {
          boerse: { ...BOERSE, description: 'Only drafts of this exchange. Default: all exchanges.' },
          status: { type: 'string', enum: ['draft', 'released', 'all'], description: 'draft = still open (default), released, or all.' },
          anzahl: ANZAHL(50, 300),
        },
      },
      run: (input) => {
        const ex = filterBoerse(input.boerse)
        const status = input.status === 'released' || input.status === 'all' ? input.status : 'draft'
        const liste = app.drafts().filter((d) => (!ex || exchangeOf(d) === ex) && (status === 'all' || d.status === status))
        return { total: liste.length, drafts: liste.slice(0, anzahl(input.anzahl, 50, 300)).map((d) => ({ ...d, exchange: exchangeOf(d) })) }
      },
    },
    {
      name: 'orders_vorlagen',
      description: 'Saved templates for the planner (name, pair and ladder settings).',
      inputSchema: { type: 'object', properties: {} },
      run: () => app.templates(),
    },
    {
      name: 'orders_protokoll',
      description: 'Activity log of the app (sends, cancellations, key changes, alarms, errors), newest first. Never contains keys.',
      inputSchema: {
        type: 'object',
        properties: {
          anzahl: ANZAHL(50, 500),
          aktion: { type: 'string', description: 'Only entries with this action, e.g. send, cancel, cancel-all, alarm, key-save.' },
        },
      },
      run: (input) => {
        const aktion = typeof input.aktion === 'string' && input.aktion ? input.aktion : null
        const liste = app.log().filter((e) => !aktion || e.action === aktion)
        return { total: liste.length, entries: liste.slice(0, anzahl(input.anzahl, 50, 500)) }
      },
    },
    {
      name: 'orders_guthaben',
      description:
        'Balances at one exchange (total per asset and, where the exchange tells it, the freely available part not locked in open orders). Asked live with the stored read-only key. Needs a stored key and internet.',
      inputSchema: { type: 'object', properties: { boerse: BOERSE } },
      run: async (input) => {
        const ex = boerse(app, input.boerse)
        const [total, available] = await Promise.all([app.balances(ex), app.available(ex).catch(() => null)])
        return { exchange: ex, total, available }
      },
    },
    {
      name: 'orders_offene_orders',
      description:
        'Open orders at one exchange right now (all open orders of the account, also ones not placed by the app). userref links an order to a plan of the app. Asked live with the stored read-only key.',
      inputSchema: { type: 'object', properties: { boerse: BOERSE } },
      run: async (input) => {
        const ex = boerse(app, input.boerse)
        const orders = await app.openOrders(ex)
        return { exchange: ex, count: orders.length, orders }
      },
    },
    {
      name: 'orders_kurse',
      description: 'Current prices for trading pairs at one exchange (public data). Pairs as shown in the app, e.g. BTC/EUR, ETH/EUR. At most 50.',
      inputSchema: {
        type: 'object',
        properties: { boerse: BOERSE, paare: { type: 'array', items: { type: 'string' }, description: 'Pairs like BTC/EUR' } },
        required: ['paare'],
      },
      run: async (input) => {
        const ex = boerse(app, input.boerse)
        const wunsch = (Array.isArray(input.paare) ? input.paare : []).filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().toUpperCase())
        if (!wunsch.length) throw new Error('paare missing, e.g. ["BTC/EUR"]')
        if (wunsch.length > 50) throw new Error('At most 50 pairs')
        const alle = await app.pairs(ex)
        const gefunden = wunsch.map((w) => ({ w, p: alle.find((p) => p.name.toUpperCase() === w || p.id.toUpperCase() === w) }))
        const unbekannt = gefunden.filter((g) => !g.p).map((g) => g.w)
        const treffer = gefunden.filter((g): g is { w: string; p: PairInfo } => !!g.p)
        const preise = treffer.length ? await app.lastPrices(ex, treffer.map((g) => g.p.id)) : {}
        return { exchange: ex, prices: Object.fromEntries(treffer.map((g) => [g.p.name, preise[g.p.id] ?? null])), ...(unbekannt.length ? { unknownPairs: unbekannt } : {}) }
      },
    },
    {
      name: 'orders_portfolio',
      description:
        'Portfolio across all exchanges with plans, drafts or a stored key: holdings, euro balance, prices, plan status and open orders of the app plans. Same data as the Portfolio tab. Asked live; an exchange that fails reports its error.',
      inputSchema: { type: 'object', properties: {} },
      run: () => app.portfolio(),
    },
    {
      name: 'orders_haltefrist',
      description:
        'Known buys and sells with date for the German one-year holding period on one exchange: fills of the app plans from the fill book plus manually entered older purchases. at is a Unix timestamp in seconds.',
      inputSchema: { type: 'object', properties: { boerse: BOERSE } },
      run: (input) => {
        const ex = boerse(app, input.boerse)
        return { exchange: ex, events: app.taxEvents(ex) }
      },
    },
  ]
}

/** Werkzeuge einer laufenden App. Stufe 1: nur lesende. */
export function erstelleMcpTools(app: OrdersLesen) {
  const lesen = leseWerkzeuge(app)

  function listMcpTools(): McpWerkzeug[] {
    return lesen.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, art: 'read' }))
  }

  async function aufrufen(name: string, eingabe: unknown): Promise<unknown> {
    const input: Eingabe = eingabe && typeof eingabe === 'object' && !Array.isArray(eingabe) ? (eingabe as Eingabe) : {}
    const tool = lesen.find((t) => t.name === name)
    if (!tool) throw new Error(`Unknown tool: ${name}`)
    // Lesen hinterlässt nie Spuren, auch nicht über await hinweg (siehe store.ts nurLesend)
    return await nurLesend(() => Promise.resolve().then(() => tool.run(input)))
  }

  return { aufrufen, listMcpTools, schreiben: false }
}
