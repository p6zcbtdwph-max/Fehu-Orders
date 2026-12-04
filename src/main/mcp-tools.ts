// Werkzeuge für Claude Desktop (MCP). Lesen, und seit Stufe 2 Schreiben, aber nur in Entwürfen.
//
// Jedes Werkzeug ruft dieselben Funktionen auf wie die Oberfläche der App (index.ts reicht sie herein),
// mit denselben Prüfungen. Dazu kommen diese Sicherungen:
// 1. Lesen hinterlässt nie Spuren: Jeder Aufruf läuft in nurLesend() (store.ts). Was dabei sonst in eine
//    JSON-Datei geschrieben würde (z. B. das Ausführungsbuch), wird verworfen, wie ein Savepoint, der
//    immer zurückgerollt wird. Eine kaputte Datei wird beim Lesen nicht repariert oder umbenannt.
// 2. Schlüssel, Geheimnisse und die eigenen IP-Adressen gibt kein Werkzeug heraus, nur ob ein Schlüssel da ist.
// 3. Kein Werkzeug sendet, storniert oder ändert Orders an einer Börse.
// 4. Schreiben nur in Entwürfen, getrennt von deinen eigenen: Claude legt Entwürfe mit by: 'claude' an und
//    darf nur solche ändern oder löschen, solange sie offen sind. Dazu (seit 02.12. auf Wunsch) die
//    Portfolio-Einstellungen: Soll-Aufteilung, Cash-Töpfe, eigene Einträge, Entwürfe im Soll. Deine
//    Entwürfe, Pläne, Vorlagen, übrigen Einstellungen und Schlüssel fasst Claude nicht an.
//    Senden bleibt immer bei dir in der App.
// 5. Vor dem ersten Schreiben und danach höchstens alle 30 Minuten eine Sicherung aller JSON-Dateien.
//    Scheitert sie, wird nicht geschrieben.
// 6. Jede Änderung bekommt eine aufruf_id und landet im Änderungsprotokoll (claude-aenderungen.json);
//    orders_claude_rueckgaengig nimmt sie zurück, wenn der Entwurf seitdem unverändert ist.
// 7. Löschen nur in zwei Schritten: Vorschau und Bestätigungscode, erst der zweite Aufruf mit Code löscht
//    (10 Minuten gültig, einmal, nur für dieselbe Eingabe).
//
// Werkzeugnamen beginnen mit orders_, damit sie sich mit anderen Fehu-Apps nicht beißen.
// Beschreibungen für die KI sind englisch wie beim Lifemanager.
import { isDeepStrictEqual } from 'node:util'
import { randomBytes } from 'node:crypto'
import type { PairInfo } from './exchange'
import type { ClaudeAenderung, PlanRecord, PortfolioStand, Settings, Template } from './store'
import { nurLesend } from './store'
import type { DraftDto, LogEntry, PlanStatusDto } from '../shared/ipc'
import { buildLadder, MAX_STEPS, type AmountUnit, type LadderInput, type PriceSpacing, type SizeCurve } from '../shared/ladder'
import type { LotEvent } from '../shared/holding-period'
import { cleanCashPots, cleanManual, cleanTargets, targetSum, type PortfolioSource } from '../shared/portfolio'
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

/** Was Claude ändern darf: nur Entwürfe, dazu Sicherung, Protokolle und ein Hinweis ans Fenster */
export interface OrdersSchreiben {
  saveDraft: (d: DraftDto) => void
  deleteDraft: (id: string) => void
  /** Nur die Portfolio-Einstellungen, mit denselben Prüfungen wie im Fenster (cleanTargets usw.) */
  savePortfolio: (p: PortfolioStand) => void
  portfolioStand: () => PortfolioStand
  addLog: (e: Omit<LogEntry, 'at'>) => void
  sicherung: () => unknown
  aenderungen: () => ClaudeAenderung[]
  addAenderung: (e: ClaudeAenderung) => void
  markRueckgaengig: (aufrufId: string, at: string) => void
  /** Oberfläche neu laden lassen */
  geaendert: () => void
}

