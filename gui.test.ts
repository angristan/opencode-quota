import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"

const source = await Bun.file(import.meta.dir + "/gui/init.js").text()
const activitySource = await Bun.file(import.meta.dir + "/gui/activity.js").text()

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
    switch: props => ({ kind: "switch", ...props }),
    canvas: props => ({ kind: "canvas", ...props }),
    box: (props, children) => ({ ...props, children }),
    row: (props, children) => ({ ...props, children }),
    col: (props, children) => ({ ...props, children }),
  }
  const module = { exports: null as any }
  let panel, indicator, setting, tick, pending
  let session: { id: string; serverId: string; providerId?: string; usageProviderId?: string } | null = null
  const opened = []
  const listeners = new Map<string, (event: object) => void>()
  let offline = false
  const calls = []
  const reads = []
  const stats = [
    { status: "ready", json: { models: [] } },
    { status: "ready", json: { models: [] } },
  ]
  let rows = [
    ...(plan ?? [{ label: "ChatGPT", status: "Codex login required" }]),
    ...(extra ?? [
      { label: "Gemini Ultra", remaining: 0.3, reset: checked + 86400000 },
      { label: "Mistral Vibe", remaining: 0, reset: checked + 48 * 3600000 },
      { label: "Mistral API", remaining: 72, reset: checked + 48 * 3600000 },
    ]),
  ]
  const activity = { exports: null }
  runInNewContext(activitySource, { module: activity, require: () => ui })
  runInNewContext(source, {
    module, require: name => name === "@opencode/ui" ? ui : name === "./activity.js" ? activity.exports : { defineWindow: fn => fn },
    task: { defer: fn => { pending = Promise.resolve().then(fn) } },
    setInterval: fn => { tick = fn },
  })
  module.exports({
    GetService: name => ({
      Store: { Value: (name, value) => {
        expect(name).toBe("provider-logo")
        return { Get: () => value, Set: next => { value = next } }
      } },
      Theme: { Resolve: token => token === "icon-base" ? "#ccccccff" : "#000000ff" },
      Sessions: { Routed: () => session },
      Layout: { OpenPanel: id => opened.push(id) },
      I18n: {
        Date: (ms, style) => `${style}:${ms}`,
        Number: (value, fmt) => new Intl.NumberFormat("en-US", { ...fmt, maximumFractionDigits: fmt?.maxFraction }).format(value),
      },
      Server: {
        OnEvent: type => ({ Connect: fn => listeners.set(type, fn) }),
        Resource: (path, version, options) => {
          reads.push([path, version, options.server])
          return stats[path.includes("&to=" + checked + "&") ? 0 : 1]
        },
        RpcAsync: async (id, method, input, options) => {
          calls.push([id, method, input.refresh, options.server])
          if (offline) throw new Error("offline")
          return { ok: true, json: { output: { checked, rows } } }
        },
      },
    })[name],
    AddSetting: spec => { setting = spec },
    AddSlot: spec => {
      expect(spec.at).toBe("session.header")
      expect(indicator).toBeUndefined()
      expect(spec.order).toBe(9)
      indicator = spec
    },
    AddPanel: spec => {
      expect(spec.pane).toBe("side")
      expect(spec.title).toBe("Quota")
      expect(spec.icon).toBe("quota-slashes")
      expect(spec.mobile.icon).toBe(spec.icon)
      expect(panel).toBeUndefined()
      panel = spec
    },
    CreateSignal: () => ({ Fire() {} }),
  })
  const badge = (props = {}) => indicator.render({}, { sessionId: "chat", active: true, ...props })
  session = { id: "chat", serverId: "server-a", providerId: "openai" }
  expect(badge().label).toContain("Checking quotas")
  await pending
  session = null
  return { calls, tick, opened, stats, reads, finish: () => pending,
    switched: (data: object, serverId = "server-a") => listeners.get("credential.switched")?.({ serverId, data }),
    badge,
    logoSwitch: () => setting.render({ Handler: fn => fn }),
    tab: (sessionId = "chat") => panel.label({}, { sessionId }),
    details: (sessionId = "chat", width = 440) => panel.render({}, { sessionId, width }),
    fail: () => { offline = true },
    replace: (next: object[]) => { rows = next },
    route: (providerId: string, usageProviderId?: string, serverId = "server-a") => {
      session = { id: "chat", serverId, providerId, usageProviderId }
    },
  }
}

test("the header and right panel share scheduled and manual refreshes", async () => {
  const { badge, details, calls, tick, finish, route } = await windowFixture()
  expect(details()).toBeNull()
  route("mistral")
  expect(details("previous")).toBeNull()
  expect(badge().children[1].text).toBe("0%")
  const icons = nodes(details()).map(item => item.icon).filter(icon => icon?.startsWith("quota-"))
  expect(icons).toEqual(["quota-mistral", "quota-openai", "quota-google-ai-plan"])
  expect(texts(details())).not.toContain("Current provider")
  expect(nodes(details()).find(item => item.label?.startsWith("Collapse Mistral Vibe")).help).toContain("Current provider")
  expect(texts(details())).toContain("Limit reached")
  expect(texts(details())).toContain("Codex login required")
  expect(texts(details())).toContain("72%")
  expect(texts(details())).toContain("<1%")
  expect(texts(details())).toContain("Resets in 2d 0h")
  press(details(), "Refresh quotas")
  press(details(), "Refresh quotas")
  await finish()
  tick()
  await finish()
  expect(calls.map(c => c[2])).toEqual([false, true, false])
})

test("Google sign-in refreshes the header and panel without waiting for a timer", async () => {
  const { badge, details, route, switched, calls, replace, finish } = await windowFixture([], Date.now(), [
    { label: "Gemini Ultra", status: "Sign in again" },
  ])
  route("google-ai-plan")
  expect(texts(details())).toContain("Sign in again")
  switched({ integrationID: "google-ai-plan" }, "server-b")
  switched({ integrationID: "unrelated" })
  await finish()
  expect(calls).toHaveLength(1)

  replace([{ label: "Gemini Ultra", remaining: 0 }])
  switched({ data: { integrationID: "google-ai-plan" } })
  expect(badge().label).toContain("Checking quotas")
  await finish()
  expect(badge().label).toBe("Gemini Ultra · 0% left")
  expect(texts(details())).not.toContain("Sign in again")
  expect(calls).toHaveLength(2)
})

