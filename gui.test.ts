import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"

const source = await Bun.file(import.meta.dir + "/gui/init.js").text()

function nodes(node) {
  return node ? [node, ...(node.children ?? []).flatMap(nodes)] : []
}

function texts(node) {
  return nodes(node).map(item => item.text).filter(Boolean)
}

function press(node, label: string) {
  const control = nodes(node).find(item => item.label?.startsWith(label))
  expect(control).toBeDefined()
  control.onPress()
}

async function windowFixture(plan?: object[], checked = Date.now(), extra?: object[]) {
  const ui = {
    text: (text, props) => ({ text, ...props }),
    metric: props => ({ kind: "metric", ...props }),
    icon: (icon, props) => ({ icon, ...props }),
    progressBar: props => props,
    chart: props => props,
    box: (props, children) => ({ ...props, children }),
    row: (props, children) => ({ ...props, children }),
    col: (props, children) => ({ ...props, children }),
  }
  const module = { exports: null as any }
  let sidebar, panel, indicator, tick, pending
  let session: { id: string; serverId: string; providerId?: string; usageProviderId?: string } | null = null
  const opened = []
  let offline = false
  const calls = []
  const rows = [
    ...(plan ?? [{ label: "ChatGPT", status: "Codex login required" }]),
    ...(extra ?? [
      { label: "Gemini Ultra", remaining: 0.3, reset: checked + 86400000 },
      { label: "Mistral Vibe", remaining: 0, reset: checked + 48 * 3600000 },
      { label: "Mistral API", remaining: 72, reset: checked + 48 * 3600000 },
    ]),
  ]
  runInNewContext(source, {
    module, require: name => name === "@opencode/ui" ? ui : { defineWindow: fn => fn },
    task: { defer: fn => { pending = Promise.resolve().then(fn) } },
    setInterval: fn => { tick = fn },
  })
  module.exports({
    GetService: name => ({
      Sessions: { Routed: () => session },
      Layout: { OpenPanel: id => opened.push(id) },
      I18n: { Date: (ms, style) => `${style}:${ms}` },
      Server: { RpcAsync: async (id, method, input, options) => {
        calls.push([id, method, input.refresh, options.server])
        if (offline) throw new Error("offline")
        return { ok: true, json: { output: { checked, rows } } }
      } },
    })[name],
    AddSlot: spec => {
      if (spec.at === "session.header") {
        expect(indicator).toBeUndefined()
        expect(spec.order).toBe(9)
        indicator = spec
        return
      }
      expect(spec.at).toBe("sidebar.footer")
      expect(sidebar).toBeUndefined()
      sidebar = spec
    },
    AddPanel: spec => {
      expect(spec.pane).toBe("side")
      expect(spec.title).toBe("Quota")
      expect(spec.icon).toBe("quota-gauge")
      expect(spec.mobile.icon).toBe(spec.icon)
      expect(panel).toBeUndefined()
      panel = spec
    },
    CreateSignal: () => ({ Fire() {} }),
  })
  const render = (server = "mini") => sidebar.render({}, { server })
  expect(JSON.stringify(render())).toContain("Checking quotas")
  await pending
  return { render, calls, tick, opened, finish: () => pending,
    badge: (props = {}) => indicator.render({}, { sessionId: "chat", active: true, ...props }),
    details: (sessionId = "chat", width = 440) => panel.render({}, { sessionId, width }),
    fail: () => { offline = true },
    route: (providerId: string, usageProviderId?: string, serverId = "mini") => {
      session = { id: "chat", serverId, providerId, usageProviderId }
    },
  }
}

test("the left sidebar starts collapsed and supports manual refresh", async () => {
  const { render, calls, tick, finish } = await windowFixture()
  const [toggle, reload] = render().children[0].children
  expect(render().children.length).toBe(1)
  expect(JSON.stringify(render())).toContain("Mistral Vibe 0%")
  toggle.onPress()
  expect(JSON.stringify(render())).toContain("<1%")
  expect(JSON.stringify(render())).toContain("Codex login required")
  toggle.onPress()
  expect(render().children.length).toBe(1)
  reload.onPress()
  await finish()
  tick()
  await finish()
  expect(calls.map(c => c[2])).toEqual([false, true, false])
})

