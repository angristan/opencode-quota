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
  let session: { providerId?: string; usageProviderId?: string } | null = null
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
    GetService: name => name === "Sessions" ? { Routed: () => session } : ({ RpcAsync: async (id, method, input, options) => {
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
  return { render, calls, tick, finish: () => pending,
    route: (providerId: string, usageProviderId?: string) => { session = { providerId, usageProviderId } },
  }
}

test("only the sidebar registers, with collapse and manual refresh", async () => {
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
