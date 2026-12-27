# Subscription quota for OpenCode

In Web and Desktop, the percentage before the context counter shows the
lowest remaining allowance for the current conversation’s provider.
The three slashes in the header and Quota tab light up from left to right
as more quota becomes available. Three dots mean there’s no reading yet.
Compact headers show just the icon. Hover for the allowance and reset time, or click to open
**Quota** in the right sidebar. You can also choose **+ → Quota** there.
Refreshing the panel updates the header too.

The Quota panel opens the current provider’s lowest remaining allowance first.
Each bright slash represents a share of the remaining quota. For weekly and
five-hour limits, the triangle marks how much time is left in the window.
If the slashes stop short of the triangle, you’ve used quota faster than an
even pace. Click another allowance to see its details, or the open one to
collapse it. Hover over the meter for the percentage of time left, or over
the reset date for the time zone. Mistral Vibe and API share a countdown
when their reset times match.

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

The monochrome provider icons come from [OpenCode v2.6.7](https://github.com/anomalyco/opencode/tree/v2.6.7/packages/ui/src/assets/icons/provider)
([MIT license](LICENSE.icons)).

## Local setup

Add the absolute path of this directory to `plugins` in the OpenCode server's
global `opencode.json`. Keep the other entries. On each client, review the
**Subscription quota** GUI plugin in Settings → Extensions → Plugins. The GUI
requests `server-rpc` to fetch the summary. Remove the entry to disable it.

The server uses OpenCode's active Google AI Plan and Mistral connections.
It sends each credential only to its provider's fixed HTTPS endpoint. It reads
Google's monthly coding allowance and both budgets returned by
[Mistral Billing](https://docs.mistral.ai/api/endpoint/beta/billing). Mistral
permissions determine whether the figures represent a seat or the organization.

For ChatGPT, set `options.codexConnection` on the plugin entry to the OpenCode
connection ID for a **Codex device code (legacy)** or **Codex browser (legacy)**
login. Choose the same account and workspace as your inference login. The server
uses that connection to read the plan's rate limits from ChatGPT's undocumented
usage endpoint. OpenCode handles sign-in and renewal. The plugin never changes
the active login. After reconnecting, update the ID if it changed. Plan usage
can differ from an app-specific spending cap.

Alternatively, set `options.codex` to true on a trusted server with
the official Codex CLI installed and signed into the intended ChatGPT account.
The CLI account can differ from the OpenCode account. The plugin calls
[`account/rateLimits/read`](https://developers.openai.com/codex/app-server/)
over stdio. It never opens the Codex credentials file.

## Refresh and history

The GUI checks once a minute while loaded. The server caches a summary in
memory for five minutes per location. The refresh button can request fresh
data after ten seconds. A cached response adds no chart points.

For checks while clients are closed, the OpenCode server runs one **Quota
sampling** automation every 15 minutes (`*/15 * * * *`, Europe/Paris).
It runs this command with a 45-second timeout, without a model:

```sh
opencode api post /api/rpc/local-quota/summary --data '{"input":{"refresh":true}}' |
  jq -e '(.data.output // .output // .data.json.output).rows | any(.history | length > 0)' >/dev/null
```

The schedule belongs to the server and is separate from plugin installation.
Pause or delete it before removing the plugin. The server must be running;
missed readings cannot be reconstructed.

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

## Verify

Run `bun test` for synthetic provider, cache and GUI tests. For a live check
on a server where the plugin is active:

```sh
opencode api post /api/rpc/local-quota/summary --data '{"input":{"refresh":false}}'
```
