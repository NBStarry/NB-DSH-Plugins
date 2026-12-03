// packages/experimental/agent-team/src/types.ts
function TeamId(id) {
  return id;
}
function TeamTaskId(id) {
  return id;
}
function TeamMessageId(id) {
  return id;
}

// packages/experimental/agent-team/src/fork-capability.ts
var FORK_TEAM_CAPABILITY = "local-dsh-agent-team-fork/1";

export {
  TeamId,
  TeamTaskId,
  TeamMessageId,
  FORK_TEAM_CAPABILITY
};
