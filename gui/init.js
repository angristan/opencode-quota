const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const activity = require("./activity.js")

const line = { size: 13, weight: "regular", lineHeight: 16, tracking: -0.04, color: "text-chrome" }
const muted = { size: 12, weight: "regular", lineHeight: 16, tracking: -0.02, color: "text-muted" }
const micro = { size: 11, weight: "regular", lineHeight: 14, tracking: 0.02, color: "text-muted" }
const button = {
  role: "button", focusable: true, align: "center",
  hover: "surface-hover", press: "surface-press", radius: 5, h: 26, px: 6,
}

function percent(n) {
  if (n > 0 && n < 1) return "<1%"
  return Math.floor(n) + "%"
}

function slashes(theme, remaining) {
  const ink = theme.Resolve("icon-base")
  const alpha = parseInt(ink.slice(7) || "ff", 16)
  const shapes = [0, 1, 2].map(i => {
    const x = 0.8 + i * 3.7
    if (remaining == null) return { kind: "circle", center: [x + 1.5, 8], radius: 0.9, fill: "icon-weak" }

    // Each slash covers one third of the allowance. Keep empty strokes visible.
    const fraction = Math.max(0, Math.min(1, remaining * 3 / 100 - i))
    const opacity = Math.round(alpha * (0.22 + 0.78 * fraction))
    const color = ink.slice(0, 7) + opacity.toString(16).padStart(2, "0")
    return { kind: "line", from: [x, 13.2], to: [x + 3, 2.8], width: 1.6, color, cap: "round" }
  })
  return ui.canvas({ w: 12, h: 16, shrink: false, viewBox: [12, 16], shapes })
}

function resetTime(reset) {
  if (!reset) return ""
  const mins = Math.ceil((reset - Date.now()) / 60000)
  if (mins <= 0) return "Reset due"
  const hours = Math.floor(mins / 60)
  if (hours >= 24) return Math.floor(hours / 24) + "d " + (hours % 24) + "h"
  return (hours ? hours + "h " : "") + (mins % 60) + "m"
}

function lowest(rows) {
  let best = null
  for (const row of rows) {
    if (row.status) continue
    if (!best || row.remaining < best.remaining) best = row
  }
  return best
}

function providerName(session) {
  if (!session) return null
  const id = session.providerId || session.usageProviderId
  if (id === "openai") return "ChatGPT"
  if (id === "google-ai-plan") return "Gemini"
  if (id === "mistral") return "Mistral"
  return null
}

const hour = 3600000
const day = 24 * hour

function points(n) {
  return n > 0 && n < 0.1 ? "<0.1" : String(Math.round(n * 10) / 10)
}

function windowLength(label) {
  if (label === "ChatGPT weekly" || label === "Mistral Vibe week") return 7 * day
  if (label === "ChatGPT 5h" || label === "Mistral Vibe 5h") return 5 * hour
  return null
}

function metric(label, value, help) {
  return ui.row({ w: "full", minW: 0, gap: 8, align: "center", help }, [
    ui.text(label, { ...muted, grow: 1, shrink: true, minW: 0, wrap: true }),
    ui.text(value, { ...muted, color: "text-chrome", tabular: true, minW: 0, shrink: true, wrap: true, textAlign: "end" }),
  ])
}

function track(remaining) {
  const part = remaining / 100
  return ui.row({ w: "full", h: 4, radius: 2, fill: "surface-3", clip: true }, [
    part > 0 ? ui.box({ grow: part, minW: 1, h: 4, radius: 2, fill: "surface-inverse" }) : null,
    part < 1 ? ui.box({ grow: 1 - part }) : null,
  ])
}

