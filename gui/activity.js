const ui = require("@opencode/ui")

const week = 7 * 86400000
const providers = {
  ChatGPT: ["openai", "OpenAI"],
  Gemini: ["google-ai-plan", "Google AI Plan"],
  Mistral: ["mistral", "Mistral"],
}

// OpenCode groups variants separately. Sum steps per model, keeping cached
// reads separate from fresh input. These figures span all projects and logins.
function totals(resource, provider) {
  const data = resource.json?.data ?? resource.json
  if (resource.status !== "ready" || !Array.isArray(data?.models)) return null
  const models = new Map()
  let steps = 0, input = 0, output = 0, cached = 0
  for (const item of data.models) {
    if (item?.model?.providerID !== provider) continue
    const id = item.model.id
    const tokens = item.tokens
    if (typeof id !== "string" || !id || ![item.steps, tokens?.input, tokens?.output, tokens?.cache?.read]
      .every(n => Number.isSafeInteger(n) && n >= 0)) return null
    if (!item.steps) continue
    models.set(id, (models.get(id) || 0) + item.steps)
    steps += item.steps
    input += tokens.input
    output += tokens.output
    cached += tokens.cache.read
  }
  const ranked = Array.from(models).sort((a, b) => b[1] - a[1])
  return { steps, input, output, cached, ranked, hasRecords: data.models.length > 0 }
}

module.exports = function activity(label, panel, styles) {
  const { checked, server, state, dates, changed } = panel
  const { muted, micro, metric, track } = styles
  const [provider, title] = providers[label.split(" ")[0]]
  const open = state.activity === provider
  const scope = "All " + title + " activity on this OpenCode server, across projects and accounts."
  const header = ui.row({
    role: "button", focusable: true, label: (open ? "Hide" : "Show") + " OpenCode activity for " + provider,
    w: "full", py: 5, gap: 6, align: "center", radius: 6, hoverTransition: 0.14, hover: "surface-hover", press: "surface-press", help: scope,
    onPress: () => { state.activity = open ? null : provider; changed.Fire() },
  }, [
    ui.text("OpenCode activity", { ...muted, color: "text-chrome", weight: "medium", grow: 1, shrink: true, minW: 0, wrap: true }),
    ui.text(panel.width < 210 ? "7 days" : "Last 7 days", micro),
    ui.icon(open ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
  ])
  if (!open) return header

  // The host caches each range per server and redraws when the read lands.
  const read = end => server.Resource("/api/experimental/session/stats?from=" + (end - week) + "&to=" + end + "&tools=none",
    checked, { server: state.server })
  const recent = read(checked)
  const prior = read(checked - week)
  const now = totals(recent, provider)
  const previous = totals(prior, provider)
  const body = [header]
  const number = n => dates.Number(n)
  // The host's compact formatter rounds to whole units.
  const compact = n => {
    const units = ["", "K", "M", "B", "T"]
    let index = 0
    while (n >= 999.95 && index < units.length - 1) {
      n /= 1000
      index++
    }
    return dates.Number(n, { maxFraction: 1 }) + units[index]
  }
  if (!now) {
    body.push(ui.text(recent.status === "loading" ? "Loading activity…" : "Activity unavailable", muted))
  } else {
    const help = dates.Date(checked - week, "monthDayTime") + " – " + dates.Date(checked, "monthDayTime")
    body.push(ui.text("All " + title + " accounts on this server.", { ...micro, w: "full", wrap: true, help: scope }))
    body.push(metric("Model steps", number(now.steps), help + " · Includes subagents."))
    if (previous?.hasRecords) body.push(metric("Previous 7 days", number(previous.steps),
      dates.Date(checked - 2 * week, "monthDayTime") + " – " + dates.Date(checked - week, "monthDayTime")))
    for (const [id, steps] of now.ranked) {
      body.push(ui.col({ key: id, w: "full", gap: 4, help: id + " · " + number(steps) + " steps" }, [
        ui.row({ w: "full", gap: 6 }, [
          ui.text(id, { ...muted, grow: 1, minW: 0, shrink: true, truncate: true }),
          ui.text(number(steps), { ...muted, tabular: true }),
        ]),
        track(100 * steps / now.steps),
      ]))
    }
    if (now.steps) {
      body.push(metric("Tokens in / out", compact(now.input) + " / " + compact(now.output),
        number(now.input) + " uncached input tokens · " + number(now.output) +
        " visible output tokens. Excludes reasoning and compaction."))
      if (now.cached) body.push(metric("Cache reads", compact(now.cached), number(now.cached) + " cached tokens"))
    }
  }
  return ui.col({ key: "activity", w: "full", gap: 6, pb: 4 }, body)
}
