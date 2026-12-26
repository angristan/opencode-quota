const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const line = { size: 13, weight: "regular", lineHeight: 16, tracking: -0.04, color: "text-chrome" }
const muted = { size: 12, weight: "regular", lineHeight: 16, tracking: -0.02, color: "text-muted" }
const micro = { size: 11, weight: "regular", lineHeight: 14, tracking: 0.02, color: "text-muted" }
const button = {
  role: "button", focusable: true, cursor: "pointer", align: "center",
  hover: "surface-hover", press: "surface-press", radius: 5, h: 26, px: 6,
}

function percent(n) {
  if (n > 0 && n < 1) return "<1%"
  return Math.floor(n) + "%"
}

function resetTime(reset) {
  if (!reset) return ""
  const mins = Math.ceil((reset - Date.now()) / 60000)
  if (mins <= 0) return "Reset due"
  const hours = Math.floor(mins / 60)
  if (hours >= 24) return Math.floor(hours / 24) + "d " + (hours % 24) + "h"
  return (hours ? hours + "h " : "") + (mins % 60) + "m"
}

function quotaRow(row, dates) {
  const cells = [ui.text(row.label, {
    size: 12, color: "text-base", minW: 0, grow: 1, shrink: true, truncate: true,
  })]
  const layout = { w: "full", gap: 6, align: "center", minW: 0 }
  if (row.status) {
    cells.push(ui.text(row.status, muted))
    return ui.row(layout, cells)
  }
  if (row.reset) cells.push(ui.text(resetTime(row.reset), { ...muted, help: dates.Date(row.reset, "monthDayTimeZone") }))
  cells.push(ui.text(percent(row.remaining), {
    size: 12, weight: "medium", color: "text-chrome",
  }))
  return ui.col({ w: "full", gap: 4 }, [
    ui.row(layout, cells),
    ui.progressBar({ value: row.remaining, tone: "neutral", height: 3, w: "full" }),
  ])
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
    ui.text(label, { ...muted, grow: 1 }),
    ui.text(value, { ...muted, color: "text-chrome", tabular: true, minW: 0, shrink: true, wrap: true, textAlign: "end" }),
  ])
}

function budget(row, checked, dates) {
  if (!checked || !row.reset || row.reset <= Date.now() || row.remaining === 0) return []
  const left = row.reset - checked
  const length = windowLength(row.label)
  if (left <= 0 || (length && left > length)) return []

  const hints = []
  if (left >= hour) {
    const daily = left >= day
    const allowance = row.remaining * (daily ? day : hour) / left
    hints.push(metric("Budget", points(allowance) + (daily ? " pts/day" : " pts/hour"),
      "Percentage points you can use per " + (daily ? "day" : "hour") + " until reset at a steady pace."))
  }

  // With no known start time, use at least six hours of local observations.
  const first = row.history?.[0]
  const elapsed = length ? length - left : first ? checked - first.checked : 0
  const used = length ? 100 - row.remaining : first ? first.remaining - row.remaining : 0
  const enough = elapsed >= (length ? Math.min(length / 10, 6 * hour) : 6 * hour)
  const empty = enough && used > 0 ? checked + elapsed * row.remaining / used : null
  if (empty && empty < row.reset && empty > Date.now()) {
    hints.push(metric("Est. empty", dates.Date(Math.round(empty), "monthDayTime"),
      length ? "If average use since the start of this window continues."
        : "If average use since " + dates.Date(first.checked, "monthDayTime") + " continues."))
  } else if (length) {
    const early = row.remaining <= left / length * 100 - 1
    hints.push(metric("Pace", early ? "May run out early" : "On track",
      Math.round(left / length * 100) + "% of time left at the last check"))
  }
  return hints
}

function trend(row, dates) {
  const samples = row.history
  if (!samples || samples.length < 2) return null
  const first = samples[0]
  const last = samples[samples.length - 1]
  const spent = first.remaining - last.remaining
  const change = spent === 0 ? "Unchanged" : points(Math.abs(spent)) + (spent > 0 ? " pts used" : " pts added")
  const span = Math.floor((last.checked - first.checked) / 60000)
  const duration = span >= 60 ? Math.floor(span / 60) + "h" : span ? span + "m" : "<1m"
  return ui.row({ w: "full", align: "center", gap: 10,
    help: samples.length + " checks · " + dates.Date(first.checked, "monthDayTime") + " – " + dates.Date(last.checked, "monthDayTime"),
  }, [
    ui.col({ grow: 1, minW: 0, w: 0 }, [
      ui.chart({ kind: "sparkline", height: 20, range: [0, 100],
        series: [{ name: "Remaining (%)", color: "icon-base", values: samples.map(sample => sample.remaining) }],
      }),
    ]),
    ui.text(change + " · " + duration, { ...muted, tabular: true }),
  ])
}