function pace(row, checked, dates) {
  if (row.reset && row.reset <= Date.now()) return { status: "Reset due" }
  const left = checked && row.reset ? row.reset - checked : 0
  const length = windowLength(row.label)
  const timeLeft = length && left > 0 && left <= length ? left / length * 100 : null
  if (row.remaining === 0) return { status: "Limit reached", timeLeft }
  if (left <= 0 || (length && left > length)) return {}

  const unit = left >= day ? day : hour
  const rate = value => points(value * unit) + (unit === day ? " pts/day" : " pts/hour")
  const budget = left >= hour ? rate(row.remaining / left) : null
  const first = row.history?.[0]
  const elapsed = length ? length - left : first ? checked - first.checked : 0
  const used = length ? 100 - row.remaining : first ? first.remaining - row.remaining : 0
  const minimum = length === 5 * hour ? hour / 2 : 6 * hour
  if (elapsed < minimum || used < 0) return { timeLeft, budget }
  const start = length ? row.reset - length : first.checked
  // Compare against the same straight line as the history chart.
  const expected = length ? timeLeft : first.remaining * left / (row.reset - start)
  const delta = expected - row.remaining
  const amount = Math.round(Math.abs(delta) * 10) / 10
  const summary = amount === 0 ? "On pace" : "You’ve used " + amount + (amount === 1 ? " point" : " points") +
    (delta > 0 ? " more" : " less") + " than expected."
  return { timeLeft, budget, summary, using: rate(used / elapsed),
    help: "Average use since " + dates.Date(start, "monthDayTime") + (length ? " (window start)." : " (first check).") }
}

const maxGap = 90 * 60000
const minSpan = 45 * 60000

// Keep the full range when possible. Otherwise start at the earliest
// reliable run that leaves at least half the displayed time covered.
function series(samples) {
  if (samples.length < 4) return
  const last = samples[samples.length - 1]
  if (last.checked - samples[0].checked < minSpan) return
  let covered = 0
  const runs = [[samples[0]]]
  for (let i = 1; i < samples.length; i++) {
    const sample = samples[i]
    const gap = sample.checked - samples[i - 1].checked
    if (gap > maxGap) runs.push([])
    else covered += gap
    runs[runs.length - 1].push(sample)
  }
  if (!runs.some(run => run.length >= 4)) return
  let start = 0, skipped = 0
  for (const run of runs) {
    const duration = run[run.length - 1].checked - run[0].checked
    const span = last.checked - run[0].checked
    if (covered >= span / 2 && (start === 0 || (run.length >= 4 && duration >= minSpan))) break
    covered -= duration
    skipped += run.length
    start++
  }
  if (start === runs.length) return
  const first = samples[skipped]
  let low = first.remaining, high = first.remaining
  for (let i = skipped + 1; i < samples.length; i++) {
    low = Math.min(low, samples[i].remaining)
    high = Math.max(high, samples[i].remaining)
  }
  if (low === high) return
  return { first, last, span: last.checked - first.checked, low, high, runs: runs.slice(start), count: samples.length - skipped }
}

// Keep labels on whole percentages and give small changes at least five
// points of vertical space. Wider ranges use at most five equal intervals.
function scale(low, high) {
  const step = [1, 2, 5, 10, 20].find(n => Math.ceil(high / n) - Math.floor(low / n) <= 5)
  let bottom = Math.floor(low / step) * step
  let top = Math.ceil(high / step) * step
  if (top - bottom < 5) {
    bottom = Math.min(95, Math.max(0, Math.floor((high + low - 5) / 2)))
    top = bottom + 5
  }
  const ticks = []
  for (let n = top; n >= bottom; n -= step) ticks.push(n)
  return ticks
}

function legend(label, value, dashed) {
  return ui.row({ align: "center", gap: 4 }, [
    ui.canvas({ w: 14, h: 6, shapes: [{
      kind: "line", from: [0, 3], to: [14, 3], width: dashed ? 1.3 : 2,
      color: dashed ? "icon-weak" : "icon-base", dash: dashed ? [5, 3] : undefined,
    }] }),
    ui.text(label, micro),
    ui.text(value, { ...micro, color: "text-chrome", tabular: true }),
  ])
}

// Search only visible readings. Leave gaps empty except within a few
// pixels of a real check, so even an isolated dot can be inspected.
function nearest(samples, count, time, radius) {
  const first = samples.length - count
  let a = first, b = samples.length - 1
  while (a < b) {
    const mid = Math.floor((a + b) / 2)
    if (samples[mid].checked < time) a = mid + 1
    else b = mid
  }
  const after = samples[a]
  if (a === first || time >= after.checked) return after
  const before = samples[a - 1]
  const gap = after.checked - before.checked
  const point = time - before.checked < after.checked - time ? before : after
  if (gap > maxGap && Math.abs(time - point.checked) > Math.min(radius, gap / 4)) return null
  return point
}