test("a switch during a refresh discards the previous account's balance", async () => {
  const { badge, route, tick, switched, replace, finish } = await windowFixture()
  route("mistral")
  tick()
  await Promise.resolve()
  replace([{ label: "Mistral Vibe", remaining: 62 }])
  switched({ integrationID: "mistral" })
  expect(badge().label).toContain("Checking quotas")
  await finish()
  expect(badge().label).toBe("Mistral Vibe · 62% left")
})

test("the panel can load independently of a supported header provider", async () => {
  const { badge, details, route, calls, finish } = await windowFixture()
  route("other", "openai", "local")
  expect(badge()).toBeNull()
  expect(texts(details())).toContain("Checking quotas…")
  await finish()
  expect(texts(details())).toContain("Gemini Ultra")
  expect(calls.at(-1)).toEqual(["local-quota", "summary", false, "local"])
})

test("switching conversations refocuses cached quotas and uses the lowest window", async () => {
  const { badge, details, route, calls } = await windowFixture([
    { label: "ChatGPT 5h", remaining: 80, reset: Date.now() + 3600000 },
    { label: "ChatGPT weekly", remaining: 31, reset: Date.now() + 86400000 },
  ])
  route("openai", "mistral")
  expect(badge().label).toBe("ChatGPT weekly · 31% left")
  expect(texts(details())).toContain("1h 0m")
  expect(texts(details())).toContain("1d 0h")
  expect(texts(details()).indexOf("Weekly")).toBeLessThan(texts(details()).indexOf("5h"))
  route("google-ai-plan")
  expect(badge().label).toBe("Gemini Ultra · <1% left")
  route("", "mistral")
  expect(badge().label).toBe("Mistral Vibe · 0% left")
  expect(calls).toHaveLength(1)
})

test("the summary explains the gap to even pace and keeps history collapsed until requested", async () => {
  const checked = Date.now()
  const day = 86400000
  const history = [3, 2, 1, 0].map(hours => ({ checked: checked - hours * 3600000, remaining: 91 + hours }))
  const { route, details, tick, finish, reads, calls } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 91, reset: checked + 0.932 * 7 * day, previousRemaining: 83, history,
  }], checked)
  route("openai")
  const narrow = () => details("chat", 224)
  for (const panel of [narrow(), details()]) {
    expect(texts(panel)).toContain("91%")
    expect(texts(panel)).toContain("2.2 pts over pace")
    expect(texts(panel)).toContain("Usage history")
    expect(texts(panel)).toContain("OpenCode activity")
    expect(texts(panel)).toContain("Target 93.2%")
    expect(texts(panel).some(t => t.includes("6d 12h"))).toBe(true)
    expect(texts(panel).join(" ")).not.toMatch(/Using|Budget|83% left|pts used/)
    expect(texts(panel)).not.toContain("Actual remaining")
    expect(nodes(panel).some(n => n.key === "history")).toBe(false)
  }
  press(narrow(), "Show usage history")
  expect(texts(details()).join(" ")).not.toMatch(/Last time at this point|83% left/)
  expect(texts(details())).toContain("Using")
  expect(texts(details())).toContain("Budget")
  expect(texts(details()).join(" ")).not.toMatch(/Since first check|pts? used|Last 3h/)
  expect(nodes(narrow()).some(n => n.key === "history")).toBe(true)
  expect(reads).toEqual([])
  expect(calls).toHaveLength(1)
  tick()
  await finish()
  expect(texts(details())).toContain("Using")
  press(details(), "Hide usage history")
  expect(texts(narrow())).not.toContain("Using")
  expect(nodes(details()).some(n => n.key === "history")).toBe(false)
})

test("pace text handles either direction, rounding, and a missing baseline", async () => {
  const checked = Date.now()
  const hour = 3600000
  for (const [remaining, message, color] of [
    [51, "1 pt under pace", "status-success"],
    [50.04, "On pace", "icon-weak"],
    [49, "1 pt over pace", "status-warning"],
  ] as const) {
    const { route, details } = await windowFixture([{
      label: "ChatGPT 5h", remaining, reset: checked + 2.5 * hour,
    }], checked)
    route("openai")
    expect(texts(details())).toContain(message)
    expect(nodes(details()).find(node => node.label?.startsWith("Collapse ChatGPT")).label).toContain(message)
    expect(nodes(details()).some(node => node.fill === color && node.w === 6)).toBe(true)
  }
  const { route, details } = await windowFixture([{ label: "ChatGPT weekly", remaining: 51 }], checked)
  route("openai")
  expect(texts(details()).join(" ")).not.toMatch(/over pace|under pace|On pace|Usage history/)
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
  press(details(), "Show usage history")
  const panel = JSON.stringify(details())
  expect(panel).toContain("Checked 3 min ago")
  expect(texts(details())).toContain("22.9 pts/day")
  expect(texts(details())).toContain("5.7 pts/day")
  expect(texts(details())).not.toContain("20 pts/hour")
  expect(panel).toContain("Reset due")
  expect(texts(details())).toContain("API")
  expect(texts(details())).toContain("No quota data")
  expect(panel).toContain(`monthDayTime:${checked + 84 * hour}`)
  expect(panel).toContain(`monthDayTimeZone:${checked + 84 * hour}`)
  press(details(), "Expand ChatGPT 5h")
  expect(texts(details())).toContain("On pace")
  press(details(), "Show usage history")
  expect(texts(details()).filter(text => text === "20 pts/hour")).toHaveLength(2)
  expect(texts(details())).not.toContain("5.7 pts/day")
  press(details(), "Expand Mistral Vibe 5h")
  expect(texts(details()).join(" ")).not.toMatch(/over pace|under pace|On pace|Usage history/)
  press(details(), "Collapse Mistral Vibe 5h")
  expect(nodes(details()).some(item => item.key === "remaining")).toBe(false)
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
  expect(badge().gap).toBe(6)
  expect(badge().children[0]).toMatchObject({ kind: "canvas", w: 12, h: 16 })
  expect(badge().children[0].shapes[2].color).toBe("#cccccc76")
  expect(badge().cursor).toBeUndefined()
  badge().onPress()
  expect(opened).toEqual(["details"])
  route("mistral")
  expect(badge().children[1].text).toBe("0%")
  expect(badge().children[1].color).toBe("text-faint")
  expect(badge().children[0].shapes[0].color).toBe("#cccccc38")
  route("google-ai-plan")
  expect(badge().children[1]).toMatchObject({ text: "<1%", value: 0.3 })
  route("other")
  expect(badge()).toBeNull()
  expect(calls).toHaveLength(1)
})

