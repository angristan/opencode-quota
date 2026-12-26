import type { Plugin } from "@opencode/plugin"
import { quotaRows } from "./codex"
import type { Row } from "./quota"

type UsageWindow = {
  used_percent?: number
  limit_window_seconds?: number
  reset_at?: number
  reset_after_seconds?: number
}

function windowInfo(window?: UsageWindow | null) {
  if (!window || typeof window.used_percent !== "number" || !Number.isFinite(window.used_percent)
      || window.used_percent < 0 || window.used_percent > 100) return
  const seconds = window.limit_window_seconds
  const reset = window.reset_at
  const delay = window.reset_after_seconds
  return {
    usedPercent: window.used_percent,
    windowDurationMins: typeof seconds === "number" ? seconds / 60 : undefined,
    resetsAt: typeof reset === "number" && reset > 0 ? reset
      : typeof delay === "number" && delay >= 0 ? Math.floor(Date.now() / 1000) + delay : undefined,
  }
}

export function selectPlan(integration: Plugin.Context["integration"], options: Record<string, unknown> = {},
  cli: () => Promise<Row[]>) {
  if (!Object.hasOwn(options, "codexConnection")) return options.codex === true ? cli : undefined
  const id = options.codexConnection
  if (typeof id !== "string" || !id.trim()) return async () => [{ label: "ChatGPT", status: "Invalid connection" }]
  return () => readPlan(integration, id)
}

// Use only the selected OpenCode connection, independently of the active inference login.
// OpenCode owns OAuth renewal. Neither tokens nor raw responses leave this module.
export async function readPlan(
  integration: Plugin.Context["integration"], connectionID: string, request = fetch,
): Promise<Row[]> {
  const fail = (status: string) => [{ label: "ChatGPT", status }]
  const { data } = await integration.get({ integrationID: "openai" })
  const connection = data.connections.find(c =>
    c.type === "credential" && c.method === "oauth" && c.id === connectionID)
  if (!connection) return fail("Reconnect Codex")
  const login = await integration.connection.resolve(connection)
  if (login?.type !== "oauth" || !["chatgpt-headless", "chatgpt-browser"].includes(login.methodID)
      || !login.access) return fail("Codex login required")

  const headers: Record<string, string> = { Authorization: `Bearer ${login.access}`, Accept: "application/json" }
  const account = login.metadata?.accountID
  if (typeof account === "string" && account) headers["ChatGPT-Account-Id"] = account
  const response = await request("https://chatgpt.com/backend-api/wham/usage", {
    headers, redirect: "error", signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 401) return fail("Reconnect Codex")
    if (response.status === 403) return fail("Access denied")
    return fail(response.status === 429 ? "Rate limited" : `HTTP ${response.status}`)
  }
  const dataUsage = await response.json()
  const limits = dataUsage?.rate_limit
  return quotaRows({
    primary: windowInfo(limits?.primary_window),
    secondary: windowInfo(limits?.secondary_window),
  })
}
