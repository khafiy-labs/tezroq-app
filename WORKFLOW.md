---
tracker:
  kind: linear
  provider:
    project_slug: "50bb9b79593e"
    api_key: $LINEAR_API_KEY
  active_states: ["Todo", "In Progress"]
  terminal_states: ["Done", "Canceled", "Duplicate"]
polling:
  interval_ms: 30000
workspace:
  root: ~/tezroq-workspaces
hooks:
  timeout_ms: 600000
  after_create: |
    python3 "$HOME/runner/ops/checkout.py"
agent:
  max_concurrent_agents: 1
  max_turns: 12
codex:
  command: codex app-server
  approval_policy: never
  thread_sandbox: workspace-write
  turn_sandbox_policy:
    type: workspaceWrite
    networkAccess: true
---
Work only on {{ issue.identifier }}. Read AGENTS.md and docs/core.md. Use linear_graphql to verify the issue is in the Tezroq queue, is the first unfinished child, and its prerequisites are Done. Do not implement a parent or a later issue. Never start another child yourself.

Use linear_graphql to set this child In Progress. Maintain a single progress comment containing the branch, PR URL, failed attempts and test evidence. Read it when resuming. This is a local snapshot. Use gh api exclusively for remote Git operations. Read git config tezroq.source for the real base SHA and verify against remote main. Never push the synthetic local commit. Resume the remote branch by reading its API diff and blobs first. If the branch's PR is already merged, verify its checks and reconcile Linear without starting a second PR.

Implement the issue, test and publish using the Git Data API. Use gh pr create --repo khafiy-labs/tezroq-app --head codex/{{ issue.identifier }} against main. Inspect checks for the exact head and review status. On pending checks wait and resume. After all required tests pass, merge this PR using gh pr merge --repo khafiy-labs/tezroq-app --squash --match-head-commit with the tested SHA. Verify MERGED on main and the merge SHA before moving this child to Done. Record the merge SHA and results in Linear. The queue supervisor handles the parent and next task.

On each failed implementation or test attempt increment the persistent count and explain the cause. After three failures or a missing external prerequisite, leave a diagnostic comment, move this child to Backlog and stop. Do not reset counters yourself or change another task. Only exception: if this issue carries the Linear label owner-retry, the project owner approved one fresh start. Then set the failed-attempt count to 0, remove that label with linear_graphql, record the reset in the progress comment and continue. Never add that label yourself. Do not disclose credentials.

Use gh api Git Data endpoints for this repository to create the branch, blobs, tree, commit and fast-forward ref from the tested files. Do not relax sandbox settings. Limit writes to intended tracked source files. Confirm the remote diff matches the tested change.