test("the header and tab light three slashes from left to right with remaining quota", async () => {
  const { route, badge, tab, calls } = await windowFixture([
    { label: "ChatGPT weekly", remaining: 50 },
  ], Date.now(), [
    { label: "Gemini Ultra", remaining: 100 },
    { label: "Mistral Vibe", remaining: 0 },
  ])
  for (const [provider, alpha] of [
    ["mistral", ["38", "38", "38"]],
    ["openai", ["ff", "9c", "38"]],
    ["google-ai-plan", ["ff", "ff", "ff"]],
  ] as const) {
    route(provider)
    const icon = badge().children[0]
    expect(icon.shapes.map(shape => shape.color)).toEqual(alpha.map(a => "#cccccc" + a))
    expect(icon.shapes[0]).toMatchObject({ kind: "line", from: [0.8, 13.2], to: [3.8, 2.8], width: 1.6, cap: "round" })
    expect(tab().children[0]).toEqual(icon)
    expect(badge({ compact: true }).children[0]).toEqual(icon)
  }
  expect(tab("previous").children[0].shapes.map(shape => shape.kind)).toEqual(["circle", "circle", "circle"])
  expect(calls).toHaveLength(1)
})

test("the provider logo switch replaces only the full header slashes and follows the session", async () => {
  const { route, badge, tab, logoSwitch, calls } = await windowFixture([{ label: "ChatGPT weekly", remaining: 62 }])
  route("openai")
  const slashes = badge().children[0]
  expect(logoSwitch()).toMatchObject({ kind: "switch", checked: false })
  logoSwitch().onChange({ checked: true })
  expect(logoSwitch().checked).toBe(true)
  expect(badge().children[0]).toMatchObject({ icon: "quota-openai", size: 15, color: "icon-base" })
  expect(badge().children[1].text).toBe("62%")
  expect(badge({ compact: true }).children[0]).toEqual(slashes)
  expect(tab().children[0]).toEqual(slashes)
  route("google-ai-plan")
  expect(badge().children[0].icon).toBe("quota-google-ai-plan")
  route("mistral")
  expect(badge().children[0].icon).toBe("quota-mistral")
  logoSwitch().onChange({ checked: false })
  expect(badge().children[0]).toEqual(tab().children[0])
  expect(calls).toHaveLength(1)
})

test("compact headers keep the clickable slashes and accessible percentage", async () => {
  const { route, badge, opened } = await windowFixture()
  route("mistral")
  const compact = badge({ compact: true })
  expect(compact.children.filter(Boolean)).toHaveLength(1)
  expect(compact.children[0].kind).toBe("canvas")
  expect(compact.cursor).toBeUndefined()
  expect(compact.label).toBe("Mistral Vibe · 0% left")
  expect(compact.help).toContain("monthDayTimeZone:")
  compact.onPress()
  expect(opened).toEqual(["details"])
})

test("the header, chart and Quota tab use the neutral theme", async () => {
  const checked = Date.now()
  const history = [
    { checked: checked - 3600000, remaining: 15 },
    { checked: checked - 2700000, remaining: 14 },
    { checked: checked - 1800000, remaining: 12 },
    { checked, remaining: 9 },
  ]
  const { route, badge, tab, details } = await windowFixture([
    { label: "ChatGPT weekly", remaining: 9, reset: checked + 86400000, history },
  ], checked)
  route("openai")
  press(details(), "Show usage history")
  const chart = nodes(details()).find(item => item.key === "history")
  const views = JSON.stringify([badge(), tab(), chart])
  expect(nodes(details()).some(item => item.fill === "status-warning")).toBe(true)
  expect(views).not.toContain('"cursor":')
  expect(views).not.toMatch(/status-danger|status-warning|status-success|accent|text-interactive|window-analytics/)
  expect(chart.shapes.find(s => s.kind === "polyline").color).toBe("icon-base")
  const icon = await Bun.file(import.meta.dir + "/gui/icons/quota-slashes.svg").text()
  expect(icon).toContain('stroke="currentColor"')
})

test("provider sections share a comparison scale and keep resets readable on narrow panels", async () => {
  const checked = Date.now()
  const { route, details } = await windowFixture([
    { label: "ChatGPT 5h", remaining: 100, reset: checked + 3600000 },
    { label: "ChatGPT weekly", remaining: 50, reset: checked + 86400000 },
  ], checked)
  route("openai")
  for (const width of [224, 320, 440]) {
    const panel = details("chat", width)
    const rows = nodes(panel).filter(item => /^(Expand|Collapse) /.test(item.label))
    const bars = rows.map(row => nodes(row).find(item => item.fill === "surface-3"))
    expect(texts(panel).filter(text => text === "ChatGPT")).toHaveLength(1)
    expect(rows.map(row => texts(row).find(text => text.endsWith("%")))).toEqual(["50%", "100%", "<1%", "0%", "72%"])
    expect(bars.every(bar => bar.w === bars[0].w)).toBe(true)
    expect(bars[0].children[0].w).toBe(Math.round(bars[0].w / 2))
    expect(bars[1].children[0].w).toBe(bars[1].w)
    expect(bars[2].children[0].w).toBeGreaterThan(0)
    expect(bars[3].children).toHaveLength(0)
    expect(texts(rows[0])).toContain(width === 224 ? "Resets in 1d 0h" : "1d 0h")
    expect(texts(panel).filter(text => text === "Resets in 2d 0h")).toHaveLength(1)
    expect(nodes(panel).filter(item => item.key === "remaining")).toHaveLength(1)
  }
})

