import { expect, test } from "bun:test"
import { withHistory } from "./history"
import { createSummary } from "./quota"

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const budget = { label: "Mistral API", remaining: 70, reset: 4 * day }

function memory() {
  const data = new Map<string, any>()
  let reads = 0, writes = 0
  return {
    get: async (key: string) => { reads++; return data.get(key) },
    set: async (key: string, value: unknown) => { writes++; data.set(key, structuredClone(value)) },
    counts: () => [reads, writes],
    values: () => [...data.values()],
  }
}

test("stores the first check in each UTC quarter-hour and includes the live check once", async () => {
  const storage = memory()
  const read = async (checked: number, remaining: number) =>
    (await withHistory(storage, "a", { ...budget, remaining }, checked)).history
  const first = { checked: 15 * minute - 1, remaining: 100 }
  const second = { checked: 15 * minute, remaining: 90 }
  expect(await read(first.checked, 100)).toEqual([first])
  expect(await read(second.checked, 90)).toEqual([first, second])
  expect(await read(second.checked, 85)).toEqual([first, { ...second, remaining: 85 }])
  expect(await read(26 * minute, 80)).toEqual([first, second, { checked: 26 * minute, remaining: 80 }])
  const third = { checked: 30 * minute + 8000, remaining: 71.5 }
  const fourth = { checked: 45 * minute + 1000, remaining: 60 }
  expect(await read(third.checked, 71.5)).toEqual([first, second, third])
  expect(await read(fourth.checked, 60)).toEqual([first, second, third, fourth])
  expect(storage.counts()).toEqual([6, 4])
  expect(storage.values()[0].samples).toEqual([first, second, third, fourth])
})

test("keeps a full month, migrates existing keys and caps stored and live history at 32 days", async () => {
  const storage = memory()
  const reset = 34 * day
  const samples = Array.from({ length: 32 * 48 + 1 }, (_, index) => ({ checked: index * 30 * minute, remaining: 90 }))
  await storage.set('history/["a","Mistral API"]', { reset, samples })
  const row = await withHistory(storage, "a", { ...budget, reset }, 32 * day + minute)
  expect(row.history).toHaveLength(32 * 48 + 1)
  expect(row.history![0].checked).toBe(30 * minute)
  expect(storage.values()).toEqual([{ reset, samples: row.history!.slice(0, -1) }])
  const next = await withHistory(storage, "a", { ...budget, reset }, 32 * day + 15 * minute)
  expect(storage.values()[0].samples).toEqual([...samples.slice(1), { checked: 32 * day + 15 * minute, remaining: 70 }])
  expect(next.history).toEqual(storage.values()[0].samples)
})

test("compares the same elapsed time in adjacent fixed windows, returning only current history", async () => {
  for (const [label, length] of [
    ["ChatGPT weekly", 7 * day], ["Mistral Vibe week", 7 * day],
    ["ChatGPT 5h", 5 * hour], ["Mistral Vibe 5h", 5 * hour],
  ] as const) {
    const storage = memory()
    const read = (reset: number, checked: number, remaining: number, account = "a") =>
      withHistory(storage, account, { label, reset, remaining }, checked)
    await read(length, hour, 67.5)
    await read(length, 2 * hour, 0)
    const reset = 2 * length
    const checked = length + hour
    expect((await read(reset, checked, 90, "b")).previousRemaining).toBeUndefined()
    expect(await read(reset, checked, 82)).toEqual({
      label, reset, remaining: 82, history: [{ checked, remaining: 82 }], previousRemaining: 67.5,
    })
    expect((await read(reset, length + 2 * hour + minute, 60)).previousRemaining).toBe(0)
    expect((await read(3 * length, 2 * length + hour, 30)).previousRemaining).toBe(82)
    expect(storage.values()[0].previous).toEqual({
      start: length, reset, samples: [{ checked, remaining: 82 }, { checked: length + 2 * hour + minute, remaining: 60 }],
    })
  }
})

test("aligns different billing month lengths by elapsed time and drops comparisons past the shorter month", async () => {
  for (const label of ["Gemini Ultra", "Mistral Vibe", "Mistral API"]) {
    const storage = memory()
    const read = (reset: number, checked: number, remaining: number) =>
      withHistory(storage, "a", { label, reset, remaining }, checked)
    const jan = Date.UTC(2026, 0, 1), feb = Date.UTC(2026, 1, 1), mar = Date.UTC(2026, 2, 1), apr = Date.UTC(2026, 3, 1)
    await read(feb, jan + day, 90)
    await read(feb, jan + 4 * day, 80)
    expect((await read(mar, feb + day, 71)).previousRemaining).toBe(90)
    expect((await read(mar, feb + 4 * day, 55)).previousRemaining).toBe(80)
    expect((await read(apr, mar + day, 40)).previousRemaining).toBe(71)
    expect((await read(apr, mar + 4 * day, 22)).previousRemaining).toBe(55)
    expect((await read(apr, mar + 29 * day, 10)).previousRemaining).toBeUndefined()
  }
})

