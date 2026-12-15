# Swarm Team Board (`@local/dsh-agent-team-fork` 0.3.0): Client integration

In DSH `0.3.0-rc.2`, built-in `@deepseek-ai/dsh-client-ui-agent-team` and `@deepseek-ai/dsh-client-ui-subagent` own the Agent Teamwork mode toggle, shared-tasks Session panel, and subagent catalog. This plugin runs cleanly alongside them as an additive extension without replacing or disabling any built-in Client row:

- Locale namespace is `local.teamBoard` (never `agent-team`, avoiding duplicate namespace errors with built-in `ui-agent-team`). All eight dictionaries (`zh`, `en`, `ja`, `es`, `fr`, `de`, `ru`, `pt`) are registered via a disposable Cordis effect.
- Header shortcut (`conversation.session.header.actions`, `id: 'agent-team-board'`, `order: -18`) opens the native right-sidebar `team-board` tab for the current session. No legacy `agent-team` header popover is registered.
- Right-sidebar tab (`@local/dsh-agent-team-fork/board`, `kind: 'team-board'`) is registered only when `sidebarRight` and `sidebarRightTabs` are both available. Its **Overview** shows the goal (revision-checked edits), **Visual progress** gallery + filmstrip + Lightbox, progress groups, native tasks, live member activity (including nested subagent navigation via `member.parentId ?? leadId`), and milestones. Its **Discussion Board** has author/type filters, `@mention` highlighting (including nested slash paths like `@developer/checker`), inline image strips, unread counts, and a composer with optional mention notifications.
- `sessions.list` is observed for both `byId[id].running` and `projectionsBySession[id].values.agentTeam.enabled` changes so toggling native Agent Teamwork updates the Team Board immediately.
- `plugins.row.config` (`key: '@local/dsh-agent-team-fork#fork-board'`) mounts the unified `PolicyConfig` card for the single `fork-board` plugin row (`unifiedBoardMessaging` & `managementEnabled` switches plus Team-mode Lead/teammate prompt policy editing).

## Build

From the fork root, using the prepared DSH `0.3.0-rc.2` runtime checkout (no local `node_modules` installed):

```sh
DSH_TEAM_TEST_RUNTIME=/path/to/dsh-v030-core node scripts/build-client.mjs
DSH_TEAM_TEST_RUNTIME=/path/to/dsh-v030-core node --test --test-timeout=10000 packages/experimental/client-ui-agent-team/tests/fork-dom.spec.mjs packages/experimental/client-ui-agent-team/tests/board-dom.spec.mjs
```

The build script resolves `esbuild` from the runtime toolchain, bundles Client source, CSS modules, and the shared Board wire contract (`board/contract.js`), and emits a single `dist/client.js` artifact with factory ID `@local/dsh-agent-team-fork`. Embedded CSS is attached and cleaned up through a disposable Cordis effect.

Runtime externals stay strictly within `0.3.0` `PLATFORM_MODULES` (`react`, `react-dom`, `react/jsx-runtime`, `zod`, `@deepseek-ai/dsh-client-ui-primitives`).
