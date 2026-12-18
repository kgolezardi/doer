# Doer Architecture Cheatsheet

Doer is an offline desktop app with optional accounts. Electron main owns persistence, timers, authentication and synchronization. React reads a cache through the typed preload bridge. Local edits commit to SQLite before any network upload.

For deployment, environment variables, account lifecycle and recovery procedures, see [Phase IV architecture and operations](./phase4-decisions.md).

## The main pieces

| File | Responsibility |
|---|---|
| [`main.ts`](../src/main/main.ts) | Electron lifecycle, window, tray, native menus, IPC and backup dialogs |
| [`workspace-service.ts`](../src/main/workspace-service.ts) | Application boundary: commands, workspace changes, timers, accounts, sync and restore |
| [`workspace-database.ts`](../src/main/workspace-database.ts) | Async PowerSync SQLite repository, transactions, settings and queued mutation metadata |
| [`commands.ts`](../src/domain/commands.ts) | Pure domain validation and transitions, shared by desktop and server |
| [`sync-scope.ts`](../src/domain/sync-scope.ts) | Bounded shared read planner and logical-list conflict baselines |
| [`sync-upload.ts`](../src/main/sync-upload.ts) | Bounded batches, durable outcomes and dependent recovery |
| [`sync-merge.ts`](../src/domain/sync-merge.ts) | Server reconciliation of uploaded intent, previous values and current cloud data |
| [`cloud-client.ts`](../src/main/cloud-client.ts) | Supabase email codes, encrypted sessions and authenticated API requests |
| [`timer-controller.ts`](../src/main/timer-controller.ts) | Local timer transitions, elapsed-time calculation and day rollover |
| [`legacy-migration.ts`](../src/main/legacy-migration.ts) | One-time, read-only import of the pre-workspace SQLite format |
| [`preload.ts`](../src/preload/preload.ts) | Exposes `window.doer` without exposing tokens or database access |
| [`app-store.ts`](../src/renderer/app-store.ts) | Renderer read cache, subscriptions, event ordering and workspace isolation |
| [`source.ts`](../supabase/functions/doer-api/source.ts) | Authenticated cloud API for uploads, conflicts, snapshots and restores |

The old `AppService`, `SqliteDomainService`, `BackupService` and `SqliteDatabase` implementations have been removed. All normal application operations use the workspace stack.

## Startup and storage

Main awaits `WorkspaceService.open(...)`. It opens `workspaces/local.sqlite3`, imports an older `doer.sqlite3` if needed, and loads device preferences. If a cached account exists, it opens that account's separate database and starts reconnecting in the background. Cached data remains usable offline.

Each account uses `workspaces/<account UUID>.sqlite3`. Its timer runtime and pending work stay in that workspace. The anonymous workspace's domain tables are local-only and never build an upload queue. Appearance and onboarding stay device-wide; auth sessions live in a separate encrypted file.

The renderer subscribes before requesting bootstrap, queues events arriving during startup, and then mounts React with six required slices:

```ts
interface AppState {
  domain: DomainState;
  preferences: AppPreferences;
  timer: TimerState;
  account: AccountState;
  sync: SyncState;
  workspace: WorkspaceState;
}
```

Domain and timer revisions order events within a workspace. A workspace contains an identity and a monotonically increasing epoch. Switching workspaces resets cached revisions and editing UI. State events always carry their workspace; the renderer discards late events from an older workspace. Renderer commands carry the same scope so main can reject stale edits.

## A local edit

```mermaid
sequenceDiagram
    participant UI as React / RendererAppStore
    participant Main as WorkspaceService
    participant DB as WorkspaceDatabase
    participant Domain as Shared domain commands
    UI->>Main: Preload IPC dispatch(command + workspace)
    Main->>Main: Validate scope and command
    Main->>DB: execute(command)
    DB->>Domain: applyDomainCommand(previous state, command, context)
    Domain-->>DB: New state and result
    DB->>DB: Commit changed rows and mutation metadata atomically
    DB-->>Main: Result
    Main-->>UI: Scoped state events and command result
```

The command result lets the caller select a newly created entity. State events refresh the renderer cache and notify React through `useSyncExternalStore`. Download notifications also trigger a refresh, including reconciliation of remote preset changes with the local timer.

## Uploads and downloads

PowerSync provides local SQLite, a durable upload queue, reconnection and filtered downloads. Application code supplies the upload connector and server rules:

```text
Upload:   SQLite queue -> WorkspaceService connector -> Edge Function -> Postgres
Download: Postgres -> PowerSync Cloud -> account SQLite -> state events -> React
```

A queued mutation includes a stable ID, device identity, account generation, command intent, previous values and changed rows. The Edge Function verifies the account, applies shared validation/reconciliation and commits through a Postgres mutation function. Server-hashed compact receipts make retries safe, including preserved v1 requests. Ordinary v2 reads and baselines are scoped to the affected records/lists; see [the protocol](sync-protocol-v2.md). Network waits remain outside the local lifecycle queue, while guarded receipt application and workspace transitions serialize locally. Conflicts retain candidate values for user resolution. PowerSync downloads only rows belonging to the verified account; its stream filters are configured separately from Supabase RLS.

## Timers and backups

Timer state is local. A running timer stores accumulated milliseconds plus `startedAtMs`; display ticks derive elapsed time without writing SQLite on every tick. Preset definitions sync, while running state and elapsed totals do not. Sign-out pauses the account timer and preserves pending account work separately.

The portable backup format remains version 1 and contains no replication metadata. Local import replaces the anonymous workspace after creating a recovery backup. Signed-in restore uses an online preview and explicit confirmation, saves local and cloud recovery snapshots, compares the account revision and replaces cloud data atomically. An incremented account generation prevents old offline writes from silently undoing the restore.

## Compatibility and tests

The only historical production adapter is `legacy-migration.ts`. It opens the old format read-only, uses SQLite's backup API to capture committed WAL data, and imports the retained snapshot into the new workspace. It marks completion last so interrupted imports can restart. The original file remains intact.

The historical schema is frozen under `tests/fixtures/` solely to verify upgrades. Domain tests use the shared pure commands; service and persistence tests use the current workspace implementation; Electron tests seed current workspaces except for the explicit packaged upgrade test. Cloud integration tests use isolated local services.