function curve(row, plot, panel, zoom) {
  const { first, last, span, runs } = plot
  const { width, dates, state, changed } = panel
  const length = windowLength(row.label)
  // Without a known window length, spend the first observed balance evenly.
  const baseline = row.history[0]
  const start = length ? row.reset - length : baseline.checked
  const balance = length ? 100 : baseline.remaining
  const ideal = t => balance * (row.reset - t) / (row.reset - start)
  const guide = row.reset > last.checked && start <= first.checked && balance > 0
  const high = guide ? Math.max(plot.high, ideal(first.checked)) : plot.high
  const low = guide ? Math.min(plot.low, ideal(last.checked)) : plot.low
  const ticks = scale(low, high)
  const top = ticks[0], bottom = ticks[ticks.length - 1]
  const height = 114, chartWidth = width - 40
  const x = t => 3 + (chartWidth - 6) * (t - first.checked) / span
  const y = n => 7 + (height - 14) * (top - n) / (top - bottom)
  const shapes = ticks.map(n => ({
    kind: "line", from: [0, y(n)], to: [chartWidth, y(n)], color: "border-weak", width: 1,
  }))
  if (guide) shapes.push({
    kind: "line", from: [3, y(ideal(first.checked))], to: [chartWidth - 3, y(ideal(last.checked))],
    color: "icon-weak", width: 1.3, dash: [5, 3],
  })
  for (const run of runs) {
    const points = run.map(sample => [x(sample.checked), y(sample.remaining)])
    if (points.length > 1) shapes.push({ kind: "polyline", points, width: 2, color: "icon-base", cap: "round", join: "round" })
    else shapes.push({ kind: "circle", center: points[0], radius: 1.5, fill: "icon-base" })
  }

  // Resolve the pointer against the latest samples after a refresh.
  const history = state.history
  function reading(nx) {
    if (nx == null) return
    const msPerPixel = span / (chartWidth - 6)
    const time = first.checked + (nx * chartWidth - 3) * msPerPixel
    return nearest(row.history, plot.count, time, 4 * msPerPixel)
  }
  function inspect({ nx, inside }) {
    const previous = reading(history.nx)
    history.nx = inside === false || !Number.isFinite(nx) ? undefined : nx
    if (previous !== reading(history.nx)) changed.Fire()
  }
  const selected = reading(history.nx)
  const gap = selected === null
  const point = selected || last
  const cx = x(point.checked)
  if (selected) shapes.push({
    kind: "line", from: [cx, 7], to: [cx, height - 7], color: "icon-weak", width: 1,
  })
  if (!gap) shapes.push({ kind: "circle", center: [cx, y(point.remaining)], radius: 3, fill: "icon-base" })
  const help = "Actual remaining: " + percent(first.remaining) + " to " + percent(last.remaining) +
    (guide ? ". Dashed: target remaining if you spread usage evenly from " + (length ? "window start" : "the first check") + " until reset." : "") +
    (runs.length > 1 ? " Breaks mark gaps over 90 minutes." : "")
  const date = t => dates.Date(t, span >= day ? "monthDay" : "time")
  const value = n => gap ? "—" : points(n) + "%"
  // Reserve room for both percentages and the wider “Full window” button.
  const stacked = width < (zoom ? 400 : 320)
  const legendRow = (stacked ? ui.col : ui.row)({ gap: stacked ? 3 : 14, minW: 0, help }, [
    legend("Actual remaining", value(point.remaining), false),
    guide ? legend("Target remaining", value(ideal(point.checked)), true) : null,
  ])
  return ui.col({ w: "full", gap: 5 }, [
    ui.row({ w: "full", align: "center", justify: "between", gap: 4 }, [
      legendRow, width >= 300 ? zoom : null,
    ]),
    ui.row({ w: "full", gap: 6 }, [
      ui.col({ key: "quota-axis", w: 34, h: height, align: "end", justify: "between", shrink: false },
        ticks.map(n => ui.text(n + "%", { ...micro, tabular: true, noWrap: true }))),
      ui.canvas({
        key: "history", role: "img", label: help, grow: 1, minW: 0, h: height, viewBox: [chartWidth, height], shapes,
        onPointerMove: inspect, onHover: event => { if (!event.entered) inspect(event) },
      }),
    ]),
    selected || gap ? ui.row({ w: "full", justify: "center" }, [
      ui.text(gap ? "No reading" : dates.Date(selected.checked, "monthDayTime"), { ...micro, tabular: true, color: "text-chrome" }),
    ]) : ui.row({ w: "full", pl: width >= 190 ? 40 : 0, align: "center", justify: "between", gap: 4 }, [
      ui.text(date(first.checked), micro),
      ui.text(date(last.checked), micro),
    ]),
    width < 300 ? zoom : null,
  ])
}

