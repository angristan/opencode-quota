import { expect, test } from "bun:test"
import { withHistory } from "./history"
import { createSummary } from "./quota"

const minute = 60_000
const day = 1440 * minute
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

test("keeps the first sample, appends the latest once and samples every half hour", async () => {
  const storage = memory()
  const read = async (minutes: number, remaining: number) =>
    (await withHistory(storage, "a", { ...budget, remaining }, minutes * minute)).history
  const first = { checked: minute, remaining: 100 }
  expect(await read(1, 100)).toEqual([first])
  expect(await read(6, 90)).toEqual([first, { checked: 6 * minute, remaining: 90 }])
  expect(await read(26, 80)).toEqual([first, { checked: 26 * minute, remaining: 80 }])
  expect(storage.counts()).toEqual([3, 1])
  const second = { checked: 31 * minute, remaining: 71.5 }
  expect(await read(31, 71.5)).toEqual([first, second])
  expect(await read(31, 71.5)).toEqual([first, second])
  expect(await read(32, 0)).toEqual([first, second, { checked: 32 * minute, remaining: 0 }])
})

test("prunes stored and returned points to the last day and restarts on a new reset", async () => {
  const storage = memory()
  for (let checked = 0; checked <= day; checked += 30 * minute) {
    await withHistory(storage, "a", budget, checked)
  }
  const row = await withHistory(storage, "a", budget, day + minute)
  expect(row.history).toHaveLength(49)
  expect(row.history![0].checked).toBe(30 * minute)
  expect(storage.values()).toEqual([{ reset: budget.reset, samples: row.history!.slice(0, -1) }])
  const next = await withHistory(storage, "a", { ...budget, reset: 5 * day }, day + 2 * minute)
  expect(next.history).toEqual([{ checked: day + 2 * minute, remaining: 70 }])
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
