import { Plugin } from "@opencode/plugin"
import { Schema } from "effect"
import { selectPlan } from "./plan"
import { readCodex } from "./codex"
import { createSummary } from "./quota"

const Row = Schema.Struct({
  label: Schema.String,
  remaining: Schema.optionalKey(Schema.Number),
  previousRemaining: Schema.optionalKey(Schema.Number),
  spending: Schema.optionalKey(Schema.Struct({
    currency: Schema.String,
    amount: Schema.Number,
    used: Schema.Number,
    estimated: Schema.Boolean,
  })),
  reset: Schema.optionalKey(Schema.Number),
  status: Schema.optionalKey(Schema.String),
  history: Schema.optionalKey(Schema.Array(Schema.Struct({
    checked: Schema.Number,
    remaining: Schema.Number,
  }))),
})

export default Plugin.define({
  id: "local-quota",
  async setup(ctx) {
    const plan = selectPlan(ctx.integration, ctx.options, readCodex)
    const read = createSummary(ctx, plan)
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
