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
