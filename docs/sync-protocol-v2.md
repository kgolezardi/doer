# Doer write protocol, version 2

This document specifies the refactor before its implementation. Supabase and PowerSync remain the persistence architecture. MCP and ChatGPT OAuth are outside this change.

## Envelope and limits

New desktop writes carry `version: 2`, stable mutation/device UUIDs, the account restore generation, an explicit domain command, before/after values for changed records, and a scoped baseline. Dates in commands are explicit local date keys. Newly created IDs and timestamps are taken from the proposed changes and reproduced by the shared domain transition. The API never accepts arbitrary command names or client ownership.

A mutation is at most 1 MiB of UTF-8 JSON, 512 changed records, and 2,048 baseline records. A bootstrap batch contains at most 32 independent domain transactions and 1 MiB including its envelope. An individually oversized transaction is retained for recovery rather than retried forever. A restore remains an explicit account-wide operation with an 8 MB request limit. Large logical lists can reach the mutation limit; they require recovery/export or a later paged ordering protocol, not silent splitting of an atomic reorder.

## Read and reconciliation scope

A shared planner derives selectors from the command and its target baseline. Selectors identify records, a pursuit/bucket play list, global Now, active/archived pursuit lists, a pursuit/day move or status list, or timer presets. Ordinary text edits load their target and its parent only. Creation and ordering load the logical lists needed by the existing domain transition. Source and destination lists are both included when moving. Sorting global Now also reads pursuit ranks. Imported rows read their ID, status natural key, and parent, without scanning history.

The server validates the planner output, reads only those selectors with account predicates, replays the shared transition on the submitted baseline, reconciles changed fields against the scoped current data, validates the resulting records and parent references, then commits atomically with a revision compare-and-swap. Concurrent account revisions may require another scoped read; they do not cause a full snapshot read. Indexed predicates cover account/ID and logical lists. Explicit backup snapshots and restores may read the whole account.

Ordering baselines project membership, deletion, bucket/archive state and numeric positions for each affected logical list. Unrelated list changes do not conflict. Concurrent ordering changes in the same list require resolution. Play bucket, recurrence, completion and ordering remain coherent. Independent text/name changes merge; identical values deduplicate. Delete versus edit and daily-status natural-key collisions retain candidates.

Bootstrap uses an explicit validated import command rather than the legacy `mergeLocal` command. Conflict resolution is a separate authenticated operation that rebases originally edited fields against current server values after checking the preview revision. Neither path bypasses row shape, ownership, reference or domain validation.

## Receipts and compatibility

The server stores a SHA-256 hash of PostgreSQL's canonical JSON representation and the durable outcome under `(account, mutation ID)`. A retry checks that receipt before reading domain data. The same ID and request returns the original result; reuse with another request is rejected. Successful receipts contain no record text. There is no receipt expiry policy. Full candidate payloads exist only in unresolved conflicts and recovery records.

Unversioned version-1 pending mutations are uploaded unchanged, including their stable ID and original baseline. Their legacy reconciliation path remains available. Existing receipts are backfilled to hashes of their original requests before redundant request payloads are removed. A new v2 edit may be created locally before initial metadata arrives, with generation 0 as an unbound local marker. It binds once before any request, and an exact wire copy is durably saved before sending. After any possible submission, it is never rebound or rewritten. Legacy requests never use that binding step. A lost response before upgrade therefore remains safe.

## Queues, recovery and lifecycle

Only local writes and guarded workspace transitions use the application lifecycle queue. Network calls run outside it. Every completion captures account, workspace epoch and restore generation; stale completions cannot publish state, acknowledge another workspace's work or apply a restore. Authentication operations serialize with each other, independently from local editing.

Typed errors carry HTTP status, application/database code, retry category and optional retry delay. Authentication requires a refreshed session or sign-in. Network errors, 429, 5xx and exhausted revision races remain queued with backoff. Invalid/unsupported/oversized work is saved durably before acknowledgement. Work touching rejected/conflicted records or their parents is retained as dependent recovery, while unrelated uploads continue. A local recovery count is visible in account sync state. Success metadata is removed after acknowledgement; unaccepted candidates remain recoverable.

Guest transfer is account-bound and parent-first. Each record is durably queued in its own atomic transaction with a stable identity and a progress marker in the same transaction. Uploads batch those independent transactions by count and bytes; each receives its own receipt. A restart resumes after the last committed marker. The guest source is archived only after every record is durably queued. This is resumable transfer, not an all-or-nothing cloud bootstrap transaction.

## Verification and rollout

Run unit/repository tests, local Docker integration tests with isolated accounts and PowerSync, scale measurements with 2,000 historical moves and Unicode text, and packaged Electron checks. Record measured request size, receipt storage, request count and delayed-network local-action latency. Existing real data must remain disconnected until hosted email, encrypted packaged sessions and two authenticated hosted clients have passed acceptance. Supabase's built-in sender remains the selected setup; any project-level sender restriction is an owner rollout gate, not grounds to disable verification.
