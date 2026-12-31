const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const activity = require("./activity.js")

const line = { size: 13, weight: "regular", lineHeight: 16, tracking: -0.04, color: "text-chrome" }
const muted = { size: 12, weight: "regular", lineHeight: 16, tracking: -0.02, color: "text-muted" }
const micro = { size: 11, weight: "regular", lineHeight: 14, tracking: 0.02, color: "text-muted" }
const button = {
  role: "button", focusable: true, align: "center",
  hover: "surface-hover", press: "surface-press", hoverTransition: 0.14, radius: 6, px: 6,
}
// Extend the hover into the gutter while keeping both ends aligned with the metrics.
const disclosure = { ...button, mx: -button.px, py: 5, gap: 6 }

const divider = { w: "full", h: 0.5, fill: "border-weak", shrink: false }
const frame = { w: "full", radius: 6, border: "border-weak", borderWidth: 0.5, fill: "bg-base" }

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
  if (row.reset && row.reset <= Date.now()) return {}
  const left = checked && row.reset ? row.reset - checked : 0
  const length = windowLength(row.label)
  const timeLeft = length && left > 0 && left <= length ? left / length * 100 : null
  if (row.remaining === 0) return { status: "Limit reached", color: "status-danger", target: timeLeft }
  if (left <= 0 || (length && left > length)) return {}

  const unit = left >= day ? day : hour
  const rate = value => points(value * unit) + (unit === day ? " pts/day" : " pts/hour")
  const budget = left >= hour ? rate(row.remaining / left) : null
  const first = row.history?.[0]
  const elapsed = length ? length - left : first ? checked - first.checked : 0
  const used = length ? 100 - row.remaining : first ? first.remaining - row.remaining : 0
  const minimum = length === 5 * hour ? hour / 2 : 6 * hour
  if (elapsed < minimum || used < 0) return { target: timeLeft, budget }
  const start = length ? row.reset - length : first.checked
  // Compare against the same straight line as the history chart.
  const expected = length ? timeLeft : first.remaining * left / (row.reset - start)
  const delta = expected - row.remaining
  const amount = Math.round(Math.abs(delta) * 10) / 10
  const status = amount === 0 ? "On pace" : amount + (amount === 1 ? " pt" : " pts") +
    (delta > 0 ? " over pace" : " under pace")
  const color = amount === 0 ? "icon-weak" : delta > 0 ? "status-warning" : "status-success"
  return { target: expected, budget, status, color, using: rate(used / elapsed),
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
    ui.text(value, { ...micro, color: "text-chrome", tabular: true, w: 38, noWrap: true }),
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
  const height = 104, inner = width - 16, chartWidth = inner - 40
  const x = t => 3 + (chartWidth - 6) * (t - first.checked) / span
  const y = n => 7 + (height - 14) * (top - n) / (top - bottom)
  const shapes = ticks.map(n => ({
    kind: "line", from: [0, y(n)], to: [chartWidth, y(n)], color: "border-weak", width: 0.5,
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
  if (selected) shapes.push({ kind: "circle", center: [cx, y(point.remaining)], radius: 4, fill: "bg-base" })
  if (!gap) shapes.push({ kind: "circle", center: [cx, y(point.remaining)], radius: selected ? 3 : 2.5, fill: "icon-base" })
  const help = "Actual remaining: " + percent(first.remaining) + " to " + percent(last.remaining) +
    (guide ? ". Dashed: target remaining if you spread usage evenly from " + (length ? "window start" : "the first check") + " until reset." : "") +
    (runs.length > 1 ? " Breaks mark gaps over 90 minutes." : "")
  const date = t => dates.Date(t, span >= day ? "monthDay" : "time")
  const value = n => gap ? "—" : points(n) + "%"
  const stack = guide && inner < (zoom ? 428 : 338)
  const inlineZoom = inner >= 248
  const focus = gap ? "No reading" : selected ? dates.Date(selected.checked, "monthDayTime") : null
  const showEnds = !focus || chartWidth >= 260
  return ui.col({ ...frame, px: 8, py: 6, gap: 4 }, [
    ui.row({ w: "full", align: "center", justify: "between", gap: 4 }, [
      (stack ? ui.col : ui.row)({ gap: stack ? 2 : 12, help }, [
        legend("Actual remaining", value(point.remaining), false),
        guide ? legend("Target remaining", value(ideal(point.checked)), true) : null,
      ]),
      inlineZoom ? zoom : null,
    ]),
    ui.row({ w: "full", gap: 6 }, [
      ui.col({ key: "quota-axis", w: 34, h: height, align: "end", justify: "between", shrink: false },
        ticks.map(n => ui.text(n + "%", { ...micro, tabular: true, noWrap: true }))),
      ui.canvas({
        key: "history", role: "img", label: help, grow: 1, minW: 0, h: height, viewBox: [chartWidth, height], shapes,
        onPointerMove: inspect, onPointerDown: inspect, onHover: event => { if (!event.entered) inspect(event) },
      }),
    ]),
    ui.row({ w: "full", pl: showEnds && chartWidth >= 110 ? 40 : 0, align: "center",
      justify: showEnds ? "between" : "center", gap: 4 }, [
      showEnds ? ui.text(date(first.checked), { ...micro, tabular: true }) : null,
      focus ? ui.text(focus, { ...micro, tabular: true, color: "text-chrome" }) : null,
      showEnds ? ui.text(date(last.checked), { ...micro, tabular: true }) : null,
    ]),
    !inlineZoom ? zoom : null,
  ])
}

function historyPlots(samples) {
  if (!samples || samples.length < 4) return null
  const end = samples[samples.length - 1].checked
  const full = series(samples)
  const recent = (full?.span ?? end - samples[0].checked) > day
    ? series(samples.filter(s => s.checked >= end - day)) : null
  return full || recent ? { full, recent } : null
}

function history(row, panel, { full, recent }) {
  const { state, changed } = panel
  const canZoom = full && recent
  const showRecent = canZoom && state.recent === row.label
  const plot = showRecent ? recent : full ?? recent
  const zoom = canZoom ? ui.row({
    ...button, h: 22, label: showRecent ? "Show full window" : "Show last 24 hours",
    onPress: () => {
      state.history.nx = undefined
      state.recent = showRecent ? null : row.label
      changed.Fire()
    },
  }, [ui.text(showRecent ? "Full window" : "View 24h", micro)]) : null
  return curve(row, plot, panel, zoom)
}

function meter(remaining, target, width, knownWindow) {
  const count = Math.min(100, Math.floor((width - 6) / 5))
  const step = (width - 6) / count
  const filled = remaining === 0 ? 0 : remaining === 100 ? count
    : Math.min(count - 1, Math.max(1, Math.round(remaining * count / 100)))
  const shapes = []
  for (let i = 0; i < count; i++) {
    const x = 1 + (i + 0.5) * step
    const fill = i < filled
    shapes.push({ kind: "line", from: [x, 13], to: [x + 3, 2], width: 1.8, cap: "round",
      color: fill ? "icon-base" : "surface-3" })
  }
  let help = percent(remaining) + " remaining"
  if (target != null) {
    const x = 3 + (width - 6) * target / 100
    shapes.push({ kind: "line", from: [x, 0], to: [x, 15], color: "surface-1", width: 4 })
    shapes.push({ kind: "line", from: [x, 0], to: [x, 17], color: "text-chrome", width: 1.5 })
    help += " · Tick: " + points(target) + (knownWindow ? "% of time left at the last check" : "% target remaining based on the first check")
  }
  return ui.canvas({ key: "remaining", role: "img", label: help, help, w: "full", h: 18, viewBox: [width, 18], shapes })
}

function usageHistory(row, label, panel, rates) {
  const { state, changed, scope } = panel
  const { using, budget, help } = rates
  const open = state.history?.scope === scope && state.history.label === label
  const hasRates = using || budget
  const plots = open || !hasRates ? historyPlots(row.history) : null
  if (!hasRates && !plots) return null
  const header = ui.row({
    ...disclosure, label: (open ? "Hide" : "Show") + " usage history for " + label,
    onPress: () => { state.history = open ? null : { scope, label }; changed.Fire() },
  }, [
    ui.text("Usage history", { ...muted, weight: "medium", color: "text-chrome", grow: 1, shrink: true, minW: 0 }),
    ui.icon(open ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
  ])
  if (!open) return header
  return ui.col({ key: "usage-history", w: "full", align: "stretch", gap: 5, pb: 4 }, [
    header,
    using ? metric("Using", using, help) : null,
    budget ? metric("Budget", budget, "Percentage points available at a steady pace until reset.") : null,
    plots ? history(row, panel, plots) : null,
  ])
}

function detail(row, label, panel, rates) {
  const { dates, width } = panel
  const { status, color, target } = rates
  const knownWindow = windowLength(row.label) != null
  const help = target == null ? undefined : "Target remaining if you spread usage evenly from " +
    (knownWindow ? "the start of the window" : "the first check") + " until reset."
  const usage = usageHistory(row, label, panel, rates)
  return ui.col({ w: "full", align: "stretch", px: 10, pb: 5, gap: 4 }, [
    meter(row.remaining, target, width, knownWindow),
    status || target != null ? ui.row({ w: "full", align: "center", gap: 5, pb: 2, help }, [
      color ? ui.box({ w: 6, h: 6, radius: 3, fill: color, shrink: false }) : null,
      ui.text(status || "Time left", { ...muted, color: "text-chrome", tabular: true, grow: 1, shrink: true, minW: 0, wrap: true }),
      target != null ? ui.text((status ? "Target " : "") + points(target) + "%", { ...micro, tabular: true, noWrap: true }) : null,
    ]) : null,
    metric("Resets", row.reset ? dates.Date(row.reset, "monthDayTime") : "Unknown",
      row.reset ? dates.Date(row.reset, "monthDayTimeZone") : undefined),
    row.spending ? spending(row.spending, dates) : null,
    ui.box(divider),
    usage,
    usage ? ui.box(divider) : null,
    activity(row.label, panel, { muted, micro, metric, track, disclosure }),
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

// Right-align the same columns across providers. In a narrow panel the
// countdown moves below the period, leaving room for the comparison bar.
function cell(text, w, style) {
  return ui.row({ w, justify: "end", align: "center", shrink: false }, [
    ui.text(text, { ...style, tabular: true, noWrap: true }),
  ])
}

function comparison(remaining, width, color) {
  const amount = Math.round(width * remaining / 100)
  const fill = remaining === 100 ? width : Math.min(width - 1, Math.max(2, amount))
  return ui.box({ w: width, h: 3, radius: 1.5, fill: "surface-3", shrink: false },
    remaining > 0 ? [ui.box({ w: fill, h: 3, radius: 1.5, fill: color || "icon-base", opacity: 0.8 })] : [])
}

function allowance(row, name, number, current, open, panel, toggle) {
  const { dates, checked, shared, narrow, bar } = panel
  const suffix = name === "Gemini" ? "Monthly" : row.label.slice(name.length).trim()
  const period = number ? (suffix || "Plan") + " " + number : suffix === "weekly" ? "Weekly" : suffix || "Plan"
  const label = row.label + (number ? " " + number : "")
  if (row.status) return ui.row({ key: label, w: "full", px: 10, py: 7, gap: 6, align: "center" }, [
    suffix && name !== "Gemini" ? ui.text(period, line) : null,
    ui.text(row.status, { ...muted, grow: 1, minW: 0, shrink: true, wrap: true }),
  ])

  const time = resetTime(row.reset)
  const exact = row.reset ? dates.Date(row.reset, "monthDayTimeZone") : ""
  const countdown = resetLabel(time)
  const value = percent(row.remaining)
  const rates = pace(row, checked, dates)
  const cue = rates.status ? " · " + rates.status : ""
  const summary = ui.col({
    role: "button", focusable: true, w: "full", py: 7, px: 10, gap: 2, radius: 6,
    hover: "surface-hover", press: "surface-press", hoverTransition: 0.14, onPress: toggle,
    label: (open ? "Collapse " : "Expand ") + label + ", " + value + " left, " + countdown + cue + (current ? ", current provider" : ""),
    help: (current ? "Current provider · " : "") + (exact ? "Resets " + exact : row.label) + cue,
  }, [
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ui.text(period, { ...line, weight: open ? "medium" : "regular", grow: 1, shrink: true, minW: 0, wrap: true }),
      !shared && !narrow ? cell(time || "—", 62, micro) : null,
      bar ? comparison(row.remaining, bar, rates.color) : null,
      cell(value, 40, { ...line, weight: "medium", color: rates.color === "status-danger" ? rates.color : "text-chrome" }),
      ui.icon(open ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
    ]),
    narrow && !shared ? ui.text(countdown, { ...micro, tabular: true, w: "full", wrap: true }) : null,
  ])
  return ui.col({ key: label, w: "full", radius: 6, fill: open ? "surface-1" : undefined }, [
    summary, open ? detail(row, label, panel, rates) : null,
  ])
}

function provider(name, rows, current, primary, selected, panel, toggle) {
  const ordered = current && primary ? [primary, ...rows.filter(row => row !== primary)] : rows
  const budgets = ordered.filter(row => row.label === "Mistral Vibe" || row.label === "Mistral API")
  const shared = budgets.length === 2 && budgets[0].reset && budgets[0].reset === budgets[1].reset
    && budgets.every(row => !row.status)
  const sharedOnly = shared && budgets.length === rows.length
  const available = rows.some(row => !row.status)
  const { width, bar, narrow, dates } = panel
  const reset = shared ? budgets[0].reset : null
  const countdown = reset ? ui.text(resetLabel(resetTime(reset)), {
    ...micro, tabular: true, minW: 0, shrink: true, wrap: true, textAlign: "end", help: dates.Date(reset, "monthDayTimeZone"),
  }) : null
  const heading = ui.row({ w: "full", align: "center", minH: 20, gap: 6, pr: 10.5 }, [
    ui.icon(logos[name], { size: 15, color: current ? "icon-base" : "icon-weak" }),
    ui.text(name === "Gemini" ? "Gemini Ultra" : name, { ...line, weight: "medium", minW: 0, shrink: true, wrap: true }),
    current && width >= 350 ? ui.text("Current", micro) : null,
    ui.box({ grow: 1 }),
    sharedOnly && !narrow ? countdown : available && !narrow ? ui.text(width < 300 ? "Reset" : "Resets in", micro) : null,
    available && !narrow && !sharedOnly ? ui.box({ w: bar, shrink: false }) : null,
    available ? cell("Left", 40, micro) : null,
    available ? ui.box({ w: 12, shrink: false }) : null,
  ])
  function render(row, shared) {
    const matches = rows.filter(other => other.label === row.label)
    const number = matches.length > 1 ? matches.indexOf(row) + 1 : 0
    return allowance(row, name, number, current, row === selected, { ...panel, shared }, () => toggle(row, number))
  }
  const children = []
  for (const row of ordered) {
    if (shared && row === budgets[1]) continue
    if (children.length) children.push(ui.box(divider))
    if (shared && row === budgets[0]) {
      children.push(ui.col({ key: "mistral-budgets", w: "full" }, [
        !sharedOnly ? ui.row({ w: "full", px: 10, pt: 6, align: "center", justify: "between", gap: 6 }, [
          ui.text("Billing", micro), countdown,
        ]) : null,
        render(row, true), ui.box(divider), render(budgets[1], true),
      ]))
    } else children.push(render(row, false))
  }
  return ui.col({ key: "provider-" + name, w: "full", gap: 4 }, [
    heading,
    sharedOnly && narrow ? ui.row({ w: "full", pl: 21, pb: 2 }, [countdown]) : null,
    ui.col({ ...frame, pad: 0.5 }, children),
  ])
}

module.exports = plugin.defineWindow(ctx => {
  const server = ctx.GetService("Server")
  const sessions = ctx.GetService("Sessions")
  const layout = ctx.GetService("Layout")
  const dates = ctx.GetService("I18n")
  const theme = ctx.GetService("Theme")
  const providerLogo = ctx.GetService("Store").Value("provider-logo", false)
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

  server.OnEvent("credential.switched").Connect(event => {
    if (!current || event.serverId !== current.server) return
    const data = event.data?.data ?? event.data
    if (data?.integrationID !== "google-ai-plan" && data?.integrationID !== "mistral") return
    // Replace the state so a pending read for the previous account can't overwrite the new one.
    current = null
    stateFor(event.serverId)
    changed.Fire()
  })

  setInterval(() => {
    if (current) {
      refresh(current, false)
      changed.Fire()
    }
  }, 60000)

  function refreshButton(state) {
    return ui.row({ ...button, h: 26, key: "refresh", label: "Refresh quotas", help: "Refresh quotas",
      onPress: () => { refresh(state, true); changed.Fire() } }, [
      ui.icon("refresh", { size: 14, color: state.pending ? "icon-base" : "icon-weak" }),
    ])
  }

  ctx.AddSetting({
    id: "provider-logo", title: "Show provider logo",
    description: "Show the provider logo next to the quota percentage in the session header.",
    keywords: "quota header icon slashes",
    render: view => ui.switch({
      key: "quota-provider-logo", label: "Show provider logo", checked: providerLogo.Get(),
      onChange: view.Handler(event => providerLogo.Set(event.checked === true)),
    }),
  })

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
        !props.compact && providerLogo.Get()
          ? ui.icon(logos[name], { size: 15, color: "icon-base" })
          : slashes(theme, best?.remaining),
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
      // The ledger adds 10px on both sides and half a pixel inside each border.
      const inner = Math.max(120, width - 2 * pad - 21)
      const bar = inner < 166 ? 0 : Math.min(112, Math.max(44, Math.round(inner * 0.22)))
      const panel = { checked: state.checked, dates, width: inner, bar, narrow: inner < 268, server, state, changed, scope }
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
        if (rows.length) sections.push(provider(name, rows, name === active, primary, selected, panel, toggle))
      }
      return ui.col({ key: "quota-details", w: "full", h: "full", pt: props.placement === "mobile" ? 0 : 6 }, [
        ui.col({ key: "quota-scroll", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true }, [
          ui.col({ w: "full", px: pad, pt: 10, gap: 10, pb: 18 }, sections),
        ]),
        ui.box(divider),
        ui.row({ w: "full", align: "center", pl: pad, pr: pad - 6, py: 6, gap: 6, shrink: false }, [
          ui.text(updated, { ...muted, grow: 1, shrink: true, minW: 0, truncate: true }),
          refreshButton(state),
        ]),
      ])
    },
  })
})