function allowance(row, name, checked, dates, width, open, toggle, number) {
  const suffix = row.label.slice(name.length).trim()
  const title = name === "Gemini" ? "Monthly" : suffix === "weekly" ? "Weekly" : suffix || "Plan"
  const label = number ? title + " " + number : title
  if (row.status) {
    const prefix = name === "Mistral" && suffix ? label + ": " : ""
    return ui.text(prefix + row.status, { ...muted, px: 12, py: 9, wrap: true, w: "full" })
  }
  const exact = row.reset ? dates.Date(row.reset, "monthDayTimeZone") : ""
  const time = resetTime(row.reset)
  const value = percent(row.remaining)
  const barW = Math.min(88, Math.floor(width * 0.18))
  const children = [
    ui.row({
      role: "button", focusable: true, cursor: "pointer", w: "full", h: 34, px: 10, gap: 8, align: "center",
      hover: "surface-hover", press: "surface-press", onPress: toggle,
      label: (open ? "Collapse " : "Expand ") + row.label + (number ? " " + number : "") + ", " + value + " left",
      help: exact ? "Resets " + exact : row.label,
    }, [
      ui.icon(open ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
      ui.text(label, { ...line, grow: 1, shrink: true, minW: 0, truncate: true }),
      time && width >= 300 ? ui.text(time, { ...muted, tabular: true }) : null,
      width >= 240 ? ui.box({ w: barW, h: 3, radius: 1.5, fill: "surface-3", shrink: false },
        row.remaining > 0 ? [ui.box({ w: Math.max(2, Math.round(barW * row.remaining / 100)), h: 3,
          radius: 1.5, fill: "surface-inverse" })] : []) : null,
      ui.row({ w: 40, justify: "end", shrink: false }, [
        ui.text(value, { ...line, weight: "medium", tabular: true, noWrap: true }),
      ]),
    ]),
  ]
  if (open) {
    const details = []
    if (row.reset) {
      if (width < 300) details.push(metric("Time left", time))
      details.push(metric("Resets", dates.Date(row.reset, "monthDayTime"), exact))
    } else {
      details.push(metric("Resets", "Unknown"))
    }
    details.push(...budget(row, checked, dates), trend(row, dates))
    children.push(ui.col({ w: "full", pl: width < 300 ? 10 : 30, pr: 10, py: 9, gap: 6, fill: "surface-1" }, details))
  }
  return ui.col({ w: "full" }, children)
}

function providerSection(name, rows, active, checked, dates, width, selected, toggle) {
  const title = name === "Gemini" ? "Gemini Ultra" : name
  const items = []
  for (const row of rows) {
    if (items.length) items.push(ui.box({ w: "full", h: 0.5, fill: "border-weak" }))
    const matches = rows.filter(other => other.label === row.label)
    const number = matches.length > 1 ? matches.indexOf(row) + 1 : 0
    items.push(allowance(row, name, checked, dates, width, selected === row, () => toggle(row, number), number))
  }
  return ui.col({ key: name, w: "full", gap: 4 }, [
    ui.row({ w: "full", h: 20, align: "center", gap: 8 }, [
      ui.text(title, { ...muted, grow: 1, color: active ? "text-chrome" : "text-muted" }),
      active ? ui.text("Current chat", { ...micro, color: "text-faint" }) : null,
    ]),
    ui.col({ w: "full", radius: 6, clip: true, fill: "bg-base", border: "border-base", borderWidth: 0.5, pad: 0.5 }, items),
  ])
}

module.exports = plugin.defineWindow(ctx => {
  const server = ctx.GetService("Server")
  const sessions = ctx.GetService("Sessions")
  const layout = ctx.GetService("Layout")
  const dates = ctx.GetService("I18n")
  const changed = ctx.CreateSignal()
  let current = null
  let expanded = false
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
    // Sidebar routes use the internal server key. The RPC API uses "local".
    if (key === "sidecar") key = "local"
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

  function sidebar(state) {
    const session = sessions.Routed()
    const name = providerName(session)
    const focused = name ? state.rows.filter(row => row.label.startsWith(name)) : []
    const toggle = () => { expanded = !expanded; changed.Fire() }
    const header = [ui.text("Quota left", { size: 12, weight: "medium", color: "text-strong", grow: 1 })]
    if (!expanded) {
      const best = lowest(session ? focused : state.rows)
      if (best) header.push(ui.text(best.label + " " + percent(best.remaining), muted))
      else if (!state.rows.length) header.push(ui.text(state.pending ? "Checking quotas…" : "Unavailable", muted))
      else if (name) header.push(ui.text(name + " —", { ...muted, help: focused[0]?.status || "Unavailable" }))
    }
    header.push(ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 13, color: "icon-weak" }))
    const title = ui.row({ ...button, key: "toggle", grow: 1, minW: 0, gap: 5,
      label: expanded ? "Collapse quotas" : "Expand quotas", onPress: toggle }, header)
    const controls = [title]
    if (expanded && session) controls.push(ui.row({ ...button, key: "details",
      label: "Open quota details", help: "Open in right sidebar", onPress: () => layout.OpenPanel("details") },
      [ui.icon("layout-right", { size: 14, color: "icon-weak" })]))
    controls.push(refreshButton(state))
    const children = [ui.row({ w: "full", align: "center" }, controls)]
    if (expanded) {
      const rows = focused.length
        ? focused.concat(state.rows.filter(row => !row.label.startsWith(name)))
        : state.rows
      const body = rows.map(row => quotaRow(row, dates))
      if (!body.length) body.push(ui.text(state.pending ? "Checking quotas…" : "Quota unavailable", muted))
      children.push(ui.col({ w: "full", gap: 9, px: 6, pb: 6 }, body))
    }
    return ui.col({ w: "full", gap: 5, px: 6, py: 3 }, children)
  }

  ctx.AddSlot({
    id: "quotas", at: "sidebar.footer",
    render(_, props) { return sidebar(stateFor(props.server)) },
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
      return ui.row({ ...button, h: 28, radius: 6, gap: 8, label, help: label + reset + " · Open quota details",
        onPress: () => layout.OpenPanel("details", { sessionId: session.id }),
      }, [
        best ? ui.progressCircle({ appearance: "compact", size: 16, strokeWidth: 1.5,
          percentage: best.remaining, progress: "icon-base",
          track: "surface-4",
        }) : ui.icon("quota-gauge", { size: 14, color: "icon-weak" }),
        props.compact ? null : ui.text(text, {
          size: 13, weight: 440, lineHeight: 20, tracking: -0.04, tabular: true,
          color: "text-muted",
        }),
      ])
    },
  })

  ctx.AddPanel({
    id: "details", title: "Quota", icon: "quota-gauge", pane: "side",
    description: "Subscription allowances and reset times",
    mobile: { title: "Quota", kind: "menu", order: 65, icon: "quota-gauge" },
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
      const sections = []
      const scope = session.id + ":" + active
      if (selection?.scope !== scope) selection = null
      const selected = selection
        ? state.rows.filter(row => row.label === selection.label)[selection.index]
        : lowest(state.rows.filter(row => active && row.label.startsWith(active)))
      const toggle = (row, number) => {
        selection = { scope, label: selected === row ? null : row.label, index: number ? number - 1 : 0 }
        changed.Fire()
      }
      for (const name of order) {
        const rows = state.rows.filter(row => row.label.startsWith(name))
        if (rows.length) sections.push(providerSection(name, rows, name === active, state.checked, dates, width, selected, toggle))
      }
      return ui.col({ key: "quota-details", w: "full", h: "full", pt: props.placement === "mobile" ? 0 : 6 }, [
        ui.row({ w: "full", align: "center", px: pad, pt: 8, pb: 4, gap: 6 }, [
          ui.text("Remaining", { ...line, weight: "medium", grow: 1 }),
          ui.text(updated, { ...micro, shrink: true, minW: 0, truncate: true }),
          refreshButton(state),
        ]),
        ui.col({ key: "quota-scroll", w: "full", grow: 1, minH: 0, scrollY: true }, [
          ui.col({ w: "full", px: pad, pt: 4, gap: 12, pb: 18 }, sections),
        ]),
      ])
    },
  })
})