test("keeps the measured billing boundary after a shorter month and a change of billing date", async () => {
  const storage = memory()
  const read = (reset: number, checked: number, remaining: number) =>
    withHistory(storage, "a", { ...budget, reset, remaining }, checked)
  const jan = Date.UTC(2026, 0, 31), feb = Date.UTC(2026, 1, 28), mar = Date.UTC(2026, 2, 31)
  await read(feb, jan + day, 90)
  expect((await read(mar, feb + day, 80)).previousRemaining).toBe(90)
  await read(mar, feb + 2 * day, 70)
  const apr = mar + 29 * day
  expect((await read(apr, mar + day, 50)).previousRemaining).toBe(80)
  expect((await read(apr, mar + 2 * day, 20)).previousRemaining).toBe(70)
})

test("filters malformed legacy data before promoting samples", async () => {
  const storage = memory()
  const reset = 5 * hour
  const point = { checked: hour, remaining: 85 }
  await storage.set('history/["a","ChatGPT 5h"]', { reset, samples: [
    null, { checked: -hour, remaining: 90 }, point, { checked: hour + minute, remaining: 45 },
    { checked: 2 * hour, remaining: 101 }, { checked: 3 * hour, remaining: null },
    { checked: 12 * hour, remaining: 50 },
  ] })
  const row = await withHistory(storage, "a", { label: "ChatGPT 5h", reset: 2 * reset, remaining: 80 }, reset + hour)
  expect(row.previousRemaining).toBe(85)
  expect(storage.values()[0].previous.samples).toEqual([point])
})

test("skips idle gaps, missed windows and early comparisons", async () => {
  const storage = memory()
  const week = 7 * day
  const read = (reset: number, checked: number) =>
    withHistory(storage, "a", { label: "ChatGPT weekly", reset, remaining: 40 }, checked)
  await read(week, minute)
  await read(week, 2 * hour)
  for (const offset of [minute, 30 * minute, hour, 4 * hour]) {
    expect((await read(2 * week, week + offset)).previousRemaining).toBeUndefined()
  }
  expect((await read(4 * week, 3 * week + 4 * hour)).previousRemaining).toBeUndefined()
  expect(storage.values()[0].previous).toBeUndefined()
})

test("keeps the half-hour comparison threshold and tolerance across jittered slots", async () => {
  const storage = memory()
  const read = (reset: number, checked: number, remaining: number) =>
    withHistory(storage, "a", { label: "ChatGPT 5h", reset, remaining }, checked)
  const length = 5 * hour
  await read(length, 15 * minute, 99)
  await read(length, 30 * minute - 1, 95)
  await read(length, 30 * minute, 90)
  await read(length, 2 * hour, 60)
  const start = length + 20 * minute
  const reset = start + length
  expect((await read(reset, start + 15 * minute, 80)).previousRemaining).toBeUndefined()
  expect((await read(reset, start + 30 * minute, 70)).previousRemaining).toBe(90)
  expect((await read(reset, start + 2 * hour + 30 * minute, 50)).previousRemaining).toBe(60)
  expect((await read(reset, start + 2 * hour + 30 * minute + 1, 50)).previousRemaining).toBeUndefined()
})

test("preserves small timestamp corrections, and never promotes an unexpired or mismatched reset", async () => {
  const storage = memory()
  const read = (reset: number, checked: number) =>
    withHistory(storage, "a", { label: "ChatGPT 5h", reset, remaining: 50 }, checked)
  await read(5 * hour, hour)
  expect((await read(5 * hour + 30 * minute, 2 * hour)).history).toHaveLength(2)
  const corrected = await read(6 * hour + 1, 3 * hour)
  expect(corrected.history).toEqual([{ checked: 3 * hour, remaining: 50 }])
  expect(storage.values()[0].previous).toBeUndefined()
  expect((await read(12 * hour, 9 * hour)).previousRemaining).toBeUndefined()
  expect(storage.values()[0].previous).toBeUndefined()
})

