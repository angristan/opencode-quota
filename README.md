# opencode-quota

ChatGPT, Gemini Ultra and Mistral quotas in [OpenCode](https://opencode.ai/) v2 (Web and Desktop).

Click the quota indicator next to the context counter for reset times and usage history. Each bar shows how much quota is left. Expand an allowance to see how your usage compares with a steady pace until reset. The vertical tick marks the target balance.

<p align="center">
  <img src="docs/history.png" width="360" alt="Dark mode preview with sample ChatGPT weekly quota and usage history">
  <img src="docs/activity.png" width="360" alt="Light mode preview with sample Mistral spending and activity by model">
</p>

## Install

On the OpenCode server:

```sh
git clone https://github.com/angristan/opencode-quota.git ~/.config/opencode/opencode-quota
```

Add the plugin to `~/.config/opencode/opencode.json`:

```json
{
  "plugins": ["./opencode-quota"]
}
```

Enable **Subscription quota** in Settings → Extensions → Plugins.

Turn on **Show provider logo** there to replace `///` next to the percentage with the current provider’s logo. Compact headers and the Quota tab always show `///`.

Gemini uses your Google AI Plan login. Mistral uses your API key for both Vibe and API budgets.

On a shared server, anyone with access to the plugin's RPC can see usage and spending.

## ChatGPT

Connect **Codex browser (legacy)** or **Codex device code (legacy)** in OpenCode. You can keep your usual login for inference.

Find the legacy connection's ID:

```sh
opencode api get /api/integration/openai |
  jq -r '.data.connections[] | select(.method == "oauth") | [.label, .id] | @tsv'
```

Replace `"./opencode-quota"` in the `plugins` array with:

```json
{
  "package": "./opencode-quota",
  "options": { "codexConnection": "YOUR_CONNECTION_ID" }
}
```

This uses ChatGPT's undocumented usage endpoint. If you're already signed in with the Codex CLI, you can use `"options": { "codex": true }` instead. CLI mode skips ChatGPT history.

## Background sampling

To record usage while the app is closed, run this on the server every 15 minutes (`*/15 * * * *`):

```sh
opencode api post /api/rpc/local-quota/summary --data '{"input":{"refresh":true}}' >/dev/null
```

[MIT](LICENSE) · [OpenCode provider icons](LICENSE.icons)
