# External session bridge (`@local/dsh-external-bridge`)

Private local Unix-socket + Stdio MCP bridge enabling an external agent (such as Antigravity) to direct explicitly authorized DeepSeek Harness Desktop/Web sessions.

## Design & Security Boundaries

- **Explicit per-session authorization only:** Sessions are invisible and unreachable unless you explicitly click **外部控制 → 显式授权本会话** in that session's header. Authorization persists until you manually revoke it (individually or via **一键撤销全部授权**).
- **No session creation:** Neither the Host RPC nor the MCP server exposes any `create_session` tool. Only pre-existing ordinary, non-archived sessions can be authorized.
- **Default `steer`, supports `followup` and `cancel`:** `dsh_send` defaults to `mode: "steer"` (`agent.steer`) and supports `mode: "followup"`. `dsh_cancel_turn` stops a runaway turn (`agent.cancel`) and clears queued messages by default (`clearQueue: true`).
- **Delegated approval & question handling:** When `allowApproval` is enabled on an authorized session, `dsh_decide_approval` and `dsh_answer_question` race cleanly with the Desktop UI — whichever answers first wins and cancels the other.
- **Private Unix socket, no TCP ports:** Listens on a `0600` Unix Domain Socket inside a `0700` directory with an independent revocable 256-bit Bearer token (`bridge.token`, `0600`). Never reads or exposes DSH login credentials or model API keys.
- **Visible provenance:** Messages sent via MCP render with a `"来自外部 MCP"` badge above the user bubble.

## Antigravity MCP Setup

1. Install and enable `@local/dsh-external-bridge` in your DSH profile.
2. Open **Settings → 外部会话控制桥**, turn on the bridge, and copy the generated `mcp_config.json` snippet into `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "dsh-desktop": {
      "command": "node",
      "args": ["/path/to/plugins/external-bridge/mcp-server.mjs"],
      "env": {
        "DSH_BRIDGE_ENDPOINT": "/Users/<you>/.dsh/storages/dsh-external-bridge/endpoint.json"
      }
    }
  }
}
```

3. Open the specific DSH session you want to delegate and authorize it from the session header button.

## Tests

```sh
npm --prefix plugins/external-bridge test
```