test("narrow shared budgets label the remaining balance and show one countdown", async () => {
  const { route, details } = await windowFixture()
  route("mistral")
  const group = nodes(details("chat", 224)).find(n => n.key === "provider-Mistral")
  expect(texts(group.children[0])).toContain("Left")
  expect(texts(group).filter(s => s === "Resets in 2d 0h")).toHaveLength(1)
  expect(texts(group)).toContain("72%")
})

test("narrow panes keep reset details and changing providers restores the default row", async () => {
  const { route, details, calls } = await windowFixture()
  const narrow = () => details("chat", 260)
  route("mistral")
  expect(texts(narrow()).filter(text => text === "Resets in 2d 0h")).toHaveLength(1)
  expect(texts(narrow())).toContain("Resets in 1d 0h")
  press(narrow(), "Expand Mistral API")
  press(narrow(), "Show usage history")
  expect(texts(narrow())).toContain("36 pts/day")
  route("google-ai-plan")
  expect(texts(narrow())).not.toContain("36 pts/day")
  expect(nodes(narrow()).some(item => item.label?.startsWith("Collapse Gemini Ultra"))).toBe(true)
  expect(calls).toHaveLength(1)
})

test("compact hover covers the allowance and track without changing the spacing between rows", async () => {
  const { route, details } = await windowFixture()
  route("google-ai-plan")
  for (const action of ["Expand Mistral Vibe", "Collapse Mistral Vibe", "Expand Gemini Ultra"]) {
    const panel = details()
    const row = nodes(panel).find(item => item.label?.startsWith(action))
    expect(row).toMatchObject({
      role: "button", focusable: true, w: "full", py: 7, px: 10, radius: 6, hoverTransition: 0.14,
      hover: "surface-hover", press: "surface-press",
    })
    expect(nodes(row).filter(item => item.onPress)).toHaveLength(1)
    expect(nodes(row).some(item => item.revealOnHover)).toBe(false)
    expect(nodes(row).some(item => item.fill === "surface-3")).toBe(true)
    press(panel, action)
  }
})

test("detail hover extends past the labels and chevrons without shifting them", async () => {
  const { route, details } = await windowFixture()
  route("google-ai-plan")
  for (const section of ["usage history", "OpenCode activity"]) {
    for (const action of ["Show", "Hide"]) {
      const panel = details("chat", 260)
      const label = action + " " + section
      const row = nodes(panel).find(item => item.label?.startsWith(label))
      expect(row).toMatchObject({ hover: "surface-hover", press: "surface-press", px: 6, mx: -6 })
      expect(row.w).toBeUndefined()
      expect(nodes(panel).find(item => item.children?.includes(row)).align).toBe("stretch")
      press(panel, label)
    }
  }
})

test("Mistral shares only exact billing resets and keeps each window selectable", async () => {
  const checked = Date.now()
  const reset = checked + 2 * 86400000
  const vibe = { label: "Mistral Vibe", remaining: 95, reset }
  const api = { label: "Mistral API", remaining: 80, reset }
  const short = { label: "Mistral Vibe 5h", remaining: 45, reset: checked + 3600000 }
  const { route, details, tick, finish, replace } = await windowFixture([], checked, [vibe, api, short])
  route("mistral")
  const group = () => nodes(details()).find(item => item.key === "mistral-budgets")
  expect(texts(group())).toEqual(["Billing", "Resets in 2d 0h", "Vibe", "95%", "API", "80%"])
  expect(texts(details())).toContain("1h 0m")
  press(details(), "Expand Mistral API")
  press(details(), "Show usage history")
  expect(texts(group())).toContain("40 pts/day")
  expect(texts(group())).toContain(`monthDayTime:${reset}`)
  expect(texts(group()).filter(text => text.includes("2d 0h"))).toHaveLength(1)
  replace([vibe, { ...api, reset: reset - 1000 }, short])
  tick()
  await finish()
  expect(group()).toBeUndefined()
  expect(texts(details())).toContain(`monthDayTime:${reset - 1000}`)
  expect(texts(details())).toContain("2d 0h")
  replace([{ ...vibe, reset: undefined }, { ...api, reset: undefined }])
  tick()
  await finish()
  expect(group()).toBeUndefined()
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
  press(details(), "Show usage history")
  expect(texts(details())).toContain("20 pts/day")
  press(details(), "Expand ChatGPT 2")
  expect(texts(details())).not.toContain("Budget")
  press(details(), "Show usage history")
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
  expect(badge().children[0].shapes.map(shape => shape.kind)).toEqual(["circle", "circle", "circle"])
  await finish()
  expect(badge().children[1]).toMatchObject({ text: "—", animate: false })
  expect(badge().children[0].shapes[0]).toMatchObject({ kind: "circle", fill: "icon-weak" })
  expect(badge().help).toContain("Codex login required")
  expect(calls.at(-1)[3]).toBe("local")
})