export const BACKUP_ABSTAND_MS = 30 * 60 * 1000
export const BESTAETIGUNG_GUELTIG_MS = 10 * 60 * 1000
/** Höchstzahl offener Claude-Entwürfe, damit nichts aus dem Ruder läuft */
export const MAX_CLAUDE_ENTWUERFE = 50
const BESTAETIGUNG_FELD = 'bestaetigung'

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
        'Portfolio tab: per exchange with plans, drafts or a stored key the holdings, euro balance, prices, plan status and open orders of the app plans (quellen), plus the portfolio settings: target allocation in percent (ziele, "cash" = cash), cash pots, own entries outside the exchanges and whether open drafts count in the plan (Soll). Asked live; an exchange that fails reports its error. Use it to analyse actual vs. planned vs. target.',
      inputSchema: { type: 'object', properties: {} },
      run: async () => {
        const s = app.settings()
        return { quellen: await app.portfolio(), ziele: s.portfolioTargets, cash_toepfe: s.cashPots, eigene_eintraege: s.manualHoldings, entwuerfe_mitzaehlen: s.portfolioDrafts }
      },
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

const SPACINGS: PriceSpacing[] = ['linear', 'geometric']
const CURVES: SizeCurve[] = ['flat', 'linear', 'log', 'exp', 'fib']

/** Felder der Staffel, gleich für Anlegen und Ändern */
const STAFFEL_FELDER: Record<string, Record<string, unknown>> = {
  seite: { type: 'string', enum: ['buy', 'sell'], description: 'buy or sell' },
  preis_start: { type: 'number', description: 'Price of the first level (closest to the current price), in the quote currency (EUR)' },
  preis_ende: { type: 'number', description: 'Price of the last level (furthest away). Buy: below preis_start, sell: above.' },
  stufen: { type: 'integer', description: `Number of levels, 1 to ${MAX_STEPS}` },
  betrag: { type: 'number', description: 'Amount in the unit of einheit. Default unit: EUR for buy, coins for sell.' },
  einheit: { type: 'string', enum: ['quote', 'base'], description: 'quote = money (EUR), base = coins. Default: buy quote, sell base.' },
  pro_stufe: { type: 'boolean', description: 'true = betrag applies to every level instead of the whole draft. Default false.' },
  abstand: { type: 'string', enum: SPACINGS, description: 'Price spacing between levels. Default linear.' },
  verteilung: { type: 'string', enum: CURVES, description: 'How the amount is spread: flat (equal), linear, log, exp, fib. Default flat.' },
  verhaeltnis: { type: 'number', description: 'For linear/log/exp: last level size divided by first level size. Default 2.' },
  name: { type: 'string', description: 'Name of the draft (max 100 characters)' },
  gruppe: { type: 'string', description: 'Scenario to group drafts, e.g. "Crash below 60,000" (max 100)' },
  notiz: { type: 'string', description: 'Note (max 1000 characters)' },
  kursalarm: { type: 'boolean', description: 'Notify the user once when the price reaches the first level. Default true. Never sends anything.' },
  post_only: { type: 'boolean', description: 'Maker only (post-only) when the user sends it later. Default true.' },
}

function text(v: unknown, max: number): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new Error('Text fields must be strings')
  // keine Steuerzeichen, Länge begrenzen
  // eslint-disable-next-line no-control-regex -- Steuerzeichen sind hier genau das Ziel
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return t ? t.slice(0, max) : undefined
}

function zahl(v: unknown, feld: string): number {
  const n = typeof v === 'number' ? v : NaN
  if (!Number.isFinite(n)) throw new Error(`${feld} must be a number`)
  return n
}