test("serializes concurrent writes and ignores late arrivals across a rollover", async () => {
  const storage = memory()
  const read = (reset: number, checked: number) =>
    withHistory(storage, "a", { label: "ChatGPT 5h", reset, remaining: 75 }, checked)
  const [, second, next] = await Promise.all([read(5 * hour, hour), read(5 * hour, 2 * hour), read(10 * hour, 6 * hour)])
  expect(second.history).toHaveLength(2)
  expect(next.previousRemaining).toBe(75)
  await read(5 * hour, 3 * hour)
  expect(storage.counts()).toEqual([4, 3])
  const latest = await read(10 * hour, 7 * hour)
  expect(latest.history!.map(point => point.checked)).toEqual([6 * hour, 7 * hour])
  expect(latest.previousRemaining).toBe(75)
})

test("keeps other short limits separate even when their resets are within the correction tolerance", async () => {
  const storage = memory()
  const row = { label: "ChatGPT 15m", reset: 15 * minute, remaining: 5 }
  await withHistory(storage, "a", row, minute)
  const fresh = await withHistory(storage, "a", { ...row, reset: 30 * minute, remaining: 99 }, 16 * minute)
  expect(fresh.history).toEqual([{ checked: 16 * minute, remaining: 99 }])
  expect(fresh.previousRemaining).toBeUndefined()
})

test("skips missing or expired windows and keeps provider data through storage errors", async () => {
  const storage = memory()
  for (const row of [{ ...budget, reset: undefined }, { ...budget, reset: minute },
    { label: "Mistral", status: "Unavailable", reset: budget.reset }]) {
    expect(await withHistory(storage, "a", row, minute)).toEqual(row)
  }
  expect(storage.counts()).toEqual([0, 0])
  const fail = async () => { throw new Error("private diagnostic") }
  for (const broken of [{ ...storage, get: fail }, { ...storage, set: fail }]) {
    expect(await withHistory(broken, "a", budget, minute)).toEqual({
      ...budget, history: [{ checked: minute, remaining: 70 }],
    })
  }
})

test("summary scopes cached and stored samples to the actual connection and budget", async () => {
  const storage = memory()
  let account = "private-a", time = minute
  const ctx = {
    storage, options: { codexConnection: "private-plan" },
    integration: { connection: {
      active: async (id: string) => id === "mistral" ? { type: "credential", id: account } : undefined,
      resolve: async () => ({ type: "key", key: "secret" }),
    } },
  } as unknown as Parameters<typeof createSummary>[0]
  const request = (async () => {
    time += 100
    const reset_at = new Date(budget.reset).toISOString()
    return Response.json({
      detail: "secret", vibe_budget: { usage_percentage: 20, reset_at }, api_budget: { usage_percentage: 30, reset_at },
    })
  }) as typeof fetch
  const plan = async () => [{ label: "ChatGPT weekly", remaining: 40, reset: budget.reset }]
  const read = createSummary(ctx, plan, request, () => time)
  const first = await read(false)
  expect(first.checked).toBe(minute + 100)
  expect(await read(false)).toBe(first)
  expect(storage.counts()).toEqual([3, 3])
  account = "private-b"
  const switched = await read(false)
  expect(switched.rows[2].history).toEqual([{ checked: switched.checked, remaining: 80 }])
  account = "private-a"
  const back = await read(false)
  for (const row of [back.rows[0], back.rows[2], back.rows[3]]) {
    expect(row.history).toEqual([first.checked, back.checked].map(checked => ({ checked, remaining: row.remaining })))
  }
  expect(JSON.stringify(back)).not.toContain("private")
  expect(JSON.stringify([storage.values(), back])).not.toContain("secret")
  const cli = createSummary({ ...ctx, options: { codex: true } }, plan, request, () => time)
  expect((await cli(false)).rows[0].history).toBeUndefined()
})

test("an outstanding request returns the new account's cached result after a switch", async () => {
  let account = "a"
  const ctx = {
    storage: memory(), options: {},
    integration: { connection: {
      active: async (id: string) => id === "mistral" ? { type: "credential", id: account } : undefined,
      resolve: async ({ id }) => ({ type: "key", key: id }),
    } },
  } as unknown as Parameters<typeof createSummary>[0]
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const requests = []
  const request = (async (_, init) => {
    const old = new Headers(init.headers).get("authorization") === "Bearer a"
    requests.push(old ? "a" : "b")
    if (old) {
      started.resolve()
      await release.promise
    }
    return Response.json({ api_budget: {
      usage_percentage: old ? 90 : 20, reset_at: new Date(budget.reset).toISOString(),
    } })
  }) as typeof fetch
  const read = createSummary(ctx, undefined, request, () => minute)
  const pending = read(true)
  await started.promise
  account = "b"
  const latest = await read(false)
  release.resolve()
  expect(await pending).toBe(latest)
  expect(latest.rows.at(-1)?.history).toEqual([{ checked: minute, remaining: 80 }])
  expect(requests).toEqual(["a", "b"])
})