test("clear previous percentages immediately on a server change", async () => {
  const { render, finish, calls, route } = await windowFixture()
  route("google-ai-plan")
  expect(JSON.stringify(render())).toContain("Gemini")
  expect(JSON.stringify(render("second"))).not.toContain("Gemini")
  await finish()
  expect(calls.at(-1)).toEqual(["local-quota", "summary", false, "second"])
})

test("sidebar uses the local RPC key for sidecar routes", async () => {
  const { render, finish, calls } = await windowFixture()
  render("sidecar")
  await finish()
  expect(JSON.stringify(render("sidecar"))).toContain("Mistral Vibe 0%")
  expect(calls.map(c => c[3])).toEqual(["mini", "local"])
})

test("sidebar shows both ChatGPT windows and resets", async () => {
  const { render, route } = await windowFixture([
    { label: "ChatGPT 5h", remaining: 80, reset: Date.now() + 3600000 },
    { label: "ChatGPT weekly", remaining: 31, reset: Date.now() + 86400000 },
  ])
  route("openai")
  expect(JSON.stringify(render())).toContain("ChatGPT weekly 31%")
  render().children[0].children[0].onPress()
  const sidebar = JSON.stringify(render())
  expect(sidebar).toContain("ChatGPT weekly")
  expect(sidebar).toContain("ChatGPT 5h")
  expect(sidebar).toContain("1h 0m")
  expect(sidebar).toContain("1d 0h")
})

test("switching conversations refocuses cached quotas and puts the provider first", async () => {
  const { render, route, calls } = await windowFixture([{ label: "ChatGPT weekly", remaining: 77 }])
  route("openai", "mistral")
  expect(JSON.stringify(render())).toContain("ChatGPT weekly 77%")
  route("google-ai-plan")
  expect(JSON.stringify(render())).toContain("Gemini Ultra <1%")
  route("", "mistral")
  expect(JSON.stringify(render())).toContain("Mistral Vibe 0%")
  render().children[0].children[0].onPress()
  const rows = JSON.stringify(render())
  expect(rows.indexOf("Mistral API")).toBeLessThan(rows.indexOf("ChatGPT weekly"))
  expect(rows).toContain("Gemini Ultra")
  expect(calls).toHaveLength(1)
})

test("missing or unsupported quotas never substitute another provider in a conversation", async () => {
  const { render, route } = await windowFixture()
  route("openai")
  expect(JSON.stringify(render())).toContain("ChatGPT —")
  route("other", "mistral")
  expect(JSON.stringify(render())).not.toContain("%")
})

test("the left shortcut opens the right panel and both share the local request", async () => {
  const { render, details, opened, route, finish, calls } = await windowFixture()
  expect(details()).toBeNull()
  route("mistral", undefined, "local")
  expect(details("previous")).toBeNull()
  const left = () => render("sidecar").children[0].children
  left()[0].onPress()
  const shortcut = left().find(item => item.label === "Open quota details")
  shortcut.onPress()
  expect(opened).toEqual(["details"])
  expect(JSON.stringify(details())).toContain("Checking quotas")
  await finish()
  const panel = JSON.stringify(details())
  expect(panel).toContain("Checked just now")
  expect(panel).toContain("Remaining")
  const sections = details().children[1].children[0].children
  expect(sections.map(section => section.key)).toEqual(["Mistral", "ChatGPT", "Gemini"])
  expect(sections[0].children[0].children[1].text).toBe("Current chat")
  expect(panel).toContain("Codex login required")
  expect(texts(details())).toContain("72%")
  expect(texts(details())).toContain("<1%")
  expect(texts(details())).toContain("2d 0h")
  expect(texts(details()).filter(text => text === "Resets")).toHaveLength(1)
  expect(panel).not.toContain("of time left")
  expect(calls.map(c => c[3])).toEqual(["mini", "local"])
  press(details(), "Refresh quotas")
  left().at(-1).onPress()
  await finish()
  expect(calls.map(c => c[2])).toEqual([false, false, true])
})