function changeSummary(row, dates, first, end, count, label) {
  const span = end - first.checked
  if (span <= 0) return null
  const spent = first.remaining - row.remaining
  const amount = points(Math.abs(spent))
  const change = spent === 0 ? "Unchanged"
    : amount + (amount === "1" ? " pt" : " pts") + (spent > 0 ? " used" : " added")
  const minutes = Math.floor(span / 60000)
  const duration = span >= day ? Math.floor(span / day) + "d " + Math.floor(span % day / hour) + "h"
    : minutes >= 60 ? Math.floor(minutes / 60) + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "")
    : minutes ? minutes + "m" : "<1m"
  const help = count + " checks · " + dates.Date(first.checked, "monthDayTime") + " – " + dates.Date(end, "monthDayTime")
  return metric(label || "Last " + duration, change, help)
}

function history(row, panel) {
  const { dates, state, changed } = panel
  const samples = row.history
  if (!samples || samples.length < 2) return null
  const end = samples[samples.length - 1].checked
  const full = series(samples)
  const recent = (full?.span ?? end - samples[0].checked) > day
    ? series(samples.filter(s => s.checked >= end - day)) : null
  const canZoom = full && recent
  const showRecent = canZoom && state.recent === row.label
  const plot = showRecent ? recent : full ?? recent
  const partial = plot && plot.first !== samples[0]
  const summary = changeSummary(row, dates, samples[0], end, samples.length, partial ? "Since first check" : null)
  if (!plot) return summary
  const zoom = canZoom ? ui.row({
    ...button, label: showRecent ? "Show full window" : "Show last 24 hours",
    onPress: () => {
      state.history.nx = undefined
      state.recent = showRecent ? null : row.label
      changed.Fire()
    },
  }, [ui.text(showRecent ? "Full window" : "View 24h", muted)]) : null
  return ui.col({ w: "full", gap: 6 }, [
    showRecent ? null : summary,
    partial ? changeSummary(row, dates, plot.first, end, plot.count) : null,
    curve(row, plot, panel, zoom),
  ])
}

function meter(remaining, timeLeft, width) {
  const count = Math.min(100, Math.floor((width - 6) / 5))
  const step = (width - 6) / count
  const filled = remaining === 0 ? 0 : remaining === 100 ? count
    : Math.min(count - 1, Math.max(1, Math.round(remaining * count / 100)))
  const shapes = []
  for (let i = 0; i < count; i++) {
    const x = 1 + (i + 0.5) * step
    const fill = i < filled
    shapes.push({ kind: "line", from: [x, 21], to: [x + 4, 5], width: 2, cap: "round",
      color: fill ? "icon-base" : "surface-3" })
  }
  if (timeLeft != null) {
    const x = 3 + (width - 6) * timeLeft / 100
    shapes.push({ kind: "polygon", points: [[x - 3, 29], [x, 25], [x + 3, 29]], fill: "icon-base" })
  }
  const help = timeLeft == null ? "Remaining quota" : "Triangle: " + percent(timeLeft) + " of time left at the last check"
  return ui.canvas({ key: "remaining", role: "img", label: help, help, w: "full", h: 30, viewBox: [width, 30], shapes })
}

