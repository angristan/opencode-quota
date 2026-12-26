# Subscription quota for OpenCode

**Quota left** starts collapsed at the bottom of the left sidebar in Web and Desktop.
It shows the lowest remaining percentage for the current conversation’s provider.
Expand it to see all allowances and reset times, with that provider first.
Outside a conversation, the summary shows the lowest percentage across providers.

In a conversation, choose **+ → Quota** in the right sidebar or use **Open quota
details** in the expanded left sidebar. Refreshing either view updates both.
The **Quota** tab shows when each allowance resets and when the
plugin last checked. Hover over a reset time to see the time zone.

For weekly and five-hour limits, **May run out early** means the percentage of
quota left was at least one percentage point below the percentage of time left
at the last check. This assumes steady use. Monthly budgets have no pacing hint.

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

The GUI checks once a minute while loaded. The server caches a summary in
memory for five minutes per location. The refresh button can request fresh
data after ten seconds. Anyone with access to the server's plugin RPC can see
the summary. The plugin stores no credentials or usage history.

## Verify

Run `bun test` for synthetic provider, cache and GUI tests. For a live check
on a server where the plugin is active:

```sh
opencode api post /api/rpc/local-quota/summary --data '{"input":{"refresh":false}}'
```
