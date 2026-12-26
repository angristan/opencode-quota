import { Plugin } from "@opencode/plugin"
import { Schema } from "effect"
import { readPlan } from "./plan"
import { readCodex } from "./codex"
import { cached, collect } from "./quota"

const Row = Schema.Struct({
  label: Schema.String,
  remaining: Schema.optionalKey(Schema.Number),
  reset: Schema.optionalKey(Schema.Number),
  status: Schema.optionalKey(Schema.String),
})

export default Plugin.define({
  id: "local-quota",
  async setup(ctx) {
    const connectionID = ctx.options?.codexConnection
    const plan = typeof connectionID === "string" && connectionID
      ? () => readPlan(ctx.integration, connectionID)
      : ctx.options?.codex === true ? readCodex : undefined
    const read = cached(() => collect(async id => {
      const connection = await ctx.integration.connection.active(id)
      if (!connection || connection.type !== "credential") return
      const value = await ctx.integration.connection.resolve(connection)
      if (id === "google-ai-plan" && value?.type === "oauth" && value.methodID === "google") return value.access
      if (id === "mistral" && value?.type === "key") return value.key
    }, plan))
    await ctx.rpc.register({
      id: "local-quota",
      methods: {
        summary: {
          input: Schema.Struct({ refresh: Schema.Boolean }),
          output: Schema.Struct({ checked: Schema.Number, rows: Schema.Array(Row) }),
        },
      },
      events: {},
    }, { summary: async ({ refresh }) => read(refresh) })
  },
})