function usageHistory(row, label, panel, rates) {
  const { state, changed, dates, scope } = panel
  const { using, budget, help } = rates
  if (!using && !budget && row.previousRemaining == null && !(row.history?.length > 1)) return null
  const open = state.history?.scope === scope && state.history.label === label
  const header = ui.row({
    ...button, w: "full", gap: 6, px: 0, label: (open ? "Hide" : "Show") + " usage history for " + label,
    onPress: () => { state.history = open ? null : { scope, label }; changed.Fire() },
  }, [
    ui.text("Usage history", { ...line, weight: "medium", grow: 1, shrink: true, minW: 0 }),
    ui.icon(open ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
  ])
  if (!open) return header
  return ui.col({ key: "usage-history", w: "full", gap: 8 }, [
    header,
    using ? metric("Using", using, help) : null,
    budget ? metric("Budget", budget, "Percentage points available at a steady pace until reset.") : null,
    row.previousRemaining != null ? metric("Last time at this point", percent(row.previousRemaining) + " left",
      "Remaining quota at about this point in the previous window.") : null,
    history(row, panel),
  ])
}

function detail(row, label, panel) {
  const { checked, dates, width, shared } = panel
  const rates = pace(row, checked, dates)
  const { status, summary, timeLeft } = rates
  const time = shared ? "" : resetTime(row.reset)
  return ui.col({ w: "full", gap: 10, px: 6, pb: 14 }, [
    ui.row({ w: "full", gap: 6, align: "center" }, [
      ui.text(percent(row.remaining), { ...line, weight: "medium", size: 23, lineHeight: 28, tracking: -0.5, tabular: true }),
      ui.text("left", { ...line, color: "text-muted", grow: 1, noWrap: true }),
      status ? ui.text(status, { ...muted, color: "text-chrome" }) : null,
    ]),
    meter(row.remaining, timeLeft, width),
    summary ? ui.text(summary, { ...muted, w: "full", wrap: true,
      help: "Compared with spending the allowance evenly from " +
        (timeLeft == null ? "the first check" : "the start of the window") + " until reset.",
    }) : null,
    metric(time && time !== "Reset due" ? "Resets in " + time : "Resets",
      row.reset ? dates.Date(row.reset, "monthDayTime") : "Unknown",
      row.reset ? dates.Date(row.reset, "monthDayTimeZone") : undefined),
    row.spending ? spending(row.spending, dates) : null,
    usageHistory(row, label, panel, rates),
    activity(row.label, panel, { line, muted, micro, metric, track }),
  ])
}

function spending({ used, amount, estimated, currency }, dates) {
  const money = n => dates.Number(n, { style: "currency", currency, maxFraction: n > 0 && n < 0.01 ? 4 : 2 })
  return metric(estimated ? "Est. spent" : "Spent", money(used) + " / " + money(amount),
    (estimated ? "Estimated from Mistral’s budget and percentage used." : "Usage reported by Mistral.") +
    " The budget may cover a seat or organization.")
}

const logos = { ChatGPT: "quota-openai", Gemini: "quota-google-ai-plan", Mistral: "quota-mistral" }

function resetLabel(time) {
  return !time ? "Reset unknown" : time === "Reset due" ? time : "Resets in " + time
}

function mistralGroup(reset, dates, children) {
  return ui.col({ key: "mistral-budgets", w: "full" }, [
    ui.row({ w: "full", px: 6, pt: 12, gap: 6, align: "center", help: dates.Date(reset, "monthDayTimeZone") }, [
      ui.icon(logos.Mistral, { size: 18, color: "icon-base" }),
      ui.text("Mistral", { ...line, weight: "medium", grow: 1 }),
      ui.text(resetLabel(resetTime(reset)), { ...muted, tabular: true, shrink: true, minW: 0, wrap: true, textAlign: "end" }),
    ]),
    ...children,
  ])
}

function allowance(row, name, number, current, open, panel, toggle) {
  const { dates, width, shared } = panel
  const title = name === "Gemini" ? "Gemini Ultra" : name
  const suffix = name === "Gemini" ? "Monthly" : row.label.slice(name.length).trim()
  const period = number ? (suffix || "Plan") + " " + number : suffix === "weekly" ? "Weekly" : suffix
  const time = resetTime(row.reset)
  const exact = row.reset ? dates.Date(row.reset, "monthDayTimeZone") : ""
  const narrow = !shared && width < 285
  const stacked = !open && width < 232
  const identity = shared ? [ui.text(period, line)] : [
    ui.icon(logos[name], { size: 18, color: open ? "icon-base" : "icon-weak" }),
    ui.text(title, { ...line, weight: "medium", shrink: width < 186, minW: 0, truncate: true }),
    period && (!stacked || row.status) ? ui.text(period, { ...muted, shrink: true, minW: 0, truncate: true }) : null,
  ]
  if (row.status) return ui.col({ w: "full", px: 6, py: 12, gap: 4, fill: open ? "surface-1" : undefined, radius: 6 }, [
    ui.row({ w: "full", gap: 6, align: "center" }, identity),
    ui.text(row.status, { ...muted, wrap: true, w: "full" }),
  ])
  const value = percent(row.remaining)
  const label = row.label + (number ? " " + number : "")
  const countdown = resetLabel(time)
  const summary = ui.col({
    role: "button", focusable: true, w: "full", my: 6, py: 6, px: 6, gap: 8, radius: 6,
    hover: "surface-hover", press: "surface-press", onPress: toggle,
    label: (open ? "Collapse " : "Expand ") + label + ", " + value + " left, " + countdown + (current ? ", current provider" : ""),
    help: (current ? "Current provider · " : "") + (exact ? "Resets " + exact : row.label),
  }, [
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ...identity, ui.box({ grow: 1 }),
      !open && !shared && !narrow ? ui.text(time || "—", { ...muted, tabular: true, help: countdown }) : null,
      open ? null : ui.row({ w: 42, shrink: false, justify: "end" }, [
        ui.text(value, { ...line, weight: "medium", tabular: true, noWrap: true }),
      ]),
      ui.icon(open ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
    ]),
    !open ? track(row.remaining) : null,
    !open && narrow ? ui.text((stacked && period ? period + " · " : "") + countdown,
      { ...muted, tabular: true, wrap: true, w: "full" }) : null,
  ])
  return ui.col({ key: label, w: "full" }, [summary, open ? detail(row, label, panel) : null])
}