test("monthly averages start after six hours, without an exhaustion prediction", async () => {
  const checked = Date.now()
  const hour = 3600000
  for (const hours of [1, 6]) {
    const history = [{ checked: checked - hours * hour, remaining: 80 }, { checked, remaining: 60 }]
    const { details, route } = await windowFixture([], checked, [
      { label: "Mistral Vibe", remaining: 60, reset: checked + 72 * hour, history },
    ])
    route("mistral")
    expect(texts(details()).includes("13.8 pts over pace")).toBe(hours === 6)
    const meter = nodes(details()).find(node => node.key === "remaining")
    if (hours === 6) {
      expect(meter.help).toContain("73.8% target remaining based on the first check")
      expect(meter.shapes.at(-1).from[0]).toBeCloseTo(3 + (meter.viewBox[0] - 6) * 0.8 * 72 / 78)
    } else {
      expect(meter.shapes.every(shape => shape.cap === "round")).toBe(true)
    }
    press(details(), "Show usage history")
    const panel = JSON.stringify(details())
    expect(texts(details())).toContain("20 pts/day")
    expect(texts(details())).not.toContain(`Last ${hours}h`)
    expect(nodes(details()).some(item => item.key === "history")).toBe(false)
    if (hours === 6) expect(texts(details())).toContain("80 pts/day")
    else expect(texts(details())).not.toContain("Using")
    expect(panel).not.toContain("Est. empty")
  }
})

test("a new window shows the budget before there is enough time for a useful rate", async () => {
  const checked = Date.now()
  const hour = 3600000
  const { details, route } = await windowFixture([
    { label: "ChatGPT 5h", remaining: 45, reset: checked + 4.9 * hour },
    { label: "ChatGPT weekly", remaining: 77, reset: checked + 2 * 24 * hour },
  ], checked)
  route("openai")
  press(details(), "Show usage history")
  const panel = JSON.stringify(details())
  expect(texts(details())).not.toContain("Using")
  expect(panel).toContain("98% of time left")
  press(details(), "Expand ChatGPT weekly")
  press(details(), "Show usage history")
  expect(texts(details())).toContain("4.6 pts/day")
  expect(JSON.stringify(details())).toContain("28.6% of time left")
  expect(panel).not.toContain("Est. empty")
  expect(nodes(details()).some(item => item.key === "history")).toBe(false)
})

test("the meter compares remaining quota to time left and history uses elapsed time", async () => {
  const checked = Date.now()
  const hour = 3600000
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 25, reset: checked + 84 * hour,
    history: [
      { checked: checked - 2 * hour, remaining: 55 },
      { checked: checked - 1.5 * hour, remaining: 50 },
      { checked: checked - 0.5 * hour, remaining: 42 },
      { checked, remaining: 25 },
    ],
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  const panel = details()
  const meter = nodes(panel).find(item => item.key === "remaining")
  expect(texts(panel)).not.toContain("50% of week left")
  expect(meter.help).toContain("50% of time left")
  const strokes = meter.shapes.filter(shape => shape.cap === "round")
  expect(strokes.filter(shape => shape.color === "icon-base")).toHaveLength(Math.round(strokes.length / 4))
  const tick = meter.shapes.at(-1)
  expect(tick.from[0]).toBeCloseTo(meter.viewBox[0] / 2)
  expect(tick.to[0]).toEqual(tick.from[0])
  const chart = nodes(panel).find(item => item.key === "history")
  expect(texts(panel).filter(text => text.startsWith("time:"))).toEqual([`time:${checked - 2 * hour}`, `time:${checked}`])
  const [a, b, , c] = chart.shapes.find(s => s.kind === "polyline").points
  expect((b[0] - a[0]) / (c[0] - a[0])).toBeCloseTo(0.25)
  expect(a[1]).toBeLessThan(c[1])
})

test("history labels both lines, aligns the scale and snaps to actual samples", async () => {
  const checked = Date.now()
  const day = 86400000
  const history = [[126, 94], [111, 93], [80, 92], [35, 91], [0, 91]]
    .map(([minutes, remaining]) => ({ checked: checked - minutes * 60000, remaining }))
  const { route, details, reads, calls } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 91, reset: checked + 0.932 * 7 * day, history,
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  for (const width of [224, 550]) {
    const view = () => details("chat", width)
    const chart = () => nodes(view()).find(node => node.key === "history")
    const axis = nodes(view()).find(n => n.key === "quota-axis")
    const grid = chart().shapes.filter(s => s.color === "border-weak")
    expect(texts(axis)).toEqual(["95%", "94%", "93%", "92%", "91%", "90%"])
    expect(grid.length).toBe(texts(axis).length)
    const line = chart().shapes.find(s => s.kind === "polyline")
    expect(line.points[0][1]).toBeCloseTo(grid[1].from[1])
    expect(line.points.at(-1)[1]).toBeCloseTo(grid[4].from[1])
    expect(texts(view()).join(" ")).toContain("Actual remaining 91% Target remaining 93.2%")
    chart().onPointerDown({ nx: 0.34 })
    expect(texts(view()).join(" ")).toContain("Actual remaining 92% Target remaining 94%")
    expect(texts(view())).toContain(`monthDayTime:${history[2].checked}`)
    expect(texts(view()).includes(`time:${checked}`)).toBe(width === 550)
    expect(chart().shapes.at(-1).center).toEqual(line.points[2])
    chart().onPointerMove({ nx: 1 })
    expect(texts(view())).toContain(`monthDayTime:${checked}`)
    chart().onHover({ entered: false })
    expect(texts(view())).toContain(`time:${checked}`)
    expect(texts(view()).join(" ")).toContain("Actual remaining 91% Target remaining 93.2%")
  }
  expect(reads).toEqual([])
  expect(calls).toHaveLength(1)
})

test("history axes stay within zero and 100 even for small changes and missing reset times", async () => {
  for (const [high, low, top, bottom] of [[100, 99.8, 100, 95], [0.8, 0, 5, 0], [100, 0, 100, 0]]) {
    const checked = Date.now()
    const history = [3, 2, 1, 0].map(i => ({ checked: checked - i * 900000, remaining: i ? high : low }))
    const { route, details } = await windowFixture([{ label: "ChatGPT weekly", remaining: low, history }], checked)
    route("openai")
    press(details(), "Show usage history")
    const panel = details()
    const labels = texts(nodes(panel).find(n => n.key === "quota-axis"))
    expect(labels[0]).toBe(top + "%")
    expect(labels.at(-1)).toBe(bottom + "%")
    expect(texts(panel)).not.toContain("Target remaining")
    expect(nodes(panel).find(n => n.key === "history").shapes.some(s => s.dash)).toBe(false)
  }
})

