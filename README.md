# OpenCode Quota

See how much of your ChatGPT, Gemini Ultra and Mistral allowances you have
left in OpenCode Web and Desktop. Click the three slashes beside the context
counter to check reset times, compare your usage with the budget left for
the day and browse recent history.

## Install

Tested with OpenCode **v2.6.7** (GUI contract **1.22**). The plugin runs on
your OpenCode server and adds a panel to Web and Desktop. It has no TUI
component. OpenCode loads the plugin directly from the checkout.

1. Clone the repository on the machine running the OpenCode server:

   ```sh
   git clone https://github.com/angristan/opencode-quota.git
   cd opencode-quota
   pwd
   ```

2. Add the absolute path printed by `pwd` to `plugins` in the server's
   `~/.config/opencode/opencode.json` or `opencode.jsonc`. Keep your other
   [plugin entries](https://opencode.ai/docs/plugins/).

   ```json
   {
     "plugins": [
       "/absolute/path/to/opencode-quota"
     ]
   }
   ```

3. In each client, review **Subscription quota** under **Settings →
   Extensions → Plugins**. Allow `server-rpc` so the panel can fetch the
   quota summary. Open a conversation and click the slashes or choose
   **+ → Quota** in the right sidebar.

Only install server plugins you trust. This plugin reads credentials through
OpenCode and sends them to the corresponding provider over HTTPS. Anyone
with access to the quota RPC can see your usage and spending. See
[what gets stored](#refresh-and-history) before enabling it on a shared server.

## Connect your providers

- **Gemini Ultra** uses the active **Google AI Plan** OAuth connection.
  It shows the monthly coding allowance, separate from Antigravity.
- **Mistral** uses the active Mistral API key. It shows the Vibe and API
  budgets from [Mistral Billing](https://docs.mistral.ai/api/endpoint/beta/billing),
  including weekly and five-hour Vibe limits when available. Depending on
  your permissions, the budget can cover a seat or the organization.
- **ChatGPT** needs a separate configuration step below. You can leave
  this out if you only use Google or Mistral.

### ChatGPT without the Codex CLI

Use an OpenCode **Codex device code (legacy)** or **Codex browser (legacy)**
connection for the ChatGPT account and workspace you want to monitor.
The plugin reads that connection independently of the active inference login.

List the OpenAI OAuth connection labels and IDs on the server with `jq`:

```sh
opencode api get /api/integration/openai |
  jq -r '.data.connections[] | select(.type == "credential" and .method == "oauth") | [.label, .id] | @tsv'
```

The list can also include newer logins. Copy the ID of the legacy connection.
Replace the path entry from step 2 with this object, using your own path and
connection ID. Keep tokens out of the config.

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-quota",
      "options": {
        "codexConnection": "YOUR_CONNECTION_ID"
      }
    }
  ]
}
```

OpenCode handles sign-in and renewal. Update the ID if it changes after
reconnecting. The plugin reads ChatGPT's undocumented usage endpoint, which
may change. Plan usage can differ from an app-specific spending cap.

If you already use the official Codex CLI on the server, you can instead
set `"options": { "codex": true }` and omit `codexConnection`. The plugin
calls [`account/rateLimits/read`](https://developers.openai.com/codex/app-server/)
over stdio. The CLI account can differ from the OpenCode account. This
mode has no quota history for ChatGPT.

## Read the panel

The header shows the lowest remaining allowance for the conversation's
provider. The three slashes brighten from left to right as more quota
becomes available. Three dots mean there's no reading yet. Compact headers
show just the icon. Hover for the allowance and reset time.

The panel expands the lowest allowance first. Click another allowance to
see its details, or the open one to collapse it. Mistral Vibe and API share
a countdown when their reset times match.

**The bright bar shows quota left. The triangle shows time left** in a weekly
or five-hour window. If the bar stops short of the triangle, you've used
quota faster than an even pace. Hover over the meter for the percentage of
time left, or over the reset date for the time zone.

- **Using** is the average rate since the start of a weekly or five-hour
  window. For other allowances it starts at the first saved check. The rate
  appears after six hours, or after 30 minutes for a five-hour window.
- **Budget** divides the remaining percentage points by the time until reset.
  If you’re using more than the budget, slowing down would help the allowance
  last. Both rates switch to points per hour during the last day. The budget
  disappears in the last hour.
- **Spent** shows how much of a Mistral budget has been used, in the
  currency Mistral reports. **Est. spent** uses the initial monthly budget
  and percentage used when the exact amount is missing. This measures
  budget consumption; your invoice may differ.
- **Last time at this point** shows how much was left at about the same
  elapsed time in the previous window. It appears only when the plugin has
  a nearby reading for the same allowance and connection.

### Reading the charts

The solid line tracks remaining quota. The dashed line shows how much would
remain at an even pace: start with 100% at the beginning of a weekly or
five-hour window, or with the first observed balance for a monthly allowance,
and spend it steadily until reset. Below the dashed line means faster use.

The change above the chart includes gaps between checks. The line breaks
across gaps longer than 90 minutes. When the readings are too sparse or the
balance is unchanged, only the summary appears. The chart needs at least
four consecutive checks, 45 minutes of history and coverage of at least half
the displayed timespan. When the last day has enough readings, choose
**View 24h** to zoom in or **Full window** to restore the full summary.
The summary follows the selected range.

### OpenCode activity

Expand **OpenCode activity** to see model steps in the last seven days.
The preceding seven days appear when the server has records for that period.
The bars show each model’s share of recent steps.
The token counts separate uncached input, visible output and cache reads.
They exclude reasoning tokens and context compaction.

These are [OpenCode session statistics](https://github.com/anomalyco/opencode/blob/e78283a2217c8c7501c5b45a4687ab1781f8e8c2/packages/core/src/session/stats.ts)
for the provider across projects, accounts and subagents on the current
server. Mistral Vibe and API show the same provider activity. A step can
include a tool call, and a single prompt can involve many steps. Neither
steps nor token counts convert directly to subscription percentages. Other
apps can use the same allowance without appearing in OpenCode’s statistics.

## Refresh and history

The GUI checks once a minute while loaded. The server caches a summary in
memory for five minutes per location. The refresh button can request fresh
data after ten seconds. A cached response adds no chart points.

**Optional background sampling:** To keep collecting readings with all clients
closed, create one shell automation on the OpenCode server. Use the cron
schedule `*/15 * * * *` (every 15 minutes), a 45-second timeout and the
command below. It requires `opencode` and `jq` on the server's PATH.

```sh
opencode api post /api/rpc/local-quota/summary --data '{"input":{"refresh":true}}' |
  jq -e '(.data.output // .output // .data.json.output).rows | any(.history | length > 0)' >/dev/null
