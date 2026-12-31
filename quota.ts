import type { Plugin } from "@opencode/plugin"
import { withHistory, type Sample } from "./history"

export type Row = {
  label: string
  remaining?: number
  previousRemaining?: number
  reset?: number
  status?: string
  history?: Sample[]
  spending?: { currency: string; amount: number; used: number; estimated: boolean }
}
type Provider = "google-ai-plan" | "mistral"
type Credential = (id: Provider) => Promise<string | undefined>
const endpoints = {
  "google-ai-plan": "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota",
  mistral: "https://api.mistral.ai/v1/billing/budget",
}

function row(label: string, value: unknown, date: unknown, used = false): Row {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)
    return { label, status: "No quota data" }
  const reset = typeof date === "string" ? Date.parse(date) : NaN
  return { label, remaining: used ? 100 - value : value, ...(Number.isFinite(reset) ? { reset } : {}) }
}

type BudgetWindow = { name?: string; usage_percentage?: unknown; resets_at?: unknown; amount?: unknown; used?: unknown }
type Budget = {
  currency?: unknown
  initial_budget?: unknown
  usage_percentage?: unknown
  reset_at?: unknown
  windows?: (BudgetWindow | null)[]
}
const currencies = new Set(Intl.supportedValuesOf("currency"))

