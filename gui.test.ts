import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"

const source = await Bun.file(import.meta.dir + "/gui/init.js").text()

async function windowFixture(serverId = "mini", plan?: object[]) {
  const ui = {
    text: (text, props) => ({ text, ...props }),
    icon: (icon, props) => ({ icon, ...props }),
    progressBar: props => props,
    row: (props, children) => ({ ...props, children }),
    col: (props, children) => ({ ...props, children }),
  }
  const module = { exports: null as any }
  let sidebar, pill, tick, pending
  const calls = []
  const rows = [
    ...(plan ?? [{ label: "ChatGPT", status: "Codex login required" }]),
    { label: "Gemini Ultra", remaining: 0.3 },
    { label: "Mistral Vibe", remaining: 0 },
    { label: "Mistral API", remaining: 72 },
  ]
  runInNewContext(source, {
    module, require: name => name === "@opencode/ui" ? ui : { defineWindow: fn => fn },
    task: { defer: fn => { pending = Promise.resolve().then(fn) } },
    setInterval: fn => { tick = fn },
  })
  module.exports({
    GetService: name => name === "Sessions"
      ? { Get: id => ({ serverId, providerId: id }) }
      : { RpcAsync: async (id, method, input, options) => {
        calls.push([id, method, input.refresh, options.server])
        return { ok: true, json: { output: { rows } } }
      } },
    AddSlot: spec => { sidebar = spec },
    AddComposerPill: spec => { pill = spec },
    CreateSignal: () => ({ Fire() {} }),
  })
  const render = (server = "mini") => sidebar.render({}, { server })
  expect(JSON.stringify(render())).toContain("Checking quotas")
  await pending
  return { render, pill, calls, tick, finish: () => pending }
}

test("sidebar and pill share a request, keep sub-percent limits and support manual refresh", async () => {
  const { render, pill, calls, tick, finish } = await windowFixture()
  expect(JSON.stringify(render())).toContain("<1%")
  expect(pill.show({ sessionId: "openai" })).toBeNull()
  expect(pill.show({ sessionId: "mistral" }).label).toBe("Mistral Vibe · 0% left")
  const [toggle, reload] = render().children[0].children
  toggle.onPress()
  expect(render().children.length).toBe(1)
  expect(JSON.stringify(pill.renderMenu({}, { sessionId: "mistral" }))).toContain("Codex login required")
  reload.onPress()
  await finish()
  tick()
  await finish()
  expect(calls.map(c => c[2])).toEqual([false, true, false])
})

test("clear previous percentages immediately on a server change", async () => {
  const { render, finish, calls } = await windowFixture()
  expect(JSON.stringify(render("second"))).not.toContain("Gemini")
  await finish()
  expect(calls.at(-1)).toEqual(["local-quota", "summary", false, "second"])
})

test("sidebar sidecar and composer local share one result", async () => {
  const { render, pill, finish, calls } = await windowFixture("local")
  render("sidecar")
  await finish()
  expect(pill.show({ sessionId: "mistral" }).label).toContain("Mistral")
  expect(JSON.stringify(render("sidecar"))).toContain("Gemini")
  expect(calls.map(c => c[3])).toEqual(["mini", "local"])
})

test("OpenAI composer shows the lowest ChatGPT window and lists both resets", async () => {
  const { render, pill } = await windowFixture("mini", [
    { label: "ChatGPT 5h", remaining: 80, reset: Date.now() + 3600000 },
    { label: "ChatGPT weekly", remaining: 31, reset: Date.now() + 86400000 },
  ])
  expect(pill.show({ sessionId: "openai" }).label).toBe("ChatGPT weekly · 31% left")
  const sidebar = JSON.stringify(render())
  expect(sidebar).toContain("1h 0m")
  expect(sidebar).toContain("1d 0h")
})
