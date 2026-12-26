# Subscription quota for OpenCode

**Quota left** starts collapsed at the bottom of the left sidebar in Web and Desktop.
It shows the lowest remaining percentage for the current conversation’s provider.
Expand it to see all allowances and reset times, with that provider first.
Outside a conversation, the summary shows the lowest percentage across providers.

The gauge and percentage before the context counter show the current
provider’s remaining quota even with both sidebars closed. Compact headers
show just the gauge. Hover for the allowance and reset time, or click to open
**Quota**. You can also choose **+ → Quota** or use **Open quota details**
in the expanded left sidebar. Refreshing any view updates them all.

The Quota panel lists allowances by provider. It opens the current provider’s
lowest remaining allowance by default. Click any row for its exact reset time,
budget and history, or click it again to collapse it. Hover for the time zone.

- **Budget** divides the remaining percentage points by the time until reset.
  It switches to an hourly rate during the last day and disappears in the last hour.
- **Est. empty** appears when steady use would exhaust an allowance before
  reset. The estimate uses average consumption since the window began. It
  needs six hours of a weekly window or 30 minutes of a five-hour window.
  Other budgets need at least six hours of local observations in the same period.
- **May run out early** flags a gap of at least one percentage point between
  quota left and time left in a known window when no date estimate is shown.
- The small chart plots remaining quota from oldest to newest, one point per
  saved check. Hover over it for the time span. Gaps between checks can vary.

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
reading and appears after the second check. Old samples are pruned on the next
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
