# Team Board — Host / Phase 2 contract

`fork-board` is a Host-only row (`@local/dsh-agent-team-fork/board`). Import the browser-safe `remoteContribution` and codecs from `board/contract.js` in the Client source. Register the contribution as part of the Client mount; the Remote namespace is `teamBoard`, and each call has one named wire argument, `request`.

| Method | Request fields besides `sessionId` | Result |
| --- | --- | --- |
| `snapshot` | none | `Snapshot` |
| `watch` | none | stream of complete `Snapshot` values (image metadata only); immediate first frame, then about 100 ms coalescing |
| `readImage` | `imageId` | `ImageData` with `id`, `mediaType`, `filename`, `dataBase64`, `bytes` |
| `postUserMessage` | `message`, `mentions?`, `notify?` | `Snapshot` |
| `updateOverview` | `expectedRevision`, `title?`, `goal?`, `groups?` | `Snapshot` |
| `interruptMember` | `target` (not `lead`) | `Snapshot` |

An owner peer can read; only an owner with `interactions: 'answer'` can write. Pass a live or persisted Lead or teammate session ID. `teamId` and `leadSessionId` identify the Team and its Lead. An unresolved ID or a non-Team subagent returns an empty snapshot (`isTeam: false`, `writable: false`, null IDs); the watch stays subscribed and can update after the Agent is created. Reads, overview edits and announcement-only posts do not resume cold Agents. A notifying post may explicitly resume the Lead; interruption requires a live, running teammate. Handle `team-board/revision-conflict` by refreshing the overview before editing again.

A snapshot contains `overview`, `posts`, `members`, `tasks`, `activity`, and `latestBoardSeq`. Members use native `id` and immutable `name`, not display names. `activity` is keyed by member/session ID and contains only running/approval flags, a tool name, an event label and a timestamp. It reflects events observed since Host activation. `tasks` uses the native default, which excludes archived tasks; `archived` is required on native rows and `archivedAt` is optional. Overview mutations do not modify these tasks.

The four scoped tools are `board_post`, `board_read`, `team_progress_update`, and `team_progress_read`. Lead/owner can edit the bulk overview; teammates can update group status/summary and record milestones. `board_read` defaults to the latest 20 posts, max 50, and `sinceSeq` is an exclusive cursor. The Board retains the latest 500 posts and 100 milestones.

`board_post` commits a public post before dispatching mentions, and returns `{ post, delivered, skipped }`. Inline and explicit targets are deduplicated. `@all` expands to reachable teammates and the Lead, excluding self; `@lead` addresses the Lead. Unknown or unavailable names and explicitly self-addressed notices are skipped; malformed explicit targets fail validation. An unaddressed agent post is a pure announcement. Owner posts without mentions notify the Lead by default; `notify: false` disables all notifications. `delivered` confirms inbox acceptance, not reading or completion. An empty `deliveries` array can mean no dispatch was intended or the process stopped before delivery state was written; do not auto-resend. Spawn briefs are recorded from successful tool outcomes and do not deliver the initial prompt again.

Lead and teammates can capture a workspace raster image with `team_progress_update({ snapshot: { path, caption?, groupId? } })` or attach up to four with `board_post({ message, images: [...] })`. Post attachments also appear in visual progress. Only PNG, JPEG, WebP, and GIF up to 4 MiB are accepted. Files are copied at capture time; replacing the source does not change earlier snapshots. The latest 40 visual snapshots are retained; an image is removed only when neither the timeline nor a retained post references it. `readImage` is owner-only, resolves both live and cold Teams, and never wakes an Agent. The snapshot/watch response and model tools return image metadata, not bytes or workspace paths.

The Host opens `local_team_board` v1 (`posts`, `overviews`, `images`). Older records without image fields remain valid. The separate `local_team_roles` domain and native `agentTeams.sendMessage` API are unchanged.
