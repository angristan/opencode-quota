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

function quotaRow(row) {
  const cells = [ui.text(row.label, {
    size: 12, color: "text-base", minW: 0, grow: 1, shrink: true, truncate: true,
  })]
  const line = { w: "full", gap: 6, align: "center", minW: 0 }
  if (row.status) {
    cells.push(ui.text(row.status, muted))
    return ui.row(line, cells)
  }
  const tone = row.remaining <= 10 ? "danger" : row.remaining <= 25 ? "warning" : "accent"
  if (row.reset) cells.push(ui.text(resetTime(row.reset), { ...muted, help: "Time until reset" }))
  cells.push(ui.text(percent(row.remaining), {
    size: 12, weight: "medium", color: tone === "accent" ? "text-strong" : "status-" + tone,
  }))
  return ui.col({ w: "full", gap: 4 }, [
    ui.row(line, cells),
    ui.progressBar({ value: row.remaining, tone, height: 3, w: "full" }),
  ])
}

function lowest(rows, prefix) {
  let best = null
  for (const row of rows) {
    if (row.status || (prefix && !row.label.startsWith(prefix))) continue
    if (!best || row.remaining < best.remaining) best = row
  }
  return best
}

module.exports = plugin.defineWindow(ctx => {
  const server = ctx.GetService("Server")
  const sessions = ctx.GetService("Sessions")
  const changed = ctx.CreateSignal()
  let current = null
  let expanded = true

  function refresh(state, manual) {
    if (state.pending || current !== state) return
    state.pending = true
    task.defer(async () => {
      if (current !== state) return
      try {
        const res = await server.RpcAsync("local-quota", "summary", { refresh: manual }, { server: state.server })
        const result = res.ok && res.json && res.json.output
        state.rows = result && Array.isArray(result.rows) ? result.rows : []
      } catch {
        state.rows = []
      }
      state.pending = false
      if (current === state) changed.Fire()
    })
  }

  function stateFor(key) {
    // Sidebar routes use the internal server key. The RPC and session APIs use "local".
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

  function panel(state, collapsible) {
    const open = !collapsible || expanded
    const best = lowest(state.rows)
    const toggle = () => { expanded = !expanded; changed.Fire() }
    const header = [ui.text("Quota left", { size: 12, weight: "medium", color: "text-strong", grow: 1 })]
    if (!open && best) header.push(ui.text(best.label + " " + percent(best.remaining), muted))
    if (collapsible) header.push(ui.icon(open ? "chevron-down" : "chevron-right", { size: 13, color: "icon-weak" }))
    const title = collapsible
      ? ui.row({ ...button, key: "toggle", grow: 1, minW: 0, gap: 5,
          label: open ? "Collapse quotas" : "Expand quotas", onPress: toggle }, header)
      : ui.row({ grow: 1, px: 6 }, header)
    const reload = () => { refresh(state, true); changed.Fire() }
    const controls = [title, ui.row({ ...button, key: "refresh", onPress: reload,
      label: "Refresh quotas", help: "Refresh quotas" }, [
      ui.icon("refresh", { size: 14, color: state.pending ? "text-interactive" : "icon-weak" }),
    ])]
    const children = [ui.row({ w: "full", align: "center" }, controls)]
    if (open) {
      const body = state.rows.map(quotaRow)
      if (!body.length) body.push(ui.text(state.pending ? "Checking quotas…" : "Quota unavailable", muted))
      children.push(ui.col({ w: "full", gap: 9, px: 6, pb: 6 }, body))
    }
    return ui.col({ w: "full", gap: 5, px: 6, py: 3 }, children)
  }

  ctx.AddSlot({
    id: "quotas", at: "sidebar.footer",
    render(_, props) { return panel(stateFor(props.server), true) },
  })

  ctx.AddComposerPill({
    id: "quota",
    show(props) {
      const session = sessions.Get(props.sessionId)
      if (!session) return null
      const prefix = { openai: "ChatGPT", "google-ai-plan": "Gemini", mistral: "Mistral" }[session.providerId]
      if (!prefix) return null
      const best = lowest(stateFor(session.serverId).rows, prefix)
      if (!best) return null
      return { label: best.label + " · " + percent(best.remaining) + " left", title: "Subscription quotas" }
    },
    renderMenu(_, props) {
      const session = sessions.Get(props.sessionId)
      return session ? panel(stateFor(session.serverId), false) : null
    },
  })
})