// Mistral's billing examples also encode numbers as decimal strings.
function billingNumber(value: unknown) {
  if (typeof value === "string" && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value)
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function budgetWindow(budget: Budget | undefined, name: string) {
  if (!Array.isArray(budget?.windows)) return
  const matches = budget.windows.filter(w => w?.name === name)
  if (matches.length === 1) return matches[0]
}

function mistralRow(label: string, budget?: Budget, window?: BudgetWindow): Row {
  const percentage = billingNumber((window ?? budget)?.usage_percentage)
  const result = row(label, percentage, window ? window.resets_at : budget?.reset_at, true)
  const currency = typeof budget?.currency === "string" ? budget.currency.trim().toUpperCase() : ""
  if (percentage === undefined || result.status || !currencies.has(currency)) return result

  const period = window ?? budgetWindow(budget, "month")
  const amount = billingNumber(period?.amount)
  const used = billingNumber(period?.used)
  const sameReset = result.reset === undefined || period?.resets_at == null ||
    (typeof period.resets_at === "string" && Date.parse(period.resets_at) === result.reset)
  if (sameReset && amount && used !== undefined && used <= amount) {
    result.spending = { currency, amount, used, estimated: false }
  } else if (!window) {
    // The initial budget covers the billing month only, never a week or five hours.
    const initial = billingNumber(budget?.initial_budget)
    if (initial) result.spending = { currency, amount: initial, used: initial * (percentage / 100), estimated: true }
  }
  return result
}

async function remote(id: Provider, credential: Credential, request: typeof fetch): Promise<Row[]> {
  const google = id === "google-ai-plan"
  const label = google ? "Gemini Ultra" : "Mistral"
  const fail = (status: string) => [{ label, status }]
  try {
    const token = await credential(id)
    if (!token) return fail("Connect in OpenCode")
    const response = await request(endpoints[id], {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401) return fail("Sign in again")
      if (response.status === 403) return fail("Access denied")
      return fail(response.status === 429 ? "Rate limited" : `HTTP ${response.status}`)
    }
    const data = await response.json()
    if (google) return [row("Gemini Ultra", data?.remainingPercentage, data?.resetTime)]
    const vibe = data?.vibe_budget
    const rows = [mistralRow("Mistral Vibe", vibe), mistralRow("Mistral API", data?.api_budget)]
    // Mistral can also impose weekly and five-hour limits within a Vibe billing period.
    for (const name of ["week", "5h"]) {
      const window = budgetWindow(vibe, name)
      if (window) rows.push(mistralRow("Mistral Vibe " + name, vibe, window))
    }
    return rows
  } catch (error) {
    // OpenCode 2.7 reports Google refresh failures through the same authorization error type.
    if (google && error instanceof Error && error.message.startsWith("Your Google AI Ultra plan sign-in expired."))
      return fail("Sign in again")
    // Network errors and upstream bodies can contain account and request details.
    return fail("Unavailable")
  }
}

export async function collect(credential: Credential, codex?: () => Promise<Row[]>, request = fetch): Promise<Row[]> {
  const groups = await Promise.all([
    codex ? codex().catch(() => [{ label: "ChatGPT", status: "Unavailable" }])
      : [{ label: "ChatGPT", status: "Codex login required" }],
    remote("google-ai-plan", credential, request),
    remote("mistral", credential, request),
  ])
  return groups.flat()
}

// Share a single request across windows at this location.
export function cached(load: () => Promise<Row[]>, now = Date.now,
  record?: (rows: Row[], checked: number) => Promise<Row[]>) {
  type Snapshot = { checked: number; rows: Row[] }
  let pending: Promise<Snapshot> | undefined
  let last: Snapshot | undefined
  return (refresh: boolean) => {
    if (pending) return pending
    const time = now()
    if (last && time - last.checked < (refresh ? 10_000 : 300_000) &&
        !last.rows.some(r => r.reset && r.reset > last!.checked && r.reset <= time)) return Promise.resolve(last)
    pending = load().then(async rows => {
      const checked = now()
      return last = { checked, rows: record ? await record(rows, checked) : rows }
    }).finally(() => { pending = undefined })
    return pending
  }
}

export function createSummary(ctx: Pick<Plugin.Context, "integration" | "options" | "storage">,
  plan?: () => Promise<Row[]>, request = fetch, now = Date.now) {
  const codex = ctx.options.codexConnection
  const active = async (id: Provider) => {
    try {
      const connection = await ctx.integration.connection.active(id)
      return connection?.type === "credential" ? connection : undefined
    } catch {
      return null
    }
  }
  const current = async () => {
    const [google, mistral] = await Promise.all([active("google-ai-plan"), active("mistral")])
    const scope = JSON.stringify({ google: google && google.id, mistral: mistral && mistral.id })
    return { google, mistral, scope }
  }
  let cache: { scope: string; read: ReturnType<typeof cached> } | undefined
  const reader = ({ google, mistral, scope }: Awaited<ReturnType<typeof current>>) => {
    if (cache?.scope === scope) return cache.read

    const connections = { "google-ai-plan": google, mistral }
    const credential: Credential = async id => {
      const connection = connections[id]
      if (connection === null) throw new Error("Unavailable")
      if (!connection) return
      const value = await ctx.integration.connection.resolve(connection)
      if (id === "google-ai-plan" && value?.type === "oauth" && value.methodID === "google") return value.access
      if (id === "mistral" && value?.type === "key") return value.key
    }
    const ids: Record<string, string | undefined> = {
      ChatGPT: typeof codex === "string" ? codex : undefined,
      Gemini: google?.id,
      Mistral: mistral?.id,
    }
    const read = cached(() => collect(credential, plan, request), now, (rows, checked) =>
      Promise.all(rows.map(row => {
        // Two unnamed ChatGPT windows lack a stable budget identity.
        if (rows.some(other => other !== row && other.label === row.label)) return row
        return withHistory(ctx.storage, ids[row.label.split(" ")[0]], row, checked)
      })))
    cache = { scope, read }
    return read
  }

  return async (refresh: boolean) => {
    let selected = await current()
    // A switch during a slow provider call can outlive the old cache. Reuse
    // the new account's result if available, and fail closed on repeated switches.
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await reader(selected)(attempt === 0 && refresh)
      const latest = await current()
      if (latest.scope === selected.scope) return snapshot
      selected = latest
    }
    throw new Error("Quota connections changed during refresh")
  }
}
