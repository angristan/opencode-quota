import { expect, test } from "bun:test"
import { cached, collect } from "./quota"

test("subtracts usage only for Mistral and keeps zero, dates and missing values distinct", async () => {
  const calls: string[] = []
  const reset = "2027-01-01T00:00:00Z"
  const rows = await collect(async id => id, undefined, (async (url, opts) => {
    const google = String(url).startsWith("https://generativelanguage.googleapis.com/")
    calls.push(`${url} ${new Headers(opts?.headers).get("authorization")} ${opts?.redirect}`)
    return Response.json(google ? { remainingPercentage: 0, resetTime: reset } : {
      vibe_budget: { usage_percentage: 82.5, reset_at: reset, windows: [
        { name: "month", usage_percentage: 82.5, resets_at: reset },
        { name: "5h", usage_percentage: 0, resets_at: null },
        { name: "week", usage_percentage: 95, resets_at: reset },
      ] },
      api_budget: { usage_percentage: null, reset_at: "malformed" },
    })
  }) as typeof fetch)
  expect(calls.sort()).toEqual([
    "https://api.mistral.ai/v1/billing/budget Bearer mistral error",
    "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota Bearer google-ai-plan error",
  ])
  expect(rows).toEqual([
    { label: "ChatGPT", status: "Codex login required" },
    { label: "Gemini Ultra", remaining: 0, reset: Date.parse(reset) },
    { label: "Mistral Vibe", remaining: 17.5, reset: Date.parse(reset) },
    { label: "Mistral API", status: "No quota data" },
    { label: "Mistral Vibe week", remaining: 5, reset: Date.parse(reset) },
    { label: "Mistral Vibe 5h", remaining: 100 },
  ])
})

async function mistral(vibe_budget: unknown, api_budget?: unknown) {
  const rows = await collect(async id => id === "mistral" ? id : undefined, undefined,
    (async () => Response.json({ vibe_budget, api_budget })) as typeof fetch)
  return rows.filter(row => row.label.startsWith("Mistral"))
}

test("uses each Mistral window's reported spending before estimating from rounded percentages", async () => {
  const reset = "2027-01-01T00:00:00Z"
  const rows = await mistral({
    currency: "EUR", initial_budget: "300", usage_percentage: "42.5", reset_at: reset, windows: [
      null,
      { name: "week", usage_percentage: "40", amount: "60", used: "24.01", resets_at: reset },
      { name: "5h", usage_percentage: "0", amount: 12, used: "0", resets_at: null },
      { name: "month", amount: "300", used: "127.49", resets_at: "2027-01-01T01:00:00+01:00" },
    ],
  }, {
    currency: "usd", usage_percentage: 100, windows: [
      { name: "month", amount: 50, used: 50 },
      { name: "week", amount: 30, used: 15 },
    ],
  })
  expect(rows).toEqual([
    { label: "Mistral Vibe", remaining: 57.5, reset: Date.parse(reset),
      spending: { currency: "EUR", amount: 300, used: 127.49, estimated: false } },
    { label: "Mistral API", remaining: 0,
      spending: { currency: "USD", amount: 50, used: 50, estimated: false } },
    { label: "Mistral Vibe week", remaining: 60, reset: Date.parse(reset),
      spending: { currency: "EUR", amount: 60, used: 24.01, estimated: false } },
    { label: "Mistral Vibe 5h", remaining: 100,
      spending: { currency: "EUR", amount: 12, used: 0, estimated: false } },
  ])
})

test("estimates monthly spending only, without mixing partial or unrelated windows", async () => {
  const rows = await mistral({
    currency: "EUR", initial_budget: "300", usage_percentage: "42.5", windows: [
      { name: "seat_month", amount: 40, used: 12 },
      { name: "month", amount: 100, used: null },
      { name: "week", usage_percentage: 40, amount: null, used: 20 },
      { name: "5h", usage_percentage: 10, amount: 10, used: null },
    ],
  }, { currency: "USD", initial_budget: 10, usage_percentage: 0 })
  expect(rows).toEqual([
    { label: "Mistral Vibe", remaining: 57.5,
      spending: { currency: "EUR", amount: 300, used: 127.5, estimated: true } },
    { label: "Mistral API", remaining: 100,
      spending: { currency: "USD", amount: 10, used: 0, estimated: true } },
    { label: "Mistral Vibe week", remaining: 60 },
    { label: "Mistral Vibe 5h", remaining: 90 },
  ])
})