/** Baut aus der Eingabe (und dem alten Stand beim Ändern) die Staffel, nur bekannte Felder */
function staffel(input: Eingabe, alt?: LadderInput): LadderInput {
  const seite = input.seite ?? alt?.side
  if (seite !== 'buy' && seite !== 'sell') throw new Error('seite must be buy or sell')
  const einheit = input.einheit ?? alt?.unit
  if (einheit !== undefined && einheit !== 'quote' && einheit !== 'base') throw new Error('einheit must be quote or base')
  const abstand = input.abstand ?? alt?.spacing ?? 'linear'
  if (!SPACINGS.includes(abstand as PriceSpacing)) throw new Error(`abstand must be one of ${SPACINGS.join(', ')}`)
  const verteilung = input.verteilung ?? (alt && CURVES.includes(alt.curve) ? alt.curve : undefined) ?? 'flat'
  if (!CURVES.includes(verteilung as SizeCurve)) throw new Error(`verteilung must be one of ${CURVES.join(', ')}`)
  if (alt && (alt.zones?.length || alt.curve === 'custom')) throw new Error('This draft uses price zones or custom percentages. Claude cannot change it; the user can edit it in the app.')
  const out: LadderInput = {
    side: seite,
    priceStart: zahl(input.preis_start ?? alt?.priceStart, 'preis_start'),
    priceEnd: zahl(input.preis_ende ?? alt?.priceEnd, 'preis_ende'),
    steps: zahl(input.stufen ?? alt?.steps, 'stufen'),
    total: zahl(input.betrag ?? alt?.total, 'betrag'),
    spacing: abstand as PriceSpacing,
    curve: verteilung as SizeCurve,
    ratio: zahl(input.verhaeltnis ?? alt?.ratio ?? 2, 'verhaeltnis'),
  }
  if (einheit) out.unit = einheit as AmountUnit
  const proStufe = input.pro_stufe ?? alt?.perLevel
  if (proStufe !== undefined && typeof proStufe !== 'boolean') throw new Error('pro_stufe must be true or false')
  if (proStufe) out.perLevel = true
  return out
}

