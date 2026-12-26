const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const muted = { size: 12, color: "text-muted" }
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

function toneFor(remaining) {
  return remaining <= 10 ? "danger" : remaining <= 25 ? "warning" : "accent"
}

function ink(remaining, normal = "text-strong") {
  const tone = toneFor(remaining)
  return tone === "accent" ? normal : "status-" + tone
}

function quotaRow(row, dates) {
  const cells = [ui.text(row.label, {
    size: 12, color: "text-base", minW: 0, grow: 1, shrink: true, truncate: true,
  })]
  const line = { w: "full", gap: 6, align: "center", minW: 0 }
  if (row.status) {
    cells.push(ui.text(row.status, muted))
    return ui.row(line, cells)
  }
  const tone = toneFor(row.remaining)
  if (row.reset) cells.push(ui.text(resetTime(row.reset), { ...muted, help: dates.Date(row.reset, "monthDayTimeZone") }))
  cells.push(ui.text(percent(row.remaining), {
    size: 12, weight: "medium", color: ink(row.remaining),
  }))
  return ui.col({ w: "full", gap: 4 }, [
    ui.row(line, cells),
    ui.progressBar({ value: row.remaining, tone, height: 3, w: "full" }),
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

function budget(row, checked, dates) {
  if (!checked || !row.reset || row.reset <= Date.now() || row.remaining === 0) return []
  const left = row.reset - checked
  const length = windowLength(row.label)
  if (left <= 0 || (length && left > length)) return []

  const hints = []
  if (left >= hour) {
    const daily = left >= day
    const allowance = row.remaining * (daily ? day : hour) / left
    hints.push(ui.text("Budget · " + points(allowance) + (daily ? " pts/day" : " pts/hour"), {
      ...muted, help: "Percentage points you can use per " + (daily ? "day" : "hour") + " until reset at a steady pace.",
    }))
  }

  // Use the entire window when known. Otherwise only project from observations
  // in this billing period, after at least six hours of recorded usage.
  const first = row.history?.[0]
  const elapsed = length ? length - left : first ? checked - first.checked : 0
  const used = length ? 100 - row.remaining : first ? first.remaining - row.remaining : 0
  const enough = elapsed >= (length ? Math.min(length / 10, 6 * hour) : 6 * hour)
  const empty = enough && used > 0 ? checked + elapsed * row.remaining / used : null
  if (empty && empty < row.reset && empty > Date.now()) {
    hints.push(ui.text("Est. empty · " + dates.Date(Math.round(empty), "monthDayTime"), {
      ...muted, wrap: true, color: "status-warning",
      help: length ? "If average use since the start of this window continues."
        : "If average use since " + dates.Date(first.checked, "monthDayTime") + " continues.",
    }))
  } else if (length) {
    const early = row.remaining <= left / length * 100 - 1
    hints.push(ui.text((early ? "May run out early" : "On track") + " · " + Math.round(left / length * 100) + "% of time left", {
      ...muted, wrap: true, color: early ? "status-warning" : "text-muted",
      help: "Compares the percentage left with the time left in this window at the last check.",
    }))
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
  return ui.row({ w: "full", align: "center", gap: 10,
    help: "Remaining quota by check · " + dates.Date(first.checked, "monthDayTime") + " – " + dates.Date(last.checked, "monthDayTime"),
  }, [
    ui.col({ grow: 1, minW: 0, w: 0 }, [
      ui.chart({ kind: "sparkline", height: 24, range: [0, 100],
        series: [{ name: "Remaining (%)", values: samples.map(sample => sample.remaining) }],
      }),
    ]),
    ui.text(change + " · " + samples.length + " checks", muted),
  ])
}

function comparison(groups) {
  return ui.col({ w: "full", gap: 6 }, [
    ui.text("Lowest remaining by provider", muted),
    ui.row({ w: "full", gap: 8 }, groups.map(({ name, rows }) => {
      const best = lowest(rows)
      return ui.col({ grow: 1, w: 0, minW: 0, gap: 3, help: best?.label || rows[0]?.status }, [
        ui.text(name, { ...muted, truncate: true }),
        ui.text(best ? percent(best.remaining) : "—", {
          size: 14, weight: "medium", tabular: true, color: best ? ink(best.remaining) : "text-muted",
        }),
      ])
    })),
  ])
}

function resetLabel(reset, dates, shared) {
  const remaining = resetTime(reset)
  const countdown = remaining === "Reset due" ? remaining
    : (shared ? "All reset in " : "Resets in ") + remaining
  return ui.text(countdown + " · " + dates.Date(reset, "monthDayTime"), {
    ...muted, wrap: true, help: dates.Date(reset, "monthDayTimeZone"),
  })
}

function detailRow(row, name, checked, dates, sharedReset) {
  const suffix = row.label.slice(name.length).trim()
  const label = name === "Gemini" ? "Monthly" : suffix === "weekly" ? "Weekly" : suffix || "Plan"
  if (row.status) {
    const prefix = name === "Mistral" && suffix ? label + ": " : ""
    return ui.text(prefix + row.status, { ...muted, wrap: true })
  }
  const tone = toneFor(row.remaining)
  const content = [
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ui.text(label, { grow: 1, size: 13, color: "text-base" }),
      ui.text(percent(row.remaining) + " left", {
        size: 13, weight: "medium", color: ink(row.remaining),
      }),
    ]),
    ui.progressBar({ value: row.remaining, tone, height: 6, w: "full" }),
  ]
  if (row.reset && !sharedReset) content.push(resetLabel(row.reset, dates, false))
  content.push(...budget(row, checked, dates), trend(row, dates))
  return ui.col({ w: "full", gap: 6 }, content)
}

function providerSection(name, rows, active, checked, dates) {
  const title = name === "Gemini" ? "Gemini Ultra" : name
  const heading = [ui.text(title, { size: 14, weight: "medium", color: "text-strong", grow: 1 })]
  if (active) heading.push(ui.text("Current chat", { ...muted, color: "text-interactive" }))
  const sharedReset = rows.length > 1 && rows[0].reset && rows.every(row => row.reset === rows[0].reset)
  return ui.col({ key: name, w: "full", gap: 13 }, [
    ui.row({ w: "full", align: "center" }, heading),
    ...rows.map(row => detailRow(row, name, checked, dates, sharedReset)),
    sharedReset ? resetLabel(rows[0].reset, dates, true) : null,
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
      ui.icon("refresh", { size: 14, color: state.pending ? "text-interactive" : "icon-weak" }),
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
          percentage: best.remaining, progress: ink(best.remaining, "accent"),
          track: best.remaining === 0 ? "status-danger-bg" : "surface-4",
        }) : ui.icon("window-analytics", { size: 14, color: "icon-weak" }),
        props.compact ? null : ui.text(text, {
          size: 13, weight: 440, lineHeight: 20, tracking: -0.04, tabular: true,
          color: best ? ink(best.remaining, "text-muted") : "text-muted",
        }),
      ])
    },
  })

  ctx.AddPanel({
    id: "details", title: "Quota", icon: "window-analytics", pane: "side",
    description: "Subscription allowances and reset times",
    mobile: { title: "Quota", kind: "menu", order: 65, icon: "window-analytics" },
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
      const groups = order.map(name => ({ name, rows: state.rows.filter(row => row.label.startsWith(name)) }))
        .filter(group => group.rows.length)
      const sections = groups.length > 1 ? [comparison(groups)] : []
      for (const { name, rows } of groups) {
        if (sections.length) sections.push(ui.box({ w: "full", h: 1, fill: "border-weak" }))
        sections.push(providerSection(name, rows, name === active, state.checked, dates))
      }
      return ui.col({ key: "quota-details", w: "full", h: "full", px: 16, pt: 10, gap: 12 }, [
        ui.row({ align: "center", w: "full" }, [
          ui.text(updated, { ...muted, grow: 1 }), refreshButton(state),
        ]),
        ui.col({ key: "quota-scroll", w: "full", grow: 1, minH: 0, scrollY: true }, [
          ui.col({ w: "full", gap: 18, pb: 18 }, sections),
        ]),
      ])
    },
  })
})