test("isolated readings can be inspected and the pointer follows refreshed data", async () => {
  const checked = Date.now()
  const hour = 3600000
  const point = hours => ({ checked: checked - hours * hour, remaining: 60 + hours })
  const history = [10, 9, 8, 7, 5, 3, 2, 1, 0].map(point)
  const row = { label: "ChatGPT weekly", remaining: 60, reset: checked + 72 * hour, history }
  const { route, details, tick, finish, replace } = await windowFixture([row], checked)
  route("openai")
  press(details(), "Show usage history")
  const chart = () => nodes(details()).find(node => node.key === "history")
  chart().onPointerMove({ nx: 0.5 + 2 / chart().viewBox[0] })
  expect(texts(details())).toContain(`monthDayTime:${point(5).checked}`)
  replace([structuredClone(row)])
  tick()
  await finish()
  expect(texts(details())).toContain(`monthDayTime:${point(5).checked}`)
  chart().onPointerMove({ nx: 0.6 })
  expect(texts(details())).toContain("No reading")
  replace([{ ...row, history: [10, 9, 8, 7, 5, 4, 3, 2, 1, 0].map(point) }])
  tick()
  await finish()
  expect(texts(details())).toContain(`monthDayTime:${point(4).checked}`)
  chart().onPointerMove({ nx: 0.6, inside: false })
  expect(texts(details())).toContain(`time:${checked}`)
})

test("a tiny allowance stays visible and a flat history needs no graph", async () => {
  const checked = Date.now()
  const { route, details } = await windowFixture([], checked, [{
    label: "Gemini Ultra", remaining: 0.3, reset: checked + 86400000,
    history: [3600000, 1800000, 0].map(offset => ({ checked: checked - offset, remaining: 0.3 })),
  }])
  route("google-ai-plan")
  press(details(), "Show usage history")
  const panel = details("chat", 240)
  const meter = nodes(panel).find(item => item.key === "remaining")
  expect(meter.shapes.filter(shape => shape.color === "icon-base")).toHaveLength(1)
  expect(meter.shapes.every(shape => shape.cap === "round")).toBe(true)
  expect(texts(panel)).toContain("<1%")
  expect(texts(panel)).not.toContain("Unchanged")
  expect(texts(panel)).toContain("Budget")
  expect(nodes(panel).some(item => item.key === "history")).toBe(false)
})

test("history needs a rate or a chart even when a previous balance is available", async () => {
  const checked = Date.now()
  const history = [3, 2, 1, 0].map(i => ({ checked: checked - i * 900000, remaining: 0 }))
  const row = { label: "ChatGPT weekly", remaining: 0, reset: checked + 86400000, previousRemaining: 0, history }
  const { route, details, replace, tick, finish } = await windowFixture([row], checked)
  route("openai")
  expect(texts(details())).not.toContain("Usage history")
  expect(texts(details())).toContain("OpenCode activity")
  replace([{ ...row, history: history.map((sample, i) => ({ ...sample, remaining: 3 - i })) }])
  tick()
  await finish()
  press(details(), "Show usage history")
  expect(nodes(details()).some(item => item.key === "history")).toBe(true)
  expect(texts(details())).not.toContain("Last time at this point")
  replace([row])
  tick()
  await finish()
  expect(texts(details())).not.toContain("Usage history")
})

test("a missing or failed selection never opens another allowance on refresh", async () => {
  const primary = { label: "ChatGPT weekly", remaining: 72 }
  const other = { label: "Mistral API", remaining: 61 }
  const { route, details, tick, finish, replace } = await windowFixture([primary], Date.now(), [other])
  route("openai")
  press(details(), "Expand Mistral API")
  for (const rows of [[primary], [primary, { label: other.label, status: "Unavailable" }]]) {
    replace(rows)
    tick()
    await finish()
    expect(nodes(details()).some(item => item.key === "remaining")).toBe(false)
    expect(texts(details())).toContain(rows.length === 1 ? "Mistral API is no longer reported." : "Unavailable")
  }
  replace([primary, other])
  tick()
  await finish()
  expect(nodes(details()).some(item => item.label?.startsWith("Collapse Mistral API"))).toBe(true)
})

test("a spent weekly quota keeps its time marker and tooltip", async () => {
  const checked = Date.now()
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 0, reset: checked + 84 * 3600000,
    history: [{ checked: checked - 3600000, remaining: 99.96 }, { checked, remaining: 0 }],
  }], checked)
  route("openai")
  expect(nodes(details()).find(item => item.key === "remaining").help).toContain("50% of time left")
  expect(texts(details())).toContain("Limit reached")
  expect(texts(details()).join(" ")).not.toMatch(/over pace|under pace|On pace/)
  expect(texts(details())).not.toContain("Usage history")
  expect(texts(details())).not.toContain("Budget")
  expect(nodes(details()).find(item => item.key === "remaining").shapes.at(-1)).toMatchObject({
    kind: "line", color: "text-chrome",
  })
  expect(nodes(details()).find(item => item.text === "0%").color).toBe("status-danger")
})

test("a known weekly window supports a rate from the first check", async () => {
  const checked = Date.now()
  const { details, route } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 77, reset: checked + 6 * 86400000,
    history: [{ checked, remaining: 77 }],
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  const panel = JSON.stringify(details())
  expect(texts(details())).toContain("12.8 pts/day")
  expect(texts(details())).toContain("23 pts/day")
  expect(panel).not.toContain("Est. empty")
  expect(nodes(details()).some(item => item.key === "history")).toBe(false)
})