function neueId(praefix: string): string {
  return `${praefix}${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

/** Stabile Schreibweise der Eingabe, damit der Code nur für genau diese Löschung gilt (wie Lifemanager) */
function schluessel(name: string, input: Eingabe): string {
  const sortiert = (v: unknown): unknown =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortiert((v as Eingabe)[k])]))
      : Array.isArray(v) ? v.map(sortiert) : v
  return `${name}:${JSON.stringify(sortiert(input))}`
}

const ENTWURF_ID = { entwurf_id: { type: 'string', description: 'id of a draft created by Claude (from orders_entwurf_anlegen or orders_entwuerfe)' } }

export const SCHREIB_WERKZEUGE: McpWerkzeug[] = [
  {
    name: 'orders_entwurf_anlegen',
    art: 'upsert',
    description:
      'Creates a new draft (a planned order group) in Fehu Orders. Nothing is sent to the exchange: only the user can review and send a draft in the app. The draft is marked as created by Claude. The app checks it with the same ladder rules as the planner (pair, minimum order size, price order) and refuses a buy above or a sell below the current price. Returns the draft, a preview and an aufruf_id.',
    inputSchema: {
      type: 'object',
      properties: { boerse: BOERSE, paar: { type: 'string', description: 'Pair as shown in the app, e.g. BTC/EUR' }, ...STAFFEL_FELDER },
      required: ['paar', 'seite', 'preis_start', 'preis_ende', 'stufen', 'betrag'],
    },
  },
  {
    name: 'orders_entwurf_aendern',
    art: 'upsert',
    description:
      'Changes an open draft that Claude created (never the user\'s own drafts, never released ones). Only the given fields change. Same checks as orders_entwurf_anlegen. Nothing is sent.',
    inputSchema: { type: 'object', properties: { ...ENTWURF_ID, ...STAFFEL_FELDER }, required: ['entwurf_id'] },
  },
  {
    name: 'orders_entwurf_loeschen',
    art: 'delete',
    description:
      'Deletes an open draft that Claude created. Two steps: the first call only returns a preview and a confirmation code; show it to the user and ask, then call again with the same entwurf_id plus bestaetigung. Nothing changes at the exchange.',
    inputSchema: {
      type: 'object',
      properties: { ...ENTWURF_ID, [BESTAETIGUNG_FELD]: { type: 'string', description: 'Confirmation code from the first call. Only send it after the user explicitly agreed to this deletion.' } },
      required: ['entwurf_id'],
    },
  },
  {
    name: 'orders_portfolio_einstellungen',
    art: 'upsert',
    description:
      'Changes the portfolio settings of the Portfolio tab: target allocation (Soll) in percent per coin and cash, cash pots, own entries for places without API (wallet, broker) and whether open drafts count in the plan (Soll). Every given field REPLACES the whole list; read orders_einstellungen first and send the complete new list. Nothing else in the settings can be changed. Same checks as in the app. Returns old and new state and an aufruf_id for orders_claude_rueckgaengig.',
    inputSchema: {
      type: 'object',
      properties: {
        ziele: { type: 'object', additionalProperties: { type: 'number' }, description: 'Target allocation in percent, e.g. {"BTC": 50, "ETH": 20, "cash": 30}. Coins as tickers, "cash" for cash. Should add up to 100. {} removes all targets.' },
        cash_toepfe: { type: 'array', description: 'Cash pots, e.g. [{"name": "Tagesgeld", "betrag": 5000, "reserve": true}]. reserve = emergency money, not counted for investing. Keep id of existing pots.', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, betrag: { type: 'number' }, reserve: { type: 'boolean' } }, required: ['name', 'betrag'] } },
        eigene_eintraege: { type: 'array', description: 'Own holdings outside the exchanges, e.g. [{"ort": "Ledger", "coin": "BTC", "menge": 0.1}]. Keep id of existing entries.', items: { type: 'object', properties: { id: { type: 'string' }, ort: { type: 'string' }, coin: { type: 'string' }, menge: { type: 'number' }, stand: { type: 'string', description: 'Date of the figure, YYYY-MM-DD' } }, required: ['ort', 'coin', 'menge'] } },
        entwuerfe_mitzaehlen: { type: 'boolean', description: 'Count open drafts in the plan (Soll) of the portfolio' },
      },
    },
  },
  {
    name: 'orders_claude_aenderungen',
    art: 'read',
    description: 'Lists the latest changes Claude made in Fehu Orders (newest first), one entry per tool call with its aufruf_id. Use it before orders_claude_rueckgaengig.',
    inputSchema: { type: 'object', properties: { anzahl: ANZAHL(10, 50) } },
  },
  {
    name: 'orders_claude_rueckgaengig',
    art: 'upsert',
    description: 'Undoes one earlier change by Claude (aufruf_id from the result or from orders_claude_aenderungen). Stops without changing anything if the draft was edited, sent or deleted in the meantime.',
    inputSchema: { type: 'object', properties: { aufruf_id: { type: 'string', description: 'aufruf_id of the change to undo' } }, required: ['aufruf_id'] },
  },
]

export interface McpToolsOptionen {
  now?: () => number
}

/** Werkzeuge einer laufenden App: lesende und, mit schreiben, die Entwurfs-Werkzeuge */
export function erstelleMcpTools(app: OrdersLesen, schreiben?: OrdersSchreiben, opts: McpToolsOptionen = {}) {
  const lesen = leseWerkzeuge(app)
  const now = opts.now ?? Date.now
  let letztesBackup = -Infinity
  const offeneBestaetigungen = new Map<string, { schluessel: string; bis: number }>()

  function listMcpTools(): McpWerkzeug[] {
    return [
      ...lesen.map((t): McpWerkzeug => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, art: 'read' })),
      ...(schreiben ? SCHREIB_WERKZEUGE : []),
    ]
  }

  /** Vor dem ersten Schreiben und danach höchstens alle 30 Minuten. Wirft, wenn die Sicherung scheitert. */
  function sichereVorSchreiben(w: OrdersSchreiben): void {
    if (now() - letztesBackup < BACKUP_ABSTAND_MS) return
    try {
      w.sicherung()
    } catch (e) {
      throw new Error(`Backup failed, nothing was changed: ${(e as Error).message}`, { cause: e })
    }
    letztesBackup = now()
  }

  /** Offener Entwurf, den Claude angelegt hat. Alles andere ist für Claude tabu. */
  function eigenerEntwurf(id: unknown): DraftDto {
    if (typeof id !== 'string' || !id) throw new Error('entwurf_id missing')
    const d = app.drafts().find((x) => x.id === id)
    if (!d) throw new Error(`No draft with id ${id}`)
    if (d.by !== 'claude') throw new Error('This draft belongs to the user. Claude may only change or delete drafts it created itself.')
    if (d.status !== 'draft') throw new Error('This draft was already sent. It cannot be changed or deleted.')
    return d
  }

  /** Prüft die Staffel wie der Planer und gegen den aktuellen Kurs. Gibt die Vorschau zurück. */
  async function pruefe(ex: ExchangeId, paar: PairInfo, input: LadderInput) {
    const ladder = buildLadder(input, paar, { minCost: app.settings().minOrderEur })
    if (!ladder.valid || !ladder.levels.length) throw new Error(`The draft does not fit: ${ladder.errors.join(' ') || 'no valid levels'}`)
    let kurs: number | null = null
    let hinweis: string | undefined
    try {
      kurs = (await app.lastPrices(ex, [paar.id]))[paar.id] ?? null
    } catch {
      hinweis = 'The current price could not be checked. Check the draft in the app before sending.'
    }
    if (kurs && kurs > 0) {
      const erste = input.priceStart
      if (input.side === 'buy' && erste > kurs) throw new Error(`A buy at ${erste} is above the current price ${kurs} and would fill at once. Drafts with a buy above or a sell below the current price are refused.`)
      if (input.side === 'sell' && erste < kurs) throw new Error(`A sell at ${erste} is below the current price ${kurs} and would fill at once. Drafts with a buy above or a sell below the current price are refused.`)
    }
    return {
      kurs,
      vorschau: { stufen: ladder.levels.length, gegenwert: ladder.totalCost, menge: ladder.totalVolume, durchschnittspreis: ladder.averagePrice, ...(ladder.raised ? { angehoben: ladder.raised } : {}) },
      ...(hinweis ? { hinweis } : {}),
    }
  }

  async function paarFinden(ex: ExchangeId, name: unknown): Promise<PairInfo> {
    if (typeof name !== 'string' || !name.trim()) throw new Error('paar missing, e.g. BTC/EUR')
    const w = name.trim().toUpperCase()
    const p = (await app.pairs(ex)).find((x) => x.name.toUpperCase() === w || x.id.toUpperCase() === w)
    if (!p) throw new Error(`Unknown pair ${name} at ${ex}`)
    return p
  }

  function protokolliere(w: OrdersSchreiben, werkzeug: string, vorher: DraftDto | null, nachher: DraftDto | null, text: string): string {
    const aufrufId = neueId('mcp-')
    const d = (nachher ?? vorher) as DraftDto
    w.addAenderung({ aufruf_id: aufrufId, zeit: new Date(now()).toISOString(), werkzeug, entwurf_id: d.id, vorher, nachher })
    w.addLog({ action: 'claude', pair: d.pairName, side: d.side, success: true, message: `Claude: ${text}` })
    w.geaendert()
    return aufrufId
  }

  /** Soll-Aufteilung, Cash-Töpfe, eigene Einträge: gleiche Prüfungen wie im Fenster (clean…), unbekannte Felder fallen weg */
  function portfolioSetzen(w: OrdersSchreiben, input: Eingabe) {
    const bekannt = ['ziele', 'cash_toepfe', 'eigene_eintraege', 'entwuerfe_mitzaehlen']
    const fremd = Object.keys(input).filter((k) => !bekannt.includes(k))
    if (fremd.length) throw new Error(`Only portfolio settings can be changed (${bekannt.join(', ')}). Not allowed: ${fremd.join(', ')}`)
    if (!bekannt.some((k) => input[k] !== undefined)) throw new Error(`Nothing to change. Give at least one of: ${bekannt.join(', ')}`)
    const vorher = w.portfolioStand()
    const neu: PortfolioStand = { ...vorher }
    const verworfen: string[] = []
    if (input.ziele !== undefined) {
      if (!input.ziele || typeof input.ziele !== 'object' || Array.isArray(input.ziele)) throw new Error('ziele must be an object like {"BTC": 50, "cash": 50}')
      neu.portfolioTargets = cleanTargets(input.ziele)
      const weg = Object.keys(input.ziele as object).filter((k) => !(k in neu.portfolioTargets) && !(k.trim().toUpperCase() in neu.portfolioTargets))
      if (weg.length) verworfen.push(`ziele: ${weg.join(', ')}`)
    }
    if (input.cash_toepfe !== undefined) {
      if (!Array.isArray(input.cash_toepfe)) throw new Error('cash_toepfe must be a list')
      const roh = input.cash_toepfe.map((t: any) => ({ id: typeof t?.id === 'string' && t.id ? t.id : neueId('cash-'), name: text(t?.name, 60) ?? '', amount: t?.betrag, reserve: t?.reserve === true }))
      neu.cashPots = cleanCashPots(roh.filter((t) => t.name))
      if (neu.cashPots.length < roh.length) verworfen.push(`cash_toepfe: ${roh.length - neu.cashPots.length} invalid`)
    }
    if (input.eigene_eintraege !== undefined) {
      if (!Array.isArray(input.eigene_eintraege)) throw new Error('eigene_eintraege must be a list')
      const roh = input.eigene_eintraege.map((m: any) => ({ id: typeof m?.id === 'string' && m.id ? m.id : neueId('m-'), place: text(m?.ort, 40) ?? '', coin: m?.coin, amount: m?.menge, ...(typeof m?.stand === 'string' ? { at: m.stand } : {}) }))
      neu.manualHoldings = cleanManual(roh.filter((m) => m.place))
      if (neu.manualHoldings.length < roh.length) verworfen.push(`eigene_eintraege: ${roh.length - neu.manualHoldings.length} invalid`)
    }
    if (input.entwuerfe_mitzaehlen !== undefined) {
      if (typeof input.entwuerfe_mitzaehlen !== 'boolean') throw new Error('entwuerfe_mitzaehlen must be true or false')
      neu.portfolioDrafts = input.entwuerfe_mitzaehlen
    }
    if (verworfen.length) throw new Error(`Invalid values, nothing was changed: ${verworfen.join('; ')}`)
    if (isDeepStrictEqual(neu, vorher)) return { geaendert: false, hinweis: 'Nothing changed.' }
    sichereVorSchreiben(w)
    w.savePortfolio(neu)
    const nachher = w.portfolioStand()
    const aufrufId = neueId('mcp-')
    w.addAenderung({ aufruf_id: aufrufId, zeit: new Date(now()).toISOString(), werkzeug: 'orders_portfolio_einstellungen', bereich: 'portfolio', vorher, nachher })
    w.addLog({ action: 'claude', success: true, message: 'Claude: Portfolio-Einstellungen geändert' })
    w.geaendert()
    const summe = targetSum(nachher.portfolioTargets)
    return {
      geaendert: true, aufruf_id: aufrufId, vorher, nachher,
      ...(summe > 0 && Math.abs(summe - 100) >= 0.05 ? { hinweis: `The targets add up to ${summe} %, not 100 %. The app shows this as a warning.` } : {}),
    }
  }

  async function anlegen(w: OrdersSchreiben, input: Eingabe) {
    const ex = boerse(app, input.boerse)
    const offen = app.drafts().filter((d) => d.by === 'claude' && d.status === 'draft').length
    if (offen >= MAX_CLAUDE_ENTWUERFE) throw new Error(`There are already ${offen} open drafts by Claude. Delete some first.`)
    const paar = await paarFinden(ex, input.paar)
    const st = staffel(input)
    const pr = await pruefe(ex, paar, st)
    const jetzt = new Date(now()).toISOString()
    const d: DraftDto = {
      id: neueId('c'), exchange: ex, by: 'claude', status: 'draft', createdAt: jetzt, updatedAt: jetzt,
      name: text(input.name, 100) ?? `${paar.name} ${st.side === 'buy' ? 'Kauf' : 'Verkauf'} (Claude)`,
      scenario: text(input.gruppe, 100) ?? '', note: text(input.notiz, 1000),
      pairId: paar.id, pairName: paar.name, side: st.side, input: st,
      postOnly: input.post_only !== false, alarm: input.kursalarm !== false,
      ...(pr.kurs ? { priceAtSave: pr.kurs } : {}),
    }
    sichereVorSchreiben(w)
    w.saveDraft(d)
    const aufrufId = protokolliere(w, 'orders_entwurf_anlegen', null, d, `Entwurf „${d.name}“ angelegt (nichts gesendet)`)
    return { angelegt: true, aufruf_id: aufrufId, entwurf: d, ...pr }
  }

  async function aendern(w: OrdersSchreiben, input: Eingabe) {
    const alt = eigenerEntwurf(input.entwurf_id)
    const ex = exchangeOf(alt)
    const paar = await paarFinden(ex, alt.pairId)
    const st = staffel(input, alt.input)
    const pr = await pruefe(ex, paar, st)
    const neu: DraftDto = {
      ...alt, input: st, side: st.side, updatedAt: new Date(now()).toISOString(), alarmFiredAt: undefined,
      ...(input.name !== undefined ? { name: text(input.name, 100) ?? alt.name } : {}),
      ...(input.gruppe !== undefined ? { scenario: text(input.gruppe, 100) ?? '' } : {}),
      ...(input.notiz !== undefined ? { note: text(input.notiz, 1000) } : {}),
      ...(input.kursalarm !== undefined ? { alarm: input.kursalarm !== false } : {}),
      ...(input.post_only !== undefined ? { postOnly: input.post_only !== false } : {}),
      ...(pr.kurs ? { priceAtSave: pr.kurs } : {}),
    }
    if (!('alarmFiredAt' in alt)) delete neu.alarmFiredAt
    // Zwischen Prüfen und Schreiben könnte der Nutzer ihn bearbeitet oder gesendet haben
    if (!isDeepStrictEqual(eigenerEntwurf(alt.id), alt)) throw new Error('The draft changed in the meantime. Read it again and retry.')
    sichereVorSchreiben(w)
    w.saveDraft(neu)
    const aufrufId = protokolliere(w, 'orders_entwurf_aendern', alt, neu, `Entwurf „${neu.name}“ geändert (nichts gesendet)`)
    return { geaendert: true, aufruf_id: aufrufId, entwurf: neu, ...pr }
  }

  function loeschen(w: OrdersSchreiben, input: Eingabe) {
    const rest = { ...input }
    delete rest[BESTAETIGUNG_FELD]
    const d = eigenerEntwurf(rest.entwurf_id)
    const key = schluessel('orders_entwurf_loeschen', rest)
    const code = input[BESTAETIGUNG_FELD]
    for (const [c, b] of offeneBestaetigungen) if (b.bis < now()) offeneBestaetigungen.delete(c)
    const offen = typeof code === 'string' ? offeneBestaetigungen.get(code) : undefined
    if (!offen || offen.schluessel !== key) {
      const neu = randomBytes(4).toString('hex')
      offeneBestaetigungen.set(neu, { schluessel: key, bis: now() + BESTAETIGUNG_GUELTIG_MS })
      return {
        geloescht: false,
        bestaetigung_noetig: true,
        vorschau: { id: d.id, name: d.name, paar: d.pairName, seite: d.side, preis_start: d.input.priceStart, preis_ende: d.input.priceEnd, stufen: d.input.steps, betrag: d.input.total },
        bestaetigung: neu,
        hinweis:
          (typeof code === 'string' ? 'The confirmation code was invalid, expired or for different input. ' : '') +
          'Nothing was deleted. Show the preview to the user and ask. Only if the user clearly agrees, call this tool again with the same input plus bestaetigung. The code is valid for 10 minutes and only once.',
      }
    }
    offeneBestaetigungen.delete(code as string)
    sichereVorSchreiben(w)
    w.deleteDraft(d.id)
    const aufrufId = protokolliere(w, 'orders_entwurf_loeschen', d, null, `Entwurf „${d.name}“ gelöscht`)
    return { geloescht: true, aufruf_id: aufrufId }
  }

  function listeAenderungen(w: OrdersSchreiben, input: Eingabe) {
    return w.aenderungen().slice(0, anzahl(input.anzahl, 10, 50)).map((e) => ({
      aufruf_id: e.aufruf_id, werkzeug: e.werkzeug, zeit_utc: e.zeit, bereich: e.bereich ?? 'entwurf',
      ...(e.bereich === 'portfolio' ? { vorher: e.vorher, nachher: e.nachher } : { entwurf_id: e.entwurf_id, name: (e.nachher ?? e.vorher)?.name }),
      rueckgaengig_gemacht: !!e.rueckgaengig_am,
    }))
  }

  function rueckgaengig(w: OrdersSchreiben, input: Eingabe) {
    if (typeof input.aufruf_id !== 'string' || !input.aufruf_id) throw new Error('aufruf_id missing')
    const e = w.aenderungen().find((x) => x.aufruf_id === input.aufruf_id)
    if (!e) throw new Error(`No change with aufruf_id ${input.aufruf_id}`)
    if (e.rueckgaengig_am) throw new Error('This change was already undone.')
    if (e.bereich === 'portfolio') {
      if (!isDeepStrictEqual(w.portfolioStand(), e.nachher)) throw new Error('The portfolio settings were changed since then. Nothing was undone.')
      sichereVorSchreiben(w)
      w.savePortfolio(e.vorher)
      w.markRueckgaengig(e.aufruf_id, new Date(now()).toISOString())
      const aufrufId = neueId('mcp-')
      w.addAenderung({ aufruf_id: aufrufId, zeit: new Date(now()).toISOString(), werkzeug: 'orders_claude_rueckgaengig', bereich: 'portfolio', vorher: e.nachher, nachher: w.portfolioStand() })
      w.addLog({ action: 'claude', success: true, message: 'Claude: Änderung an den Portfolio-Einstellungen rückgängig gemacht' })
      w.geaendert()
      return { rueckgaengig: true, aufruf_id: aufrufId, portfolio: w.portfolioStand() }
    }
    const jetzt = app.drafts().find((d) => d.id === e.entwurf_id) ?? null
    if (!isDeepStrictEqual(jetzt, e.nachher)) throw new Error('The draft was changed, sent or deleted since then. Nothing was undone.')
    sichereVorSchreiben(w)
    if (e.vorher) w.saveDraft(e.vorher)
    else w.deleteDraft(e.entwurf_id)
    const at = new Date(now()).toISOString()
    w.markRueckgaengig(e.aufruf_id, at)
    const d = (e.vorher ?? e.nachher) as DraftDto
    const aufrufId = protokolliere(w, 'orders_claude_rueckgaengig', e.nachher, e.vorher, `Änderung an „${d.name}“ rückgängig gemacht`)
    return { rueckgaengig: true, aufruf_id: aufrufId, entwurf: e.vorher }
  }

  async function aufrufen(name: string, eingabe: unknown): Promise<unknown> {
    const input: Eingabe = eingabe && typeof eingabe === 'object' && !Array.isArray(eingabe) ? (eingabe as Eingabe) : {}
    const tool = lesen.find((t) => t.name === name)
    // Lesen hinterlässt nie Spuren, auch nicht über await hinweg (siehe store.ts nurLesend)
    if (tool) return await nurLesend(() => Promise.resolve().then(() => tool.run(input)))
    if (!schreiben || !SCHREIB_WERKZEUGE.some((t) => t.name === name)) throw new Error(`Unknown tool: ${name}`)
    switch (name) {
      case 'orders_entwurf_anlegen': return anlegen(schreiben, input)
      case 'orders_entwurf_aendern': return aendern(schreiben, input)
      case 'orders_entwurf_loeschen': return loeschen(schreiben, input)
      case 'orders_portfolio_einstellungen': return portfolioSetzen(schreiben, input)
      case 'orders_claude_aenderungen': return nurLesend(() => listeAenderungen(schreiben, input))
      default: return rueckgaengig(schreiben, input)
    }
  }

  return { aufrufen, listMcpTools, schreiben: !!schreiben }
}
