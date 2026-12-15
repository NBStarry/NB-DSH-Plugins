# Team Board — Host / DSH 0.3.0 Contract

`fork-board` is the single Cordis plugin row (`@local/dsh-agent-team-fork` → `dist/host/index.js` + `dist/client.js`) layered cleanly on top of native DSH `0.3.0` `ctx.agentTeams` and `ctx.subagents`. It owns both the `teamBoard` Typert service and the toggleable Team management subsystem (`managementEnabled`, volatile). Import the browser-safe `remoteContribution` and codecs from `board/contract.js` in the Client source. Register the contribution as part of the Client mount; the Remote namespace is `teamBoard`, and each call has one named wire argument, `request`.

| Method | Request fields besides `sessionId` | Result |
| --- | --- | --- |
| `snapshot` | none | `Snapshot` |
| `watch` | none | stream of complete `Snapshot` values (image metadata only); immediate first frame, then about 100 ms coalescing |
| `readImage` | `imageId` | `ImageData` with `id`, `mediaType`, `filename`, `dataBase64`, `bytes` |
| `postUserMessage` | `message`, `mentions?`, `notify?` | `Snapshot` |
| `updateOverview` | `expectedRevision`, `title?`, `goal?`, `groups?` | `Snapshot` |
| `interruptMember` | `target` (not `lead`) | `Snapshot` |

An owner peer can read; only an owner with `interactions: 'answer'` can write. Pass a live or persisted Lead or teammate session ID (including nested depth ≥ 2 continuable subagents). `teamId` and `leadSessionId` identify the Team and its Lead. An unresolved ID, a non-Team session, or a non-catalog subagent returns an empty snapshot (`isTeam: false`, `writable: false`, null IDs); the watch stays subscribed and updates immediately when Agent Teamwork mode toggles or an Agent is created. Reads, overview edits and announcement-only posts do not resume cold Agents. A notifying post may explicitly resume the Lead; interruption requires a live, running teammate. Handle `team-board/revision-conflict` by refreshing the overview before editing again.

A snapshot contains `overview`, `posts`, `members`, `tasks`, `activity`, and `latestBoardSeq`. Members use native `id`, immutable `name` (slash-separated paths for depth ≥ 2, e.g. `developer/checker`), and optional `parentId` for nested navigation. Member `status` reflects live `agent.status === 'running'` (never session residency). `activity` is keyed by member/session ID and contains only running/approval flags, a tool name, an event label and a timestamp. `tasks` projects native `ctx.agentTeams.listTasks(root)` (with `archived: false`). Overview mutations do not modify native tasks.

The four Team-mode-scoped tools (`board_post`, `board_read`, `team_progress_update`, `team_progress_read`) are included via `ctx.tools.include` with `host: 'independent'` and are visible only when `ctx.agentTeams.isEnabled(agent)` is true. When `unifiedBoardMessaging` is enabled (default `true`, volatile), `send_message` is hidden and guarded in Team mode while remaining untouched in non-Team sessions.

`board_post` commits a public post before dispatching mentions via `ctx.subagents.sendMessage(sender, targetId, content, { signal })` (or `root.steer` for user -> `@lead`), and returns `{ post, delivered, skipped }`. Spawn briefs are recorded from successful `subagent` / `subagent_fork` tool outcomes without delivering the initial prompt again.

Lead and teammates can capture a workspace raster image with `team_progress_update({ snapshot: { path, caption?, groupId? } })` or attach up to four with `board_post({ message, images: [...] })`. Post attachments also appear in visual progress. Only PNG, JPEG, WebP, and GIF up to 4 MiB are accepted. Files are copied at capture time; replacing the source does not change earlier snapshots. The latest 40 visual snapshots are retained; an image is removed only when neither the timeline nor a retained post references it. `readImage` is owner-only, resolves both live and cold Teams, and never wakes an Agent. The snapshot/watch response and model tools return image metadata, not bytes or workspace paths.

The Host opens `local_team_board` v1 (`posts`, `overviews`, `images`) and, when `managementEnabled` is true, `local_team_roles` v1 (`members`), preserving 100% on-disk compatibility with `0.2.x` records.