test("a failed refresh clears percentages and check time in both views", async () => {
  const { route, details, badge, fail, finish } = await windowFixture()
  route("google-ai-plan")
  fail()
  press(details(), "Refresh quotas")
  await finish()
  expect(JSON.stringify(details())).toContain("Quota unavailable")
  expect(JSON.stringify(details())).not.toContain("Checked")
  expect(badge().children[1].text).toBe("—")
})

test("activity loads only on demand and compares adjacent weeks of the routed server", async () => {
  const checked = Date.now()
  const week = 7 * 86400000
  const { route, details, reads, stats, finish } = await windowFixture([
    { label: "ChatGPT weekly", remaining: 66, reset: checked + week / 2 },
  ], checked)
  route("openai")
  const model = (id, steps, providerID = "openai") => ({
    model: { id, providerID }, steps, tokens: { input: 100, output: 20, cache: { read: 10 } },
  })
  stats[0].json.models = [model("fast", 4), model("slow", 5), model("fast", 7), model("other", 100, "mistral")]
  stats[1].json.models = [model("fast", 42)]
  press(details(), "Show usage history")
  expect(texts(details())).toContain("Using")
  expect(reads).toEqual([])
  press(details(), "Show OpenCode activity")
  const panel = details()
  expect(reads).toEqual([checked, checked - week].map(end => [
    `/api/experimental/session/stats?from=${end - week}&to=${end}&tools=none`, checked, "server-a",
  ]))
  const activity = nodes(panel).find(item => item.key === "activity")
  expect(texts(activity)).toEqual([
    "OpenCode activity", "Last 7 days", "All OpenAI accounts on this server.",
    "Model steps", "16", "Previous 7 days", "42",
    "fast", "11", "slow", "5", "Tokens in / out", "300 / 60", "Cache reads", "30",
  ])
  expect(nodes(activity).find(item => item.fill === "surface-inverse").grow).toBeCloseTo(11 / 16)
  press(panel, "Expand Mistral API")
  expect(texts(details())).not.toContain("fast")
  press(details(), "Show OpenCode activity")
  expect(texts(details())).toContain("other")
  expect(texts(details())).not.toContain("fast")
  route("openai", "", "remote")
  details()
  await finish()
  expect(texts(details())).not.toContain("Model steps")
  press(details(), "Show OpenCode activity")
  details()
  expect(reads.at(-1)[2]).toBe("remote")
})

test("the token readout retains decimals for large counts and explains exclusions", async () => {
  const { route, details, stats } = await windowFixture()
  route("google-ai-plan")
  stats[0].json.models = [{
    model: { providerID: "google-ai-plan", id: "gemini" }, steps: 150,
    tokens: { input: 4523000, output: 1499000, reasoning: 2000, cache: { read: 999999 } },
  }]
  press(details(), "Show OpenCode activity")
  const view = details()
  expect(texts(view)).toContain("4.5M / 1.5M")
  expect(texts(view)).toContain("1M")
  expect(nodes(view).some(node => node.help?.includes("Excludes reasoning and compaction"))).toBe(true)
})

test("activity failure, missing previous data and zero steps leave quota usable", async () => {
  const { route, details, stats } = await windowFixture()
  route("google-ai-plan")
  press(details(), "Show OpenCode activity")
  stats[0].status = "loading"
  expect(texts(details())).toContain("Loading activity…")
  stats[0].status = "error"
  expect(texts(details())).toContain("Activity unavailable")
  expect(texts(details())).toContain("<1%")
  stats[0].status = "ready"
  expect(texts(details())).not.toContain("Previous 7 days")
  stats[1].status = "error"
  expect(texts(details())).not.toContain("Previous 7 days")
  expect(texts(details())).toContain("0")
  stats[0].json.models = [{ model: { providerID: "google-ai-plan", id: "gemini" }, steps: 2 }]
  expect(texts(details())).toContain("Activity unavailable")
  press(details(), "Hide OpenCode activity")
  expect(texts(details())).not.toContain("Activity unavailable")
})

test("an overnight gap keeps the rates without a misleading chart", async () => {
  const checked = Date.now()
  const minute = 60000
  const history = [[506, 98], [6, 94], [0, 93]].map(([offset, remaining]) => ({ checked: checked - offset * minute, remaining }))
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 93, reset: checked + (7 * 1440 - 566) * minute, history,
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  const panel = details()
  expect(texts(panel)).not.toContain("Last 8h 26m")
  expect(texts(panel)).toContain("17.8 pts/day")
  expect(texts(panel)).toContain("14.1 pts/day")
  expect(texts(details("chat", 224))).toContain("17.8 pts/day")
  expect(nodes(panel).some(n => n.key === "history")).toBe(false)
  expect(JSON.stringify(panel)).not.toMatch(/Est\. empty|Hourly use|Peak |90 min/)
  history.splice(2, 0, { checked: checked - 5 * minute, remaining: 94 })
  expect(nodes(details()).some(n => n.key === "history")).toBe(false)
})

test("an isolated overnight check keeps the morning curve without overlapping totals", async () => {
  const checked = Date.now()
  const history = [[600, 90], [90, 80], [75, 79], [60, 79], [45, 79], [30, 78], [15, 78], [5, 78], [0, 76]]
    .map(([minutes, remaining]) => ({ checked: checked - minutes * 60000, remaining }))
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 76, reset: checked + 6 * 86400000, history, previousRemaining: 82,
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  for (const width of [224, 440]) {
    const panel = details("chat", width)
    const plot = nodes(panel).find(n => n.key === "history")
    expect(plot?.label).toContain("80% to 76%")
    expect(plot.shapes.find(shape => shape.kind === "polyline").points).toHaveLength(8)
    expect(texts(panel).join(" ")).not.toMatch(/Since first check|Last 1h 30m|pts? used/)
    expect(texts(panel)).not.toContain("82% left")
    expect(texts(panel)).not.toContain("View 24h")
  }
})

