export type Row = { label: string; remaining?: number; reset?: number; status?: string }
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
    const budgets = [["Mistral Vibe", data?.vibe_budget], ["Mistral API", data?.api_budget]] as const
    const rows = budgets.map(([name, budget]) => row(name, budget?.usage_percentage, budget?.reset_at, true))
    // Mistral can also impose weekly and five-hour limits within a Vibe billing period.
    const windows = data?.vibe_budget?.windows
    if (Array.isArray(windows)) {
      for (const name of ["week", "5h"]) {
        const window = windows.find(w => w?.name === name)
        if (window) rows.push(row("Mistral Vibe " + name, window.usage_percentage, window.resets_at, true))
      }
    }
    return rows
  } catch {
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

// Share a single request among the sidebar, composer, and any windows on this location.
export function cached(load: () => Promise<Row[]>, now = Date.now) {
  type Snapshot = { checked: number; rows: Row[] }
  let pending: Promise<Snapshot> | undefined
  let last: Snapshot | undefined
  return (refresh: boolean) => {
    if (pending) return pending
    const time = now()
    if (last && time - last.checked < (refresh ? 10_000 : 300_000) &&
        !last.rows.some(r => r.reset && r.reset > last!.checked && r.reset <= time)) return Promise.resolve(last)
    pending = load().then(rows => last = { checked: now(), rows }).finally(() => { pending = undefined })
    return pending
  }
}
