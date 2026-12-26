# Subscription quota for OpenCode

**Quota left** appears at the bottom of the web and desktop sidebar. Expand it to
see the time until each reset and the percentage remaining. When a session has
quota data, the pill above the composer shows the lowest remaining percentage
for that provider. Select it to see all budgets.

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

ChatGPT is optional. Only enable `options.codex` on a trusted server with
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
