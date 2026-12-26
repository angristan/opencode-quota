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

- **Budget** divides the remaining percentage points by the time until reset.
  It switches to an hourly rate during the last day and disappears in the last hour.
- **Est. empty** appears when steady use would exhaust an allowance before
  reset. The estimate uses average consumption since the window began. It
  needs six hours of a weekly window or 30 minutes of a five-hour window.
  Other budgets need at least six hours of local observations in the same period.
- **May run out early** flags a gap of at least one percentage point between
  quota left and time left in a known window when no date estimate is shown.
- The chart plots remaining quota against local time, spacing checks by the
  time between them. The vertical scale adjusts to the observed range.
  When all readings are equal, the panel shows “Unchanged” and the duration.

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

Each chart shows up to 24 hours for one connection, allowance and reset
period. The plugin saves the first reading in OpenCode’s local plugin storage,
then samples at most once every 30 minutes. The chart includes the latest live
reading. The second check shows the change; the chart appears once there are
at least three readings and the quota has changed. Old samples are pruned on the next
successful read of that allowance, so disconnected accounts can retain data.
The optional CLI reader has no stable connection ID and skips history.

Anyone with access to the server’s quota RPC can see current percentages,
reset times and recent readings. The plugin uses OpenCode connection IDs as
local storage keys. It saves no tokens or conversation content.

## Verify

Run `bun test` for synthetic provider, cache and GUI tests. For a live check
on a server where the plugin is active:

```sh
opencode api post /api/rpc/local-quota/summary --data '{"input":{"refresh":false}}'
```