```

Installing the plugin doesn't create this schedule. The server must be
running to take readings. Missed readings cannot be reconstructed.

The plugin stores the current reset window (up to 32 days) and one adjacent
previous window per connection and allowance. It saves the first successful
reading in each quarter-hour and includes the latest live reading in the
chart. The second check shows the change.
Old samples are pruned on the next successful read, so disconnected
accounts can retain data. The optional CLI reader has no stable connection ID
and skips history.

The comparison uses a reading within 30 minutes of the target time, with
a tighter tolerance near the start. It skips the first 30 minutes and missed
windows. For the first monthly comparison the plugin infers the previous
start from the billing dates. Later comparisons use recorded reset boundaries.

Anyone with access to the server’s quota RPC can see current percentages,
reset times, spending where available, current readings and the comparable
previous percentage. The plugin uses OpenCode connection IDs as local storage
keys. It saves no credentials or conversation content. The GUI reads model
statistics on demand from the connected server, separately from the quota RPC.

## Verify the installation

Check the quota summary locally on the server. The output can contain private
usage and spending information:

```sh
opencode api post /api/rpc/local-quota/summary --data '{"input":{"refresh":false}}'
```

Run `bun test` in the checkout for the automated tests. They use simulated
provider responses and require no subscription credentials.

## Update or remove

To update, run `git pull --ff-only` in the checkout after reviewing the
changes. To disable the plugin, remove its entry from `plugins`. If you set
up background sampling, pause or delete that automation first.

## License

[MIT](LICENSE). The monochrome provider icons come from
[OpenCode v2.6.7](https://github.com/anomalyco/opencode/tree/v2.6.7/packages/ui/src/assets/icons/provider)
and retain their [original MIT notice](LICENSE.icons).
