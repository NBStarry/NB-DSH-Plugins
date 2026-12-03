// management/fork-capability.js
var FORK_TEAM_CAPABILITY = "local-dsh-agent-team-fork/1";
function isForkTeamService(ctx) {
  return ctx?.get?.("agentTeams")?.teamForkCapability === FORK_TEAM_CAPABILITY;
}

export {
  isForkTeamService
};