test("ignores conflicting monthly windows and mismatched billing dates", async () => {
  const budget = { currency: "EUR", usage_percentage: 10, reset_at: "2027-01-01T00:00:00Z" }
  const month = { name: "month", amount: 100, used: 10 }
  const rows = await mistral(
    { ...budget, windows: [month, { ...month, amount: 200 }] },
    { ...budget, windows: [{ ...month, resets_at: "2026-12-01T00:00:00Z" }] },
  )
  expect(rows.map(row => row.spending)).toEqual([undefined, undefined])
})

test("keeps Mistral percentages without guessing missing currency or invalid amounts", async () => {
  const budget = { currency: "EUR", usage_percentage: 20 }
  for (const currency of [null, undefined, "ZZZ", "€", 123]) {
    const [row] = await mistral({ ...budget, currency, initial_budget: 100, windows: [
      { name: "month", amount: 100, used: 20 },
    ] })
    expect(row).toEqual({ label: "Mistral Vibe", remaining: 80 })
  }
  for (const amount of [null, 0, -5, "invalid"]) {
    const [vibe, api] = await mistral(
      { ...budget, windows: [{ name: "month", amount, used: 0 }] },
      { ...budget, initial_budget: amount },
    )
    expect(vibe.spending).toBeUndefined()
    expect(api.spending).toBeUndefined()
  }
  for (const value of [null, "", " ", "0x10", "20%", "-1", "1e999", true, [1], 101]) {
    const [vibe, api] = await mistral(
      { ...budget, windows: [{ name: "month", amount: 100, used: value }] },
      { ...budget, initial_budget: 100, usage_percentage: value },
    )
    expect(vibe).toEqual({ label: "Mistral Vibe", remaining: 80 })
    expect(api).toEqual({ label: "Mistral API", status: "No quota data" })
  }
})

test("prompts only Gemini to sign in again when OpenCode reports an expired Google login", async () => {
  const expired = new Error("Your Google AI Ultra plan sign-in expired. Run /connect to sign in with Google again.")
  const rows = await collect(async () => { throw expired })
  expect(rows.slice(1)).toEqual([
    { label: "Gemini Ultra", status: "Sign in again" },
    { label: "Mistral", status: "Unavailable" },
  ])
})

test("keeps Google connectivity failures separate from expired sign-ins", async () => {
  const rows = await collect(async () => { throw new Error("Couldn't reach Google. Check your connection and try again.") })
  expect(rows[1]).toEqual({ label: "Gemini Ultra", status: "Unavailable" })
})

test("isolates provider failures and discards private diagnostics", async () => {
  const rows = await collect(async id => {
    if (id === "google-ai-plan") throw new Error("private diagnostic")
    return "private"
  }, async () => [{ label: "ChatGPT weekly", remaining: 86 }],
  (async () => new Response("private error", { status: 403 })) as typeof fetch)
  expect(rows).toEqual([
    { label: "ChatGPT weekly", remaining: 86 },
    { label: "Gemini Ultra", status: "Unavailable" },
    { label: "Mistral", status: "Access denied" },
  ])
})

test("coalesces reads, limits forced requests and expires on reset", async () => {
  let time = 100
  let calls = 0
  const read = cached(async () => [{ label: "A", remaining: ++calls, reset: 20000 }], () => time)
  const first = await Promise.all([read(false), read(true)])
  expect(first[0]).toBe(first[1])
  await read(true)
  expect(calls).toBe(1)
  time += 11000
  await read(false)
  expect(calls).toBe(1)
  await read(true)
  expect(calls).toBe(2)
  time = 20000
  await read(false)
  await read(false)
  expect(calls).toBe(3)
  time += 300000
  await read(false)
  expect(calls).toBe(4)
})
