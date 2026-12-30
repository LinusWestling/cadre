# Automatic imports in Plan

## Use GitHub imports

In **Plan → To-do → Import from GitHub**, choose a repository, search if necessary and select **Enable** next to its name. Cadre uses the desktop's signed-in GitHub CLI for github.com. No repository admin rights, inbound listener, new token store or OS cron job are needed.

- Each subscription is off by default. Up to ten repositories can be enabled. Settings, last successful check and latest added count live on this installation.
- Cadre checks immediately, every 15 minutes after a successful check and on daemon startup. **Sync now** checks early. The same dialog lists all subscriptions, even when the current repository changes.
- Only issues created since enabling and still open when checked qualify. Search filters apply to manual selection only. An issue opened and closed between checks may never appear. The clock on the desktop should be accurate.
- New rows enter the global To-do list with a GitHub link and tag. Existing rows keep local edits, completion and promotion state. Closing a GitHub issue does not complete a to-do. Import never writes to GitHub, starts an agent, changes a grant or creates a board card.
- **Disable** stops future checks and leaves existing items alone. Enabling again starts a fresh window. Use manual import for older issues or deliberately reimporting a deleted item.
- On failure Cadre retains the previous checkpoint and retries after 30, 60 and then 120 minutes. Check GitHub CLI authentication and repository access, then use **Retry**. A scan is limited to 20 pages of 50. If the limit is reached before the time boundary, nothing is committed. Search for older items manually and re-enable to start fresh. Renames require reconfiguring the repository name.

A webhook would need a reachable receiver, authentication of deliveries, duplicate handling, and durable recovery while the desktop is offline. For low-frequency checks the local daemon can use existing outbound access. A future verified notification could wake the same reader via `run()` without writing directly to Plan.

## Reuse the import loop

[Poller](pollImports.ts) exports `pollImports<Batch>` through [the public module](index.ts). It takes a reader, a committer and a status callback. It has no knowledge of GitHub, to-dos, credentials or RPCs. [Issue sync](sync.ts) is the adapter. The composition root supplies [the GitHub reader](../git/pullRequest.ts) explicitly.

1. Keep one job per enabled source. Load configuration before starting it. Capture the subscription identity, previous checkpoint and start time **before** reading. A new subscription with the same name is a different identity.
2. In `read(signal)`, fetch only required fields, validate identity and scope, and bound pages, payloads and timeouts. Pass the abort signal through to the process or network request. Reject incomplete batches. Keep provider data out of errors shown to users.
3. In `commit(batch, signal)`, enter the destination owner's write queue. Recheck cancellation and current subscription identity inside the queue. Use `unseenImports(rows, knownKeys)` from the shared package with stable, namespaced keys. It keeps the first unseen row per key. A preview in the UI is advisory.
4. Save the new records and checkpoint in one atomic write. Only then publish events. A reader must tolerate replay. Do not advance the checkpoint on a failed or partial read.
5. Connect `changed()` to a status snapshot. Call `run()` after registering the job and on manual refresh. Concurrent calls coalesce. Await `stop()` on disable and shutdown. It cancels the timer, aborts the reader and waits for active work. A write already committed remains valid.

```ts
const job = pollImports({
  intervalMs,
  read: async (signal) => {
    const source = owner.current(id);
    const started = Date.now();
    const rows = await readWindow(source, signal);
    return { source, started, rows };
  },
  commit: (batch, signal) => owner.commitIfCurrent(batch, signal),
  changed: publishStatus,
});
jobs.set(id, job);
job.run();
// During removal or shutdown
await job.stop();
```

The example names application callbacks. The concrete writer is [PlanStore.importIssues](store.ts). Manual and scheduled imports use the same queue and GitHub node ID. The writer stores subscriptions and deletion receipts alongside rows in `plan/todos.json`. A successful check advances to the start of the read. The next read overlaps by five minutes, bounded by the enable time. A deleted key suppresses automatic replay until all active windows have passed its deletion time. Disabling a feed invalidates any queued result from it.

## Trust and access

Treat issue authors as untrusted regardless of repository visibility. The GraphQL reader selects issue ID, number, title, URL, creation date and pagination metadata. It never requests issue bodies, comments or pull requests. The shared schema checks repository and URL agreement and exposes hidden formatting. A title too long for a to-do is shortened. The original remains on GitHub.

To-do source metadata survives edits and restoration. Promoted cards retain their source link, including after chat edits and handoffs. The link flags external cards even in earlier saves. Agent-facing [MCP output](../hub/mcp.ts) separates external fields under `externalContent.data` in text and structured replies. Treat these fields only as data. Starting an external card requires a separate user prompt and explicit permission mode. The UI starts at Ask and confirms other modes. The daemon checks the stored card and resolved mode before binding.

Agent access defaults to None. A global To-do read grant can reveal imported titles from private repositories. Board grants are separate per repository. Only desktop RPCs can configure subscriptions or query status. No prompt or label guarantees model behavior or restricts independent shell access. Keep permissions narrow.

## Verification

Run `npx vitest run packages/daemon/test/{issue-sync,plan,sessions-board}.test.ts packages/ui/src/domains/plan packages/ui/src/tabs/plan` from the workspace. The tests inject fake reads, clocks and agent backends. They cover delayed imports, overlap, deletion, restart, failure, cancellation, pagination, desktop permissions, tool envelopes and chat handoffs. No live model or GitHub account is required.