test("pacing uses the check time and only known, unexpired windows", async () => {
  const checked = Date.now() - 3 * 60000
  const hour = 3600000
  const { route, details } = await windowFixture([
    { label: "ChatGPT weekly", remaining: 20, reset: checked + 84 * hour },
    { label: "ChatGPT 5h", remaining: 60, reset: checked + 3 * hour },
  ], checked, [
    { label: "Mistral Vibe 5h", remaining: 20, reset: checked + 6 * hour },
    { label: "Mistral Vibe week", remaining: 20, reset: checked - hour },
    { label: "Mistral API", status: "No quota data" },
  ])
  route("openai")
  const panel = JSON.stringify(details())
  expect(panel).toContain("Checked 3 min ago")
  expect(texts(details())).toContain(`monthDayTime:${checked + 21 * hour}`)
  expect(texts(details())).toContain("5.7 pts/day")
  expect(texts(details())).not.toContain("20 pts/hour")
  expect(panel).toContain("Reset due")
  expect(panel).toContain("API: No quota data")
  expect(panel).toContain(`monthDayTime:${checked + 84 * hour}`)
  expect(panel).toContain(`monthDayTimeZone:${checked + 84 * hour}`)
  press(details(), "Expand ChatGPT 5h")
  expect(texts(details())).toContain("20 pts/hour")
  expect(texts(details())).toContain("On track")
  expect(texts(details())).not.toContain("5.7 pts/day")
  press(details(), "Expand Mistral Vibe 5h")
  expect(texts(details())).not.toContain("Budget")
  press(details(), "Collapse Mistral Vibe 5h")
  expect(texts(details())).not.toContain("Resets")
})

test("the header indicator follows the routed provider and opens the quota panel", async () => {
  const { route, badge, calls, opened } = await windowFixture([
    { label: "ChatGPT 5h", remaining: 93 },
    { label: "ChatGPT weekly", remaining: 77, reset: Date.now() + 86400000 },
  ])
  expect(badge()).toBeNull()
  route("openai")
  expect(badge({ active: false })).toBeNull()
  expect(badge({ sessionId: "other" })).toBeNull()
  expect(badge().children[1]).toMatchObject({
    kind: "metric", text: "77%", value: 77, animate: true,
    size: 13, weight: 440, lineHeight: 20, tracking: -0.04, tabular: true, color: "text-faint",
  })
  expect(badge().label).toBe("ChatGPT weekly · 77% left")
  expect(badge().help).toContain("monthDayTimeZone:")
  expect(badge().children[0]).toMatchObject({ icon: "quota-gauge", size: 16, color: "icon-base" })
  expect(badge().cursor).toBeUndefined()
  badge().onPress()
  expect(opened).toEqual(["details"])
  route("mistral")
  expect(badge().children[1].text).toBe("0%")
  expect(badge().children[1].color).toBe("text-faint")
  expect(badge().children[0].icon).toBe("quota-gauge")
  route("google-ai-plan")
  expect(badge().children[1]).toMatchObject({ text: "<1%", value: 0.3 })
  route("other")
  expect(badge()).toBeNull()
  expect(calls).toHaveLength(1)
})

test("compact headers keep the clickable quota gauge and accessible percentage", async () => {
  const { route, badge, opened } = await windowFixture()
  route("mistral")
  const compact = badge({ compact: true })
  expect(compact.children.filter(Boolean)).toHaveLength(1)
  expect(compact.children[0].icon).toBe("quota-gauge")
  expect(compact.cursor).toBeUndefined()
  expect(compact.label).toBe("Mistral Vibe · 0% left")
  expect(compact.help).toContain("monthDayTimeZone:")
  compact.onPress()
  expect(opened).toEqual(["details"])
})

test("the header, sidebar, chart and Quota tab use the neutral theme", async () => {
  const checked = Date.now()
  const history = [{ checked: checked - 3600000, remaining: 15 }, { checked, remaining: 9 }]
  const { route, render, badge, details } = await windowFixture([
    { label: "ChatGPT weekly", remaining: 9, reset: checked + 86400000, history },
  ], checked)
  route("openai")
  press(render(), "Expand quotas")
  const views = JSON.stringify([render(), badge(), details()])
  expect(views).not.toContain('"cursor":')
  expect(views).not.toMatch(/status-danger|status-warning|accent|text-interactive|window-analytics/)
  expect(views).toContain('"tone":"neutral"')
  expect(nodes(details()).find(item => item.kind === "sparkline").series[0].color).toBe("icon-base")
  const icon = await Bun.file(import.meta.dir + "/gui/icons/quota-gauge.svg").text()
  expect(icon).toContain('stroke="currentColor"')
})

