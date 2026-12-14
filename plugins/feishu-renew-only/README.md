# Feishu renewal preflight (Host only)

Disabled by default. No tool, IPC, timer schedule, OAuth implementation, or workspace code. One read-only tasklist GET can let the installed CLI perform its own ordinary refresh and write back to its existing credential store. Successful preflight does not mean a refresh was needed or performed.

Enable only via a trusted Host Loader override. The following is synthetic; install elsewhere only after approval and operator verification. Do not expose or put actual bindings in Git.

```yaml
- id: feishu-renew-only
  disabled: false
  config:
    sessionId: session-11111111-1111-4111-8111-111111111111
    scheduleId: schedule-22222222-2222-4222-8222-222222222222
    workspacePath: /Users/example/bot-workspace
    home: /Users/example
    cliPath: /opt/homebrew/lib/node_modules/@larksuite/cli/bin/lark-cli
    cliSha256: '0000000000000000000000000000000000000000000000000000000000000000'
    tasklistGuid: 33333333-3333-4333-8333-333333333333
    profile: example-profile
    rrule: |-
      DTSTART;TZID=Asia/Shanghai:20261201T150000
      RRULE:FREQ=HOURLY;INTERVAL=1
```

Instead of storing the binding in the Loader override, enable the row with no `config` (or `config: {}`). On mount the Host reads `storages/feishu-renew-only/binding.json` under its absolute `DSH_HOME`, or under `homedir()/.dsh` if `DSH_HOME` is unset or empty. The JSON object uses the same keys as the example above. A nonempty explicit config takes precedence and must pass strict validation; `null`, arrays and invalid explicit values do not fall back.

The operator must create and protect the file outside the workspace; the plugin never creates or updates it. The directory and file must be owned by the Host UID with exact modes `0700` and `0600`, respectively. The file must be regular, single-linked, and at most 16,384 bytes. Symlinks, observed replacement during reading, and overlap with the bound workspace are rejected. Genuine absence logs `feishu-renew-only: no binding file; disabled`; other rejection logs `feishu-renew-only: invalid config; disabled`. Neither loads a hook. Changes are read on the next plugin mount, not watched.

Before activation, verify the bound live native ordinary root and exact committed working directory, original active hourly rule byte-for-byte, installed native binary and path chain, and identity/allowlist against the existing selector. Verify that HOME and the CLI config/store and their path components are **not writable by the workspace sandbox**, not symlinked into it, and that default lookup with the fixed environment selects the same existing authorized store. Do not copy credentials, change sandbox policy, run the npm launcher, or use a workspace-derived environment or command. Reject any mismatch. Malformed or missing config mounts no hook.

The hook preserves the native pre-step decision. It requires a scheduler-origin input from that step's initial claims that survived into the final decision, and a durable receipt matching schedule, target, occurrence and message ID. The receipt wait is bounded (1.5 s); the total attempt is bounded (18 s). Missing evidence leaves the regular step untouched. Skip duplicates in-process; replay after process restart is still possible within the short receipt freshness window. The Host logs only fixed success/failure phrases; it discards process output and never sends QQ messages.

The CLI's own refresh threshold still governs: an hourly GET immediately before the scan cannot guarantee against expiration or refresh during a long scan. A production Keychain write, an actual expired/near-expiry refresh, and outcome across a real hourly turn require separate approved verification. Do not modify the existing schedule or fetch script to run these tests.
