# `@local/dsh-agent-team-fork` (DSH 0.3.0+)

Single-row additive Swarm Discussion Board, Visual Progress, and Team Management extension layered cleanly on top of DeepSeek Harness `0.3.0` native `ctx.agentTeams` and `ctx.subagents`.

## Architecture (`0.3.0`)

DSH `0.3.0` ships native Agent Teams (`@deepseek-ai/dsh-agent-team`, `@deepseek-ai/dsh-tool-agent-team`, `@deepseek-ai/dsh-client-ui-agent-team`) on top of native `ctx.subagents`. This bundle disables **zero** upstream rows and inserts **one single Cordis row** (`fork-board` → `@local/dsh-agent-team-fork`) with **one Host bundle** (`dist/host/index.js`), **one Client bundle** (`dist/client.js`), and **one unified settings card** (`@local/dsh-agent-team-fork#fork-board`):

- **Swarm Team Board (`board/*`)** — always active on `fork-board`:
  - `teamBoard` Typert service backed by `local_team_board` StorageDomain v1 (`posts`, `overviews`, `images` — 100% backward-compatible with `0.2.3` records), workspace-contained raster image ingestion (`board/host-images.js`), cold/persisted session resolution (`sessionQuery.observeSession`), live member roster & activity tracking via `ctx.subagents.listDescendants`, and Team-mode-scoped tools (`board_post`, `board_read`, `team_progress_update`, `team_progress_read`).
  - `unifiedBoardMessaging` (volatile, default `true`): hides and guards `send_message` in Team mode so inter-agent messages flow publicly through `board_post`; non-Team sessions remain untouched, and toggling updates live agents immediately without restarting `teamBoard`.
- **Team Management (`management/*`)** — mounted inside the same `fork-board` fiber whenever `managementEnabled` (volatile, default `true`) is enabled:
  - Team-mode-scoped Lead/member guidance prompts (`coordinator` / `balanced` volatile settings), editable persistent teammate roles (`local_team_roles` StorageDomain v1, `team_roles` / `/team-roles`), failure reporting (`turn/end` error notices to live Lead), `team_hierarchy_status` / `/team-hierarchy`, `team_coordination_mode`, `wait_agent` guard/restriction, and `team_member_model` / `/team-model` (thin Lead-only wrapper over native `ctx.subagents.selectModel`, supporting live and cold teammates without waking).
  - Toggling `managementEnabled` off cleanly disposes all management tools, guards, restrictions, prompts, commands, listeners, and `local_team_roles` without interrupting `teamBoard`.
  - Non-Team sessions remain completely unaffected.
- **Client UI (`dist/client.js`, locale namespace `local.teamBoard`)**:
  - Swarm Team Board right-sidebar tab, conversation header shortcut, visual progress gallery & Lightbox, discussion feed & composer, and unified settings card (`@local/dsh-agent-team-fork#fork-board`).

## Build & Verification

Run from `forks/dsh-agent-team/` with `DSH_TEAM_TEST_RUNTIME` pointing to a DSH `0.3.0` checkout (never install `node_modules` inside `forks/dsh-agent-team/`):

```sh
export DSH_TEAM_TEST_RUNTIME=/path/to/dsh-v030-core
node scripts/build-host.mjs
node scripts/build-client.mjs
node --test board/tests/board.test.mjs management/tests/*.test.mjs tests/loader-topology.test.mjs
node scripts/check-package.mjs --strict
```
