import type { Plugin } from "@opencode/plugin"
import type { Row } from "./quota"

export type Sample = { checked: number; remaining: number }
type Storage = Pick<Plugin.Context["storage"], "get" | "set">
const interval = 30 * 60_000
const day = 24 * 60 * 60_000

export async function withHistory(storage: Storage, connection: string | undefined, row: Row, checked: number): Promise<Row> {
  const { remaining, reset } = row
  if (!connection || row.status || remaining === undefined || !Number.isFinite(remaining) || remaining < 0 ||
      remaining > 100 || reset === undefined || !Number.isFinite(reset) || reset <= checked) return row

  const key = "history/" + JSON.stringify([connection, row.label])
  const latest = { checked, remaining }
  const history: Sample[] = []
  try {
    const saved = await storage.get(key) as { reset: number; samples: Sample[] } | undefined
    const samples = saved?.reset === reset && Array.isArray(saved.samples) ? saved.samples : []
    for (const point of samples) {
      if (!Number.isSafeInteger(point?.checked) || point.checked <= checked - day || point.checked >= checked ||
          !Number.isFinite(point.remaining) || point.remaining < 0 || point.remaining > 100) continue
      if (history.length && point.checked - history.at(-1)!.checked < interval) continue
      history.push({ checked: point.checked, remaining: point.remaining })
    }
    // Keep the first reading, even if the next check comes only seconds later.
    const due = !history.length || checked - history.at(-1)!.checked >= interval
    if (due || history.length !== samples.length) {
      await storage.set(key, { reset, samples: due ? [...history, latest] : history })
    }
  } catch {
    // History is optional. Do not expose storage errors or discard a good provider reading.
  }
  return { ...row, history: [...history, latest] }
}
