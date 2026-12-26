import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"

const source = await Bun.file(import.meta.dir + "/gui/init.js").text()

async function windowFixture(plan?: object[]) {
  const ui = {
    text: (text, props) => ({ text, ...props }),
    icon: (icon, props) => ({ icon, ...props }),
    progressBar: props => props,
    row: (props, children) => ({ ...props, children }),
    col: (props, children) => ({ ...props, children }),
  }
  const module = { exports: null as any }
  let sidebar, tick, pending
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
    GetService: () => ({ RpcAsync: async (id, method, input, options) => {
      calls.push([id, method, input.refresh, options.server])
      return { ok: true, json: { output: { rows } } }
    } }),
    AddSlot: spec => {
      expect(spec.at).toBe("sidebar.footer")
      expect(sidebar).toBeUndefined()
      sidebar = spec
    },
    CreateSignal: () => ({ Fire() {} }),
  })
  const render = (server = "mini") => sidebar.render({}, { server })
  expect(JSON.stringify(render())).toContain("Checking quotas")
  await pending
  return { render, calls, tick, finish: () => pending }
}

test("only the sidebar registers, with collapse and manual refresh", async () => {
  const { render, calls, tick, finish } = await windowFixture()
  expect(JSON.stringify(render())).toContain("<1%")
  const [toggle, reload] = render().children[0].children
  toggle.onPress()
  expect(render().children.length).toBe(1)
  expect(JSON.stringify(render())).toContain("Mistral Vibe 0%")
  toggle.onPress()
  expect(JSON.stringify(render())).toContain("Codex login required")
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

test("sidebar uses the local RPC key for sidecar routes", async () => {
  const { render, finish, calls } = await windowFixture()
  render("sidecar")
  await finish()
  expect(JSON.stringify(render("sidecar"))).toContain("Gemini")
  expect(calls.map(c => c[3])).toEqual(["mini", "local"])
})

test("sidebar shows both ChatGPT windows and resets", async () => {
  const { render } = await windowFixture([
    { label: "ChatGPT 5h", remaining: 80, reset: Date.now() + 3600000 },
    { label: "ChatGPT weekly", remaining: 31, reset: Date.now() + 86400000 },
  ])
  const sidebar = JSON.stringify(render())
  expect(sidebar).toContain("ChatGPT weekly")
  expect(sidebar).toContain("ChatGPT 5h")
  expect(sidebar).toContain("1h 0m")
  expect(sidebar).toContain("1d 0h")
})
