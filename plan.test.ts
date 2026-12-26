import { expect, test } from "bun:test"
import { readPlan, selectPlan } from "./plan"
import { collect } from "./quota"

function integration(methodID = "chatgpt-headless") {
  return {
    get: async ({ integrationID }) => {
      expect(integrationID).toBe("openai")
      return { data: { connections: [
        { type: "credential", method: "oauth", id: "inference" },
        { type: "credential", method: "oauth", id: "usage" },
        { type: "credential", method: "key", id: "api" },
      ] } }
    },
    connection: {
      resolve: async ({ id }) => {
        expect(id).toBe("usage")
        return { type: "oauth", methodID, access: "fixture", metadata: { accountID: "fixture-account" } }
      },
    },
  } as unknown as Parameters<typeof readPlan>[0]
}

test("weekly-only quota from a separate device login, without switching inference", async () => {
  const rows = await readPlan(integration(), "usage", (async (url, opts) => {
    expect(url).toBe("https://chatgpt.com/backend-api/wham/usage")
    expect(opts.redirect).toBe("error")
    const headers = new Headers(opts.headers)
    expect(headers.get("authorization")).toBe("Bearer fixture")
    expect(headers.get("chatgpt-account-id")).toBe("fixture-account")
    return Response.json({
      rate_limit: {
        primary_window: { used_percent: 67, limit_window_seconds: 604800, reset_at: 1800000000 },
        secondary_window: null,
      },
      code_review_rate_limit: { primary_window: { used_percent: 99 } },
    })
  }) as typeof fetch)
  expect(rows).toEqual([{ label: "ChatGPT weekly", remaining: 33, reset: 1800000000000 }])
})

test("missing or incompatible connections never trigger a request or account fallback", async () => {
  const deny = (async () => { throw new Error("unexpected request") }) as typeof fetch
  for (const id of ["deleted", "api"]) {
    expect((await readPlan(integration(), id, deny))[0].status).toBe("Reconnect Codex")
  }
  expect((await readPlan(integration("chatgpt-token-sharing"), "usage", deny))[0].status).toBe("Codex login required")
})

test("browser login handles two limits and preserves empty and full windows", async () => {
  const rows = await readPlan(integration("chatgpt-browser"), "usage", (async () => Response.json({
    rate_limit: {
      primary_window: { used_percent: 100, limit_window_seconds: 18000 },
      secondary_window: { used_percent: 0, limit_window_seconds: 604800 },
    },
  })) as typeof fetch)
  expect(rows).toEqual([{ label: "ChatGPT 5h", remaining: 0 }, { label: "ChatGPT weekly", remaining: 100 }])
})

test("error bodies and invalid percentages cannot become quota data", async () => {
  for (const status of [200, 401, 403, 429]) {
    const rows = await readPlan(integration(), "usage", (async () => Response.json({
      detail: "private diagnostic", rate_limit: { primary_window: { used_percent: -2 } },
    }, { status })) as typeof fetch)
    expect(rows[0].status).toBeTruthy()
    expect(JSON.stringify(rows)).not.toContain("private")
    expect(rows[0].remaining).toBeUndefined()
  }
  const rows = await collect(async () => undefined, () => readPlan(integration(), "usage",
    (async () => { throw new Error("private diagnostic") }) as typeof fetch))
  expect(rows[0]).toEqual({ label: "ChatGPT", status: "Unavailable" })
})

test("only an absent connection option allows explicit CLI mode", async () => {
  const cli = async () => [{ label: "CLI" }]
  for (const codexConnection of ["", " ", null, 12, false, undefined]) {
    const read = selectPlan(integration(), { codex: true, codexConnection }, cli)
    expect(await read!()).toEqual([{ label: "ChatGPT", status: "Invalid connection" }])
  }
  expect(selectPlan(integration(), { codex: true }, cli)).toBe(cli)
  expect(selectPlan(integration(), {}, cli)).toBeUndefined()
})