test("a gap alone cannot make a short or flat run chartable", async () => {
  const checked = Date.now()
  for (const [minutes, balance] of [[44, 80], [45, 70], [45, 80]]) {
    const history = [[600, 99], [minutes, balance], [30, 70], [15, 70], [0, 70]]
      .map(([offset, remaining]) => ({ checked: checked - offset * 60000, remaining }))
    const { route, details } = await windowFixture([{
      label: "ChatGPT weekly", remaining: 70, reset: checked + 86400000, history,
    }], checked)
    route("openai")
    press(details(), "Show usage history")
    expect(nodes(details()).some(n => n.key === "history")).toBe(minutes >= 45 && balance !== 70)
  }
})

test("after a sparse start, retain both covered runs and leave the gap blank", async () => {
  const checked = Date.now()
  const history = [48, 8, 7, 6, 5, 3, 2, 1, 0]
    .map(hours => ({ checked: checked - hours * 3600000, remaining: 40 + hours }))
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 40, reset: checked + 3 * 86400000, history,
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  const plot = nodes(details()).find(n => n.key === "history")
  expect(plot.label).toContain("48% to 40%")
  expect(plot.shapes.filter(shape => shape.kind === "polyline").map(line => line.points.length)).toEqual([4, 4])
})

test("well covered history breaks at gaps, with a dashed even-use line on the same scale", async () => {
  const checked = Date.now()
  const hour = 3600000
  const history = [8, 7, 6, 5, 3, 2, 1, 0].map(offset => ({
    checked: checked - offset * hour, remaining: 50 + offset * 2,
  }))
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 50, reset: checked + 84 * hour, history,
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  const plot = nodes(details()).find(node => node.key === "history")
  const [a, b] = plot.shapes.filter(shape => shape.kind === "polyline")
  expect(a.points).toHaveLength(4)
  expect(b.points).toHaveLength(4)
  expect(a.points.at(-1)[0]).toBeLessThan(b.points[0][0])
  const guide = plot.shapes.find(shape => shape.dash)
  expect(guide.to[1]).toBeCloseTo(b.points.at(-1)[1])
  expect(guide.from[1]).toBeGreaterThan(a.points[0][1])
  expect(plot.label).toContain("window start")
  expect(texts(details())).toContain("Target remaining")
  plot.onPointerMove({ nx: 0.5 })
  expect(texts(details())).toContain("No reading")
  expect(texts(details()).join(" ")).toContain("Actual remaining — Target remaining —")
  plot.onHover({ entered: false })
  expect(texts(details())).not.toContain("No reading")
})

test("sparse older history shows the recent chart without a redundant zoom control", async () => {
  const checked = Date.now()
  const history = [[72, 90], [3, 60], [2, 58], [1, 57], [0, 55]]
    .map(([hours, remaining]) => ({ checked: checked - hours * 3600000, remaining }))
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 55, reset: checked + 86400000, history,
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  expect(texts(details())).not.toContain("View 24h")
  expect(nodes(details()).some(n => n.key === "history")).toBe(true)
})

test("show a usable last day automatically when the final run is flat", async () => {
  const checked = Date.now()
  const history = [[72, 90], [6, 60], [5, 58], [4, 56], [2, 55], [1, 55], [0.5, 55], [0, 55]]
    .map(([hours, remaining]) => ({ checked: checked - hours * 3600000, remaining }))
  const { route, details } = await windowFixture([{
    label: "ChatGPT weekly", remaining: 55, reset: checked + 86400000, history,
  }], checked)
  route("openai")
  press(details(), "Show usage history")
  const panel = details()
  expect(texts(panel)).not.toContain("View 24h")
  const plot = nodes(panel).find(n => n.key === "history")
  expect(plot.shapes.filter(shape => shape.kind === "polyline").map(line => line.points.length)).toEqual([3, 4])
})

test("a full month and a recent view use the same monthly baseline", async () => {
  const checked = Date.now()
  const day = 86400000
  const history = Array.from({ length: 3073 }, (_, i) => ({
    checked: checked - (3072 - i) * 900000, remaining: 100 - i / 32,
  }))
  const { route, details } = await windowFixture([], checked, [{
    label: "Gemini Ultra", remaining: 4, reset: checked + 2 * day, history,
  }])
  route("google-ai-plan")
  const view = () => details("chat", 224)
  press(view(), "Show usage history")
  const chart = () => nodes(view()).find(item => item.key === "history")
  const line = () => chart().shapes.find(shape => shape.kind === "polyline")
  const guide = () => chart().shapes.find(shape => shape.dash)
  expect(line().points).toHaveLength(3073)
  expect(guide().from[1]).toBeCloseTo(line().points[0][1])
  expect(chart().label).toContain("first check")
  expect(texts(view())).not.toContain("Last 32d 0h")
  chart().onPointerMove({ nx: 0 })
  expect(texts(view())).toContain(`monthDayTime:${history[0].checked}`)
  press(view(), "Show last 24 hours")
  expect(texts(view())).not.toContain(`monthDayTime:${history[0].checked}`)
  expect(texts(view()).join(" ")).not.toMatch(/Since first check|pts? used/)
  expect(line().points).toHaveLength(97)
  expect(guide().from[1]).toBeLessThan(line().points[0][1])
  press(view(), "Show full window")
  expect(line().points).toHaveLength(3073)
})

test("reported and estimated Mistral spend remain distinct", async () => {
  const { route, details } = await windowFixture([], Date.now(), [
    { label: "Mistral API", remaining: 80, spending: { used: 10, amount: 50, currency: "EUR", estimated: false } },
    { label: "Mistral Vibe", remaining: 95, spending: { used: 1, amount: 20, currency: "USD", estimated: true } },
  ])
  route("mistral")
  expect(texts(details())).toContain("Spent")
  expect(texts(details())).toContain("€10.00 / €50.00")
  press(details(), "Expand Mistral Vibe")
  expect(texts(details())).toContain("Est. spent")
  expect(texts(details())).toContain("$1.00 / $20.00")
})
