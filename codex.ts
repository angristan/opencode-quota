type Row = { label: string; remaining?: number; reset?: number; status?: string }
type Window = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null }
type Snapshot = { primary?: Window | null; secondary?: Window | null }
type Response = {
  id?: number
  method?: string
  error?: { message?: string }
  result?: { rateLimits?: Snapshot; rateLimitsByLimitId?: { codex?: Snapshot } }
}

function status(message: string): Row[] {
  return [{ label: "ChatGPT", status: message }]
}

function rows(result: Response["result"]): Row[] {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits
  const output: Row[] = []
  for (const window of [limits?.primary, limits?.secondary]) {
    if (!window || !Number.isFinite(window.usedPercent)) continue
    // A weekly-only account can report its week in the primary slot.
    const minutes = window.windowDurationMins
    let label = "ChatGPT"
    if (minutes && Number.isSafeInteger(minutes) && minutes > 0) {
      if (minutes === 10080) label += " weekly"
      else if (minutes % 60 === 0) label += ` ${minutes / 60}h`
      else label += ` ${minutes}m`
    }
    const row: Row = { label, remaining: Math.max(0, Math.min(100, 100 - window.usedPercent)) }
    const reset = window.resetsAt
    if (typeof reset === "number" && reset > 0 && Number.isSafeInteger(reset * 1000)) {
      row.reset = reset * 1000
    }
    output.push(row)
  }
  return output.length ? output : status("No quota available")
}

export async function readCodex(): Promise<Row[]> {
  try {
    // Resolve and run outside the active project, including its .codex settings.
    const cli = Bun.which("codex", { cwd: "/", PATH: process.env.PATH })
    if (!cli) return status("Codex CLI required")
    const child = Bun.spawn([cli, "app-server", "--listen", "stdio://"], {
      cwd: "/",
      detached: true,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    })
    const reader = child.stdout.getReader()
    const decoder = new TextDecoder()
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n")
    const deadline = setTimeout(() => void reader.cancel().catch(() => {}), 4000)
    try {
      send({
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "opencode_quota", version: "1.0.0" } },
      })
      await child.stdin.flush()
      let expected = 1
      let buffer = ""
      let bytes = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) return status("Quota unavailable")
        bytes += value.byteLength
        if (bytes > 1024 * 1024) return status("Quota unavailable")
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop()!
        for (const line of lines) {
          if (!line.trim()) continue
          const message: Response = JSON.parse(line)
          if (message.method || message.id !== expected) continue
          if (message.error) {
            const auth = /authentication required|not logged in|not signed in|unauthorized|sign in to/i
            return status(auth.test(message.error.message ?? "") ? "Sign in with Codex" : "Quota unavailable")
          }
          if (!message.result) return status("Quota unavailable")
          if (expected === 2) return rows(message.result)
          expected = 2
          send({ method: "initialized" })
          send({ id: 2, method: "account/rateLimits/read" })
          await child.stdin.flush()
        }
      }
    } finally {
      clearTimeout(deadline)
      // EOF normally stops app-server. Also bound shutdown for CLI wrappers and their children.
      const force = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          child.kill("SIGKILL")
        }
      }, 200)
      try {
        await child.stdin.end()
      } finally {
        await child.exited
        clearTimeout(force)
        await reader.cancel().catch(() => {})
      }
    }
  } catch {
    return status("Quota unavailable")
  }
}