module.exports = plugin.defineWindow(ctx => {
  const server = ctx.GetService("Server")
  const sessions = ctx.GetService("Sessions")
  const layout = ctx.GetService("Layout")
  const dates = ctx.GetService("I18n")
  const theme = ctx.GetService("Theme")
  const changed = ctx.CreateSignal()
  let current = null
  let selection = null

  function refresh(state, manual) {
    if (state.pending || current !== state) return
    state.pending = true
    task.defer(async () => {
      if (current !== state) return
      try {
        const res = await server.RpcAsync("local-quota", "summary", { refresh: manual }, { server: state.server })
        const result = res.ok && res.json && res.json.output
        state.rows = result && Array.isArray(result.rows) ? result.rows : []
        state.checked = state.rows.length ? result.checked : null
      } catch {
        state.rows = []
        state.checked = null
      }
      state.pending = false
      if (current === state) changed.Fire()
    })
  }

  function stateFor(key) {
    if (!current || current.server !== key) {
      selection = null
      current = { server: key, rows: [], pending: false }
      refresh(current, false)
    }
    return current
  }

  setInterval(() => {
    if (current) {
      refresh(current, false)
      changed.Fire()
    }
  }, 60000)

  function refreshButton(state) {
    return ui.row({ ...button, key: "refresh", label: "Refresh quotas", help: "Refresh quotas",
      onPress: () => { refresh(state, true); changed.Fire() } }, [
      ui.icon("refresh", { size: 14, color: state.pending ? "icon-base" : "icon-weak" }),
    ])
  }

  ctx.AddSlot({
    // OpenCode places the native context counter at order 10.
    id: "quota-indicator", at: "session.header", order: 9,
    render(_, props) {
      if (props.active === false) return null
      const session = sessions.Routed()
      const name = providerName(session)
      if (!name || session.id !== props.sessionId) return null
      const state = stateFor(session.serverId)
      const rows = state.rows.filter(row => row.label.startsWith(name))
      const best = lowest(rows)
      const text = best ? percent(best.remaining) : state.pending ? "…" : "—"
      const label = best ? best.label + " · " + text + " left"
        : name + " · " + (state.pending ? "Checking quotas" : rows[0]?.status || "Unavailable")
      const reset = best?.reset ? " · Resets " + dates.Date(best.reset, "monthDayTimeZone") : ""
      return ui.row({ ...button, h: 28, radius: 6, gap: 6, label, help: label + reset + " · Open quota details",
        onPress: () => layout.OpenPanel("details", { sessionId: session.id }),
      }, [
        slashes(theme, best?.remaining),
        // Match Context's rolling digits. The host lifts text-faint to muted in light mode.
        props.compact ? null : ui.metric({
          key: "quota-" + (best?.label || name), text, value: best?.remaining ?? 0, animate: !!best,
          size: 13, weight: 440, lineHeight: 20, tracking: -0.04, tabular: true,
          color: "text-faint",
        }),
      ])
    },
  })

  ctx.AddPanel({
    id: "details", title: "Quota", icon: "quota-slashes", pane: "side",
    description: "Subscription allowances and reset times",
    mobile: { title: "Quota", kind: "menu", order: 65, icon: "quota-slashes" },
    label(_, props) {
      const session = sessions.Routed()
      const name = providerName(session)
      const best = name && session.id === props.sessionId
        ? lowest(stateFor(session.serverId).rows.filter(row => row.label.startsWith(name)))
        : null
      return ui.row({ shrink: true, minW: 0, gap: 8, align: "center" }, [
        slashes(theme, best?.remaining),
        ui.text("Quota", { ...line, color: "text-muted", truncate: true, shrink: true, minW: 0 }),
      ])
    },
    render(_, props) {
      const session = sessions.Routed()
      if (!session || session.id !== props.sessionId) return null
      const state = stateFor(session.serverId)
      const active = providerName(session)
      const providers = ["ChatGPT", "Gemini", "Mistral"]
      const order = active ? [active, ...providers.filter(name => name !== active)] : providers
      const minutes = Math.max(0, Math.floor((Date.now() - state.checked) / 60000))
      const updated = state.pending ? "Checking quotas…" : !state.checked ? "Quota unavailable"
        : minutes === 0 ? "Checked just now" : "Checked " + minutes + " min ago"
      const width = props.width || 440
      const pad = width < 380 ? 14 : 20
      if (!state.rows.length) return ui.row({ w: "full", px: pad, py: 14, gap: 8, align: "center" }, [
        ui.text(updated, { ...line, grow: 1, shrink: true, minW: 0, wrap: true }),
        refreshButton(state),
      ])
      const scope = session.id + ":" + active
      const panel = { checked: state.checked, dates, width: Math.max(120, width - 2 * pad), server, state, changed, scope }
      const sections = []
      if (selection?.scope !== scope) selection = null
      const primary = lowest(state.rows.filter(row => active && row.label.startsWith(active)))
      const selected = selection ? state.rows.filter(row => row.label === selection.label)[Math.max(0, selection.number - 1)] : primary
      if (selection?.label && !selected) {
        const label = selection.label + (selection.number ? " " + selection.number : "")
        sections.push(ui.text(label + " is no longer reported.", { ...muted, px: 6, py: 10, wrap: true, w: "full" }))
      }
      const toggle = (row, number) => {
        selection = { scope, label: selected === row ? null : row.label, number }
        changed.Fire()
      }
      for (const name of order) {
        const rows = state.rows.filter(row => row.label.startsWith(name))
        const ordered = name === active && primary ? [primary, ...rows.filter(row => row !== primary)] : rows
        const budgets = ordered.filter(row => row.label === "Mistral Vibe" || row.label === "Mistral API")
        const shared = budgets.length === 2 && budgets[0].reset && budgets[0].reset === budgets[1].reset
          && budgets.every(row => !row.status)
        const renderRow = (row, layout) => {
          const matches = rows.filter(other => other.label === row.label)
          const number = matches.length > 1 ? matches.indexOf(row) + 1 : 0
          return allowance(row, name, number, name === active, row === selected, layout, () => toggle(row, number))
        }
        for (const row of ordered) {
          if (shared && row === budgets[1]) continue
          if (sections.length) sections.push(ui.box({ w: "full", h: 0.5, fill: "border-weak" }))
          sections.push(shared && row === budgets[0]
            ? mistralGroup(row.reset, dates, budgets.map(item => renderRow(item, { ...panel, shared: true })))
            : renderRow(row, panel))
        }
      }
      return ui.col({ key: "quota-details", w: "full", h: "full", pt: props.placement === "mobile" ? 0 : 6 }, [
        ui.col({ key: "quota-scroll", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true }, [
          ui.col({ w: "full", px: pad - 6, pt: 2, gap: 2, pb: 12 }, sections),
        ]),
        ui.box({ w: "full", h: 0.5, fill: "border-weak", shrink: false }),
        ui.row({ w: "full", align: "center", pl: pad, pr: pad - 6, py: 6, gap: 6, shrink: false }, [
          ui.text(updated, { ...muted, grow: 1, shrink: true, minW: 0, truncate: true }),
          refreshButton(state),
        ]),
      ])
    },
  })
})
