const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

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

  const daily = left >= day
  const allowance = row.remaining * (daily ? day : hour) / left
  const budget = left >= hour ? points(allowance) + (daily ? " pts/day" : " pts/hour") : null
  const first = row.history?.[0]
  const elapsed = length ? length - left : first ? checked - first.checked : 0
  const used = length ? 100 - row.remaining : first ? first.remaining - row.remaining : 0
  const enough = elapsed >= (length ? Math.min(length / 10, 6 * hour) : 6 * hour)
  const empty = enough && used > 0 ? checked + elapsed * row.remaining / used : null
  if (empty && empty < row.reset && empty > Date.now()) {
    return { budget, timeLeft, estimate: dates.Date(Math.round(empty), "monthDayTime"),
      help: length ? "If average use since the start of this window continues."
        : "If average use since " + dates.Date(first.checked, "monthDayTime") + " continues." }
  }
  if (!length) return { budget }
  return { budget, timeLeft, status: row.remaining <= timeLeft - 1 ? "May run out early" : "On track",
    help: percent(timeLeft) + " of time left at the last check" }
}

function history(row, dates, width) {
  const samples = row.history
  if (!samples || samples.length < 2) return null
  const first = samples[0]
  const last = samples[samples.length - 1]
  const span = last.checked - first.checked
  if (span <= 0) return null
  const spent = first.remaining - last.remaining
  const amount = points(Math.abs(spent))
  const change = spent === 0 ? "Unchanged"
    : amount + (amount === "1" ? " pt" : " pts") + (spent > 0 ? " used" : " added")
  const minutes = Math.floor(span / 60000)
  const duration = minutes >= 60 ? Math.floor(minutes / 60) + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "")
    : minutes ? minutes + "m" : "<1m"
  const help = samples.length + " checks · " + dates.Date(first.checked, "monthDayTime") + " – " + dates.Date(last.checked, "monthDayTime")
  const summary = metric("Last " + duration, change, help)
  if (samples.length < 3) return summary
  const values = samples.map(sample => sample.remaining)
  const low = Math.min(...values)
  const high = Math.max(...values)
  if (low === high) return summary

  // Keep the actual time between checks, including gaps while the client was closed.
  const height = high - low < 3 ? 26 : 48
  const spanY = Math.max(5, high - low)
  const pointsXY = samples.map(sample => [
    3 + (width - 6) * (sample.checked - first.checked) / span,
    4 + (height - 8) * (high - sample.remaining) / spanY,
  ])
  return ui.col({ w: "full", gap: 6, help }, [
    summary,
    ui.canvas({ key: "history", role: "img", label: help + ", " + change, help, w: "full", h: height, viewBox: [width, height], shapes: [
      { kind: "line", from: [0, height - 1], to: [width, height - 1], width: 1, color: "border-weak" },
      { kind: "polyline", points: pointsXY, width: 1.5, color: "icon-base", cap: "round" },
      { kind: "circle", center: pointsXY[pointsXY.length - 1], radius: 2.5, fill: "icon-base" },
    ] }),
    ui.row({ w: "full", justify: "between" }, [
      ui.text(dates.Date(first.checked, "time"), micro),
      ui.text(dates.Date(last.checked, "time"), micro),
    ]),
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

function detail(row, { checked, dates, width, shared }) {
  const { status, estimate, help, timeLeft, budget } = pace(row, checked, dates)
  const time = shared ? "" : resetTime(row.reset)
  const message = estimate && width >= 255 ? "Est. empty " + estimate : status
  return ui.col({ w: "full", gap: 10, px: 6, pb: 14 }, [
    ui.row({ w: "full", gap: 6, align: "center" }, [
      ui.text(percent(row.remaining), { ...line, weight: "medium", size: 23, lineHeight: 28, tracking: -0.5, tabular: true }),
      ui.text("left", { ...line, color: "text-muted", grow: 1, noWrap: true }),
      message ? ui.text(message, { ...muted, color: "text-chrome", help, shrink: true, minW: 0, wrap: true, textAlign: "end" }) : null,
    ]),
    meter(row.remaining, timeLeft, width),
    estimate && width < 255 ? metric("Est. empty", estimate, help) : null,
    metric(time && time !== "Reset due" ? "Resets in " + time : "Resets",
      row.reset ? dates.Date(row.reset, "monthDayTime") : "Unknown",
      row.reset ? dates.Date(row.reset, "monthDayTimeZone") : undefined),
    budget ? metric("Budget", budget, "Percentage points available at a steady pace until reset.") : null,
    history(row, dates, width),
  ])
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
    role: "button", focusable: true, w: "full", py: 12, px: 6, gap: 8, radius: 6,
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
  return ui.col({ key: label, w: "full" }, [summary, open ? detail(row, panel) : null])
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
      const panel = { checked: state.checked, dates, width: Math.max(120, width - 2 * pad) }
      const sections = []
      const scope = session.id + ":" + active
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
