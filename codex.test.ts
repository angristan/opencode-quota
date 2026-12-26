import { expect, test } from "bun:test"
import { chmod, mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"

// Run the reader with an isolated PATH and home, even if the host has a logged-in CLI.
async function fixture(response?: object | "hang" | "malformed") {
  const dir = await mkdtemp(join(import.meta.dir, ".codex-test-"))
  try {
    if (response !== undefined) {
      const cli = join(dir, "codex")
      await Bun.write(cli, `#!${process.execPath}
import { createInterface } from "node:readline"
if (process.cwd() !== "/" || process.argv.slice(2).join(" ") !== "app-server --listen stdio://") process.exit(1)
const reply = ${JSON.stringify(response)}
const methods = ["initialize", "initialized", "account/rateLimits/read"]
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line)
  if (msg.method !== methods.shift()) process.exit(2)
  if (msg.method === "initialize" && msg.params.clientInfo.name) {
    console.log(JSON.stringify({ id: msg.id, result: { userAgent: "fake" } }))
  }
  if (msg.method === "account/rateLimits/read") {
    console.error("private diagnostic")
    if (reply === "hang") {
      await Bun.write(process.env.HOME + "/server.pid", String(process.pid))
      setInterval(() => {}, 1000)
      break
    }
    if (reply === "malformed") { console.log("invalid response"); break }
    console.log(JSON.stringify({ method: "account/updated" }))
    console.log(JSON.stringify({ id: 90, result: {} }))
    const response = JSON.stringify({ id: msg.id, ...reply })
    process.stdout.write(response.slice(0, 6))
    await Bun.sleep(5)
    console.log(response.slice(6))
  }
}
`)
      await chmod(cli, 0o700)
    }
    const run = Bun.spawn([process.execPath, "-e", `
      import { readCodex } from "./codex.ts"
      console.log(JSON.stringify(await readCodex()))
    `], {
      cwd: import.meta.dir,
      env: { PATH: dir, HOME: dir, CODEX_HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [exit, out, err] = await Promise.all([run.exited, run.stdout.text(), run.stderr.text()])
    expect(exit).toBe(0)
    expect(err).toBe("")
    if (response === "hang") {
      const pid = Number(await Bun.file(join(dir, "server.pid")).text())
      expect(() => process.kill(pid, 0)).toThrow(/ESRCH|no such process/i)
    }
    return JSON.parse(out)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("missing CLI", async () => {
  expect(await fixture()).toEqual([{ label: "ChatGPT", status: "Codex CLI required" }])
})

const week = { usedPercent: 70, windowDurationMins: 10080, resetsAt: 1800000000 }
const weekly = { label: "ChatGPT weekly", remaining: 30, reset: 1800000000000 }

test("reads only the Codex bucket and handles split lines and unrelated messages", async () => {
  const codex = { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: null }, secondary: week }
  expect(await fixture({ result: { rateLimits: {}, rateLimitsByLimitId: { codex } } })).toEqual([
    { label: "ChatGPT 5h", remaining: 75 }, weekly,
  ])
})

test("weekly-only limits in either slot", async () => {
  for (const slot of ["primary", "secondary"]) {
    expect(await fixture({ result: { rateLimits: { [slot]: week } } })).toEqual([weekly])
  }
})

test("clamps percentages and skips invalid windows", async () => {
  const rateLimits = { primary: { ...week, usedPercent: 101 }, secondary: { usedPercent: "0" } }
  expect(await fixture({ result: { rateLimits } })).toEqual([{ ...weekly, remaining: 0 }])
})

test("signed out and API-key-only accounts", async () => {
  for (const name of ["codex account", "chatgpt"]) {
    const error = { code: -32600, message: `${name} authentication required to read rate limits` }
    expect(await fixture({ error })).toEqual([{ label: "ChatGPT", status: "Sign in with Codex" }])
  }
})

test("does not expose malformed output or RPC errors", async () => {
  const unavailable = [{ label: "ChatGPT", status: "Quota unavailable" }]
  expect(await fixture({ error: { message: "private diagnostic" } })).toEqual(unavailable)
  expect(await fixture("malformed")).toEqual(unavailable)
})

test("times out and stops a server that ignores EOF", async () => {
  expect(await fixture("hang")).toEqual([{ label: "ChatGPT", status: "Quota unavailable" }])
}, 7000)
