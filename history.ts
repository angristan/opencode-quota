import type { Plugin } from "@opencode/plugin"
import type { Row } from "./quota"

export type Sample = { checked: number; remaining: number }
type Storage = Pick<Plugin.Context["storage"], "get" | "set">
type Period = { start?: number; reset: number; samples: Sample[] }
type Previous = Period & { start: number }
// The current period keeps the original storage shape. Never nest older periods.
type Saved = Period & { previous?: Previous }
const quarterHour = 15 * 60_000
const tolerance = 30 * 60_000
const hour = 60 * 60_000
const day = 24 * hour
const limit = 32 * day

function duration(label: string) {
  if (label === "ChatGPT weekly" || label === "Mistral Vibe week") return 7 * day
  if (label === "ChatGPT 5h" || label === "Mistral Vibe 5h") return 5 * hour
}

function monthly(label: string) {
  return label === "Gemini Ultra" || label === "Mistral API" || label === "Mistral Vibe"
}

function valid(remaining: number) {
  return Number.isFinite(remaining) && remaining >= 0 && remaining <= 100
}

function validSample(point: Sample | undefined, reset: number): point is Sample {
  return !!point && Number.isSafeInteger(point.checked) && point.checked < reset && valid(point.remaining)
}

// Keep the first actual check in each UTC quarter-hour, even when the
// next scheduled check arrives slightly less than 15 minutes later.
function newSlot(points: Sample[], checked: number) {
  const last = points.at(-1)
  return !last || Math.floor(checked / quarterHour) > Math.floor(last.checked / quarterHour)
}

function samples(period: Period, since: number) {
  const values: Sample[] = []
  if (!Array.isArray(period.samples)) return values
  for (const point of period.samples) {
    if (!validSample(point, period.reset) || point.checked < since) continue
    if (!newSlot(values, point.checked)) continue
    values.push({ checked: point.checked, remaining: point.remaining })
  }
  return values
}

function monthLength(length: number) {
  return length >= 28 * day - hour && length <= 31 * day + hour
}

// A billing month can have a different length from its successor. Prefer a
// recorded boundary; on the first rollover recognise calendar billing dates.
function monthStart(period: Saved, reset: number) {
  if (period.start !== undefined) return period.start
  const end = period.reset
  if (period.previous && monthLength(end - period.previous.reset)) return period.previous.reset
  // Accounts billed on the 31st may renew on February 28th. A fixed-day
  // cadence instead of a calendar month uses the observed reset interval.
  const anchor = Math.max(new Date(end).getUTCDate(), new Date(reset).getUTCDate())
  const boundary = (offset: number) => {
    const date = new Date(end)
    date.setUTCMonth(date.getUTCMonth() + offset + 1, 0)
    return date.setUTCDate(Math.min(anchor, date.getUTCDate()))
  }
  if (boundary(0) !== end || Math.abs(boundary(1) - reset) > hour) return end - (reset - end)
  return boundary(-1)
}

function previousPeriod(label: string, period: Saved | undefined, reset: number, checked: number) {
  if (!period || !Number.isSafeInteger(period.reset) || period.reset > checked) return
  const length = duration(label)
  const gap = reset - period.reset
  if (length ? Math.abs(gap - length) > tolerance : !monthly(label) || !monthLength(gap)) return
  const start = length ? period.reset - length : monthStart(period, reset)
  if (!Number.isSafeInteger(start) || (!length && !monthLength(period.reset - start))) return
  const points = samples(period, start)
  if (points.length) return { start, reset: period.reset, samples: points }
}

function comparable(previous: Previous, elapsed: number) {
  if (elapsed < tolerance) return
  const target = previous.start + elapsed
  if (target >= previous.reset || target < previous.samples[0].checked) return
  // Use an actual nearby reading. A half-hour discrepancy would dominate
  // the comparison just after a reset, so also bound it relative to elapsed time.
  let distance = Math.min(tolerance, elapsed / 4)
  let remaining: number | undefined
  for (const point of previous.samples) {
    const delta = Math.abs(point.checked - target)
    if (delta <= distance) {
      distance = delta
      remaining = point.remaining
    }
  }
  return remaining
}

const pending = new Map<string, Promise<void>>()

export async function withHistory(storage: Storage, connection: string | undefined, row: Row, checked: number): Promise<Row> {
  const { remaining, reset } = row
  if (!connection || row.status || remaining === undefined || !valid(remaining) || !Number.isSafeInteger(checked) ||
      reset === undefined || !Number.isSafeInteger(reset) || reset <= checked) return row

  const key = "history/" + JSON.stringify([connection, row.label])
  const latest = { checked, remaining }
  let history: Sample[] = [latest]
  let previousRemaining: number | undefined

  // Independent summary caches can overlap on the same connection and budget.
  const before = pending.get(key)
  const { promise, resolve } = Promise.withResolvers<void>()
  pending.set(key, promise)
  try {
    await before
    const saved = await storage.get(key) as Saved | undefined
    const length = duration(row.label)
    const same = saved && Number.isSafeInteger(saved.reset) && saved.reset > checked &&
      Math.abs(saved.reset - reset) <= tolerance
    const current = same ? samples(saved, checked - (length ?? limit)) : []
    history = [...current.filter(point => point.checked < checked), latest]
    // A delayed check must not overwrite a newer sample or undo a rollover.
    if (saved && Array.isArray(saved.samples)) {
      const last = saved.samples.at(-1)
      if (validSample(last, saved.reset) && last.checked > checked) return { ...row, history }
    }

    const prior = same ? saved.previous : saved
    const previous = previousPeriod(row.label, prior, reset, checked)
    if (previous) {
      const start = length ? reset - length : previous.reset
      previousRemaining = comparable(previous, checked - start)
    }
    const due = newSlot(current, checked)
    if (due || (same && current.length !== saved.samples.length)) {
      await storage.set(key, { reset, samples: due ? history : current, ...(previous && { previous }) })
    }
  } catch {
    // History is optional. Do not expose storage errors or discard a good provider reading.
  } finally {
    resolve()
    if (pending.get(key) === promise) pending.delete(key)
  }
  return { ...row, history, ...(previousRemaining !== undefined && { previousRemaining }) }
}