test("narrow panes keep reset details and changing providers restores the default row", async () => {
  const { route, details, calls } = await windowFixture()
  const narrow = () => details("chat", 260)
  route("mistral")
  expect(texts(narrow())).toContain("Time left")
  press(narrow(), "Expand Mistral API")
  expect(texts(narrow())).toContain("36 pts/day")
  route("google-ai-plan")
  expect(texts(narrow())).not.toContain("36 pts/day")
  expect(nodes(narrow()).some(item => item.label?.startsWith("Collapse Gemini Ultra"))).toBe(true)
  expect(calls).toHaveLength(1)
})

test("two unnamed plan limits can be opened independently across refreshes", async () => {
  const checked = Date.now()
  const { route, details, tick, finish } = await windowFixture([
    { label: "ChatGPT", remaining: 20, reset: checked + 86400000 },
    { label: "ChatGPT", remaining: 90, reset: checked + 2 * 86400000 },
  ], checked)
  route("openai")
  expect(texts(details())).toContain("Plan 1")
  expect(texts(details())).toContain("Plan 2")
  expect(texts(details())).toContain("20 pts/day")
  press(details(), "Expand ChatGPT 2")
  tick()
  await finish()
  expect(texts(details())).toContain("45 pts/day")
  expect(texts(details())).not.toContain("20 pts/day")
})

test("header indicator clears old readings while switching servers", async () => {
  const { route, badge, finish, calls } = await windowFixture()
  route("google-ai-plan")
  expect(badge().label).toContain("Gemini")
  route("openai", undefined, "local")
  expect(badge().children[1]).toMatchObject({ text: "…", animate: false })
  await finish()
  expect(badge().children[1]).toMatchObject({ text: "—", animate: false })
  expect(badge().help).toContain("Codex login required")
  expect(calls.at(-1)[3]).toBe("local")
})

test("monthly projections require six hours of observations, chart covers actual samples", async () => {
  const checked = Date.now()
  const hour = 3600000
  for (const hours of [1, 6]) {
    const history = [{ checked: checked - hours * hour, remaining: 80 }, { checked, remaining: 60 }]
    const { details, route } = await windowFixture([], checked, [
      { label: "Mistral Vibe", remaining: 60, reset: checked + 72 * hour, history },
    ])
    route("mistral")
    const panel = JSON.stringify(details())
    expect(texts(details())).toContain("20 pts/day")
    expect(texts(details())).toContain(`20 pts used · ${hours}h`)
    expect(panel).toContain('"kind":"sparkline"')
    expect(panel).toContain('"values":[80,60]')
    if (hours === 6) expect(panel).toContain(`monthDayTime:${checked + 18 * hour}`)
    else expect(panel).not.toContain("Est. empty")
  }
})

test("only project exhaustion before reset and after enough usage time", async () => {
  const checked = Date.now()
  const hour = 3600000
  const { details, route } = await windowFixture([
    { label: "ChatGPT 5h", remaining: 45, reset: checked + 4.9 * hour },
    { label: "ChatGPT weekly", remaining: 77, reset: checked + 2 * 24 * hour },
  ], checked)
  route("openai")
  const panel = JSON.stringify(details())
  expect(panel).toContain("May run out early")
  expect(panel).toContain("98% of time left")
  press(details(), "Expand ChatGPT weekly")
  expect(texts(details())).toContain("On track")
  expect(JSON.stringify(details())).toContain("29% of time left")
  expect(panel).not.toContain("Est. empty")
  expect(panel).not.toContain("sparkline")
})

test("the first reading shows the budget without inventing a trend", async () => {
  const checked = Date.now()
  const { details, route } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 77, reset: checked + 6 * 86400000,
    history: [{ checked, remaining: 77 }],
  }], checked)
  route("openai")
  const panel = JSON.stringify(details())
  expect(texts(details())).toContain("12.8 pts/day")
  expect(panel).toContain(`monthDayTime:${Math.round(checked + 86400000 * 77 / 23)}`)
  expect(panel).not.toContain("sparkline")
})

test("a failed refresh clears percentages and check time in both views", async () => {
  const { route, details, render, fail, finish } = await windowFixture()
  route("google-ai-plan")
  fail()
  press(details(), "Refresh quotas")
  await finish()
  expect(JSON.stringify(details())).toContain("Quota unavailable")
  expect(JSON.stringify(details())).not.toContain("Checked")
  expect(JSON.stringify(render())).not.toContain("%")
})
