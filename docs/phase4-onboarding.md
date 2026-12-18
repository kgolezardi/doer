# Protocol v2 reading guide

The walkthrough below is retained as the original v1 learning material. Its full-table baselines, shared network/lifecycle queue, plain transport errors, per-record HTTP uploads and full request receipts describe the implementation that prompted this refactor. Those excerpts are historical; do not copy them as the current contract. Read [sync-protocol-v2.md](sync-protocol-v2.md) and [phase4-decisions.md](phase4-decisions.md) first.

For the current source, follow this path:

1. `src/shared/sync.ts`: versioned mutation envelopes, entity mappings, scopes and hard bounds. `src/shared/cloud-error.ts` preserves HTTP/database codes and distinguishes retry, auth, revision, stale-workspace and permanent failures.
2. `src/main/workspace-database.ts`: async PowerSync storage. `persist` computes scoped baselines; `merge` queues parent-first bootstrap records with progress markers committed atomically beside each mutation. `pendingMutation` preserves legacy payloads and freezes first-submitted v2 requests through a durable wire copy.
3. `src/domain/sync-scope.ts`: shared selector planning, baseline validation and logical-list projections. A text edit selects its row and parent; a move/reorder selects its source/destination lists and global Now only when needed. Ordinary requests do not carry unrelated history.
4. `src/domain/commands.ts` and `sync-merge.ts`: the same pure transitions run locally and validate uploaded intent. V2 skips account-wide normalization. It merges independent edited fields and checks the specific ordered lists needed by that command. Bootstrap is an explicit validated command; v1 `mergeLocal` exists only for compatibility and authenticated conflict resolution.
5. `src/main/sync-upload.ts`: iterates whole PowerSync transactions, batches independent commands by UTF-8 bytes and operation count, saves outcomes before acknowledging the queue, and preserves rejected/dependent work. SDK completion acknowledges every preceding transaction, so a transient failure stops acknowledgement at that point; already-accepted later results are safely retried by ID.
6. `src/main/workspace-service.ts`: network requests run outside its short local lifecycle queue. Responses capture the workspace epoch and network generation. Receipt application and account changes serialize locally. SDK disconnection drains outside the queue, avoiding a deadlock with an upload waiting to apply a receipt. Timers continue while network calls wait.
7. `supabase/functions/doer-api/source.ts`: verifies Auth identity, checks retry receipts before reconciliation, validates scoped v2 envelopes, loads scoped data, and commits with revision/generation guards. Ordinary v2 writes never call the full snapshot RPC. Explicit backups/conflicts/restores and legacy writes retain their separate paths.
8. `supabase/migrations/20261218211255_scoped_protocol_v2.sql`: backfills canonical hashes before removing old receipt requests; adds scoped indexes/reads and a metadata-only bootstrap endpoint; replaces per-row schema discovery with fixed validated columns. Server-only RPCs require the verified-account header and the service role. Public clients cannot bypass the Edge command validator.

The operations guide records measured sizes, request counts, response latency, exact deployment order, limits, recovery and remaining hosted acceptance gates. The portable backup remains version 1 and does not contain replication metadata. MCP/OAuth are still outside this implementation.

---

## Historical v1 walkthrough

# Understanding Phase IV: your Doer onboarding companion

This is a guided explanation of the accounts and offline-sync implementation, including the cleanup that followed it. It assumes you knew Doer before this phase but have not studied PowerSync, Supabase authentication, or distributed writes.

You can read this document on its own. Every code example needed for the explanation is included. Source links identify where an excerpt comes from; opening them is optional.

**How to read the examples:** “Current code” means an excerpt from this checkout. “Read this as” translates it into ordinary language or deliberately simplified pseudocode. The pseudocode explains behavior; it is not a replacement implementation. Examples use names such as Alice, Mac A and Mac B instead of real account data.

This guide describes the code, not a fresh audit of the hosted dashboards. Section 22 distinguishes implemented behavior, tests, and remaining hosted acceptance work. Excerpts can omit surrounding branches or closing scopes; the explanations supply that context rather than treating each fragment as a standalone program.

## Reading route

Read sections 1–5 to build the overall model, 6–12 to follow a complete edit, and 13–19 to understand accounts and recovery. Sections 20–23 connect that model to packaging, environments, tests and real scenarios. The last sections are reference material.

- [1. What changed, in one picture](#1-what-changed-in-one-picture)
- [2. Give each piece one job in your head](#2-give-each-piece-one-job-in-your-head)
- [3. What lives locally, and what syncs?](#3-what-lives-locally-and-what-syncs)
- [4. Startup: why opening the app became asynchronous](#4-startup-why-opening-the-app-became-asynchronous)
- [5. The renderer still receives a snapshot, not database access](#5-the-renderer-still-receives-a-snapshot-not-database-access)
- [6. Follow one edit all the way to local SQLite](#6-follow-one-edit-all-the-way-to-local-sqlite)
- [7. A mutation is more than “this row changed”](#7-a-mutation-is-more-than-this-row-changed)
- [8. Uploading: PowerSync calls our connector](#8-uploading-powersync-calls-our-connector)
- [9. The HTTP request and the server's trust boundary](#9-the-http-request-and-the-servers-trust-boundary)
- [10. Postgres makes the server decision durable](#10-postgres-makes-the-server-decision-durable)
- [11. Security: account separation happens in several places](#11-security-account-separation-happens-in-several-places)
- [12. Downloads: how another client's edit appears here](#12-downloads-how-another-clients-edit-appears-here)
- [13. Accounts: email codes, tokens and secure persistence](#13-accounts-email-codes-tokens-and-secure-persistence)
- [14. First sign-in: claiming existing anonymous work](#14-first-sign-in-claiming-existing-anonymous-work)
- [15. Conflicts: compare the baseline, local intent and current cloud](#15-conflicts-compare-the-baseline-local-intent-and-current-cloud)
- [16. Revisions, epochs and generations solve different problems](#16-revisions-epochs-and-generations-solve-different-problems)
- [17. Backup restore: replacement needs a new generation](#17-backup-restore-replacement-needs-a-new-generation)
- [18. Timezones and dates: two related meanings of “today”](#18-timezones-and-dates-two-related-meanings-of-today)
- [19. Why there is still a legacy migration reader](#19-why-there-is-still-a-legacy-migration-reader)
- [20. Packaging: why the database worker matters](#20-packaging-why-the-database-worker-matters)
- [21. Local development and hosted production use the same design](#21-local-development-and-hosted-production-use-the-same-design)
- [22. What tests prove, and what they do not](#22-what-tests-prove-and-what-they-do-not)
- [23. Put it together with three worked stories](#23-put-it-together-with-three-worked-stories)
- [24. A map of the changed code, now that you know its jobs](#24-a-map-of-the-changed-code-now-that-you-know-its-jobs)
- [25. Vocabulary and syntax you can refer back to](#25-vocabulary-and-syntax-you-can-refer-back-to)
- [26. Questions you should now be able to answer](#26-questions-you-should-now-be-able-to-answer)

## 1. What changed, in one picture

Previously, Doer was a local desktop application with one SQLite database. This phase makes it an offline desktop application whose users can optionally connect separate private accounts to a shared cloud service.

The application still saves edits locally first. It now also needs to answer:

- Which account owns this record?
- Which workspace is currently open?
- What has been saved locally but not accepted by the server?
- What happens if another device edited the same record?
- What happens if a backup restore makes old offline edits unsafe to replay?

Those questions explain most of the new code.

```mermaid
flowchart TB
    UI[React interface] -->|typed commands over preload IPC| Main[WorkspaceService in Electron main]
    Main --> Repo[WorkspaceDatabase]
    Repo --> SQLite[(Local PowerSync SQLite)]
    SQLite -->|durable queued writes| Upload[Application upload connector]
    Upload -->|authenticated HTTP request| Edge[Supabase Edge Function: doer-api]
    Edge -->|validated atomic commit| PG[(Supabase Postgres)]
    PG -->|replicated changes| PS[PowerSync service]
    PS -->|account-filtered downloads| SQLite
    SQLite -->|change notifications| Main
    Main -->|scoped state events| UI
    Auth[Supabase Auth] -. email codes and session tokens .-> Main
```

There are two different network paths. Uploads go through our application API. Downloads arrive through PowerSync. They eventually meet in the same local SQLite database.

The new phase does **not** implement the ChatGPT MCP server or its OAuth authorization flow. It builds the account, data, and command foundations that a future MCP server can use. Cloudflare and D1 are not part of the checked-in architecture.

## 2. Give each piece one job in your head

| Piece | What it does here | Example |
|---|---|---|
| React renderer | Displays cached application state and collects user intent | “Rename this pursuit” |
| Preload / IPC | Transports typed messages between renderer and main | Sends a command; receives a state event |
| `WorkspaceService` | Coordinates the active workspace, accounts, timers, sync and backups | Signs out, pauses the timer, opens local data |
| `WorkspaceDatabase` | Reads and writes the local PowerSync-managed SQLite database | Commits a pursuit edit and its upload metadata |
| Shared domain commands | Define valid changes to Doer data | Completing a recurring play has different behavior from completing a one-off play |
| PowerSync client SDK | Provides local SQLite, a persistent upload queue, downloads and connection management | Remembers offline writes across relaunch |
| PowerSync service / Cloud | Watches the source database and streams authorized rows to clients | Sends Alice's new pursuit to Alice's second Mac |
| Supabase Auth | Establishes who the user is and manages sessions | Verifies an email code and issues tokens |
| Supabase Edge Function | Runs our trusted HTTP API on Supabase infrastructure | Validates an upload and decides its outcome |
| Supabase Postgres | Stores accepted account data and enforces transactional constraints | Commits a reorder and a retry receipt together |

### Why PowerSync does not replace the Edge Function

PowerSync knows how to maintain local replicas, retain a queue and reconnect. It does not automatically know Doer's rules for recurring plays, conflicting statuses, account-wide restores or competing reorders. Our application supplies an upload callback that decides how to submit queued work. That callback calls our API. This separation is part of PowerSync's client architecture. [PowerSync client architecture](https://docs.powersync.com/architecture/client-architecture).

For example, imagine two offline clients changing a play:

```text
Mac A: complete the recurring play for Tuesday
Mac B: change it from recurring to a one-off play
```

Copying the newest numeric position or timestamp would not explain how those actions should interact. We need code that understands the operation and can preserve both candidates when it cannot merge them safely.

### What “Edge Function” means

It is a server-side request handler hosted by Supabase. We deploy TypeScript, and Supabase runs it in its Deno-based runtime when an HTTP request arrives. We do not keep a Node server process running on your Mac to serve production requests. “Serverless” still means code runs on servers; the platform manages their lifecycle. [Supabase Edge Functions](https://supabase.com/docs/guides/functions).

Our function is named `doer-api`. It handles several actions in one endpoint: `snapshot`, `timezone`, `conflicts`, `mutate`, `resolve` and `restore`. It does not host the desktop UI or store the database itself.

**Current code — [source.ts](/Users/kiarash/Desktop/productivity-app/supabase/functions/doer-api/source.ts:100)**

```ts
if (typeof Deno !== 'undefined') Deno.serve(createHandler({ url: Deno.env.get('SUPABASE_URL')!, key: Deno.env.get('SUPABASE_ANON_KEY')!, writerKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')! }));
```

**Read this as:** when running in the Supabase function runtime, start the HTTP handler using server-provided configuration. `writerKey` is a privileged server credential. The desktop never receives it.

An **API** is the interface we expose to callers. An **Edge Function** is where we host its HTTP implementation. A **Postgres function**, called through an RPC, is SQL-side code that can commit multiple database changes atomically. These are three related concepts, not three interchangeable names.

## 3. What lives locally, and what syncs?

| Data | Local storage | Account synchronization |
|---|---|---|
| Pursuits | Active workspace SQLite | Yes when signed in |
| Plays, including recurrence/completion/order | Active workspace SQLite | Yes when signed in |
| Moves and daily statuses | Active workspace SQLite | Yes when signed in |
| Timer presets, called `blocks` in code | Active workspace SQLite | Yes when signed in |
| Running/paused timer and elapsed totals | Workspace `local_settings` | No |
| Timer display mode | Workspace `local_settings` | No |
| Appearance, palette and onboarding | Local workspace settings, used device-wide | No |
| Authentication session | Separate encrypted file | Session management through Supabase Auth; not PowerSync row replication |
| Mutation receipts | Server private table, with local outcome records | Server retry bookkeeping, not a downloaded user entity |
| Conflict records and account settings | Account workspace | Downloaded through PowerSync |

A preset's **definition** is shared. Its **runtime** is local. If you rename “Focus” to “Deep work” on another client, the active timer can update its label. That does not start, pause or overwrite elapsed time on this Mac.

Each workspace has a separate database file:

```text
Electron user-data directory/
  workspaces/
    local.sqlite3             anonymous data + device preferences
    <Alice's account>.sqlite3 Alice's cache + pending work + timer runtime
    <Bob's account>.sqlite3   Bob's cache + pending work + timer runtime
  session.encrypted           current persisted auth session
  backups/                    portable and recovery snapshots
  doer.sqlite3                original pre-Phase-IV database, if present
  doer.sqlite3.phase4-backup   retained migration snapshot, if created
```

The UUID-shaped filenames are examples of account separation, not extra accounts created on every launch.

**Current code — [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts:27)**

```ts
    const tables = Object.fromEntries(entityTables.map(name => [name, new Table(definitions[name], {
      localOnly: !userId, trackMetadata: !!userId, trackPrevious: !!userId,
    })]));
```

**Read this as:** define the same domain tables for either workspace type. With no user ID, make them local-only. With a user ID, enable metadata and previous-value tracking for synchronization. `!!userId` converts “a user ID exists” into `true`; `!userId` means the opposite.

`local_settings` is local-only in every workspace. Therefore timer runtime and recovery metadata can persist without becoming ordinary cloud rows.

The cloud has five domain tables plus `account_settings` and `sync_conflicts` in its download stream. That is why configuration sometimes says **seven tables**, although the product syncs **five entity types**. Mutation receipts live in the private server schema and are not part of that stream.

## 4. Startup: why opening the app became asynchronous

**Current code — [main.ts](/Users/kiarash/Desktop/productivity-app/src/main/main.ts:247)**

```ts
  appService = await WorkspaceService.open({
    userDataPath: app.getPath('userData'),
    today,
    encryption: safeStorage,
  });
```

**Read this as:** open the application's workspace machinery, give it today's local date, and inject Electron's secure-storage capability. Wait for that local initialization before using the service.

The variable in main is still named `appService`, but its implementation is `WorkspaceService`. The old `AppService` class was removed.

**Current code — [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts:46)**

```ts
  static async open(filename: string, userId: string | null): Promise<WorkspaceDatabase> {
    await mkdir(path.dirname(filename), { recursive: true });
    const result = new WorkspaceDatabase(filename, userId);
    await result.db.init();
    return result;
  }
```

**Read this as:** ensure the directory exists, construct the PowerSync database wrapper, wait for the SDK to initialize its database/worker machinery, then return the ready repository.

Before this phase, direct synchronous SQLite methods returned immediately. PowerSync's repository boundary returns promises. `await` means “continue when this result is available”; it does not mean “wait for the internet.” A local SQLite read can be asynchronous too.

Startup roughly proceeds as follows:

```text
Open the anonymous workspace.
If an old database needs importing, migrate its retained snapshot.
Load device preferences.
Activate the anonymous workspace and its local timer.
Read any saved account identity.
If an account was active, open its cached workspace.
Start trying to reconnect in the background.
Return local state to the renderer.
```

The app can show cached account data without waiting for a successful network refresh. That is necessary for offline use.

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:49)**

```ts
      const account = await service.cloud.cachedAccount();
      const workspaceId = await service.local.setting<string | null>('activeAccount', null);
      if (account?.userId) {
        await service.openAccount(account, false);
        const epoch = service.epoch;
        setTimeout(() => { if (!service.closed && service.epoch === epoch) void service.resumeCloud(epoch).catch(error => { if (service.epoch === epoch && !service.closed) service.setError(error); }); }, 0);
      }
      else if (workspaceId) {
        const remembered = await service.local.setting<AccountState | null>('rememberedAccount', null);
        if (remembered?.userId === workspaceId) await service.openAccount({ ...remembered, needsSignIn: true });
      }
```

**Read this as:** if an encrypted identity exists, open that account and schedule a background reconnect. If the app remembers an active account but has no usable saved session, open its cache with `needsSignIn: true` instead of abandoning its data.

The `epoch` check prevents a delayed reconnect from acting on an account that is no longer active. We will return to epochs in section 16.

## 5. The renderer still receives a snapshot, not database access

Bootstrap now contains six required pieces:

```ts
// Reading-friendly shape of the current AppState interface.
interface AppState {
  domain: DomainState;
  preferences: AppPreferences;
  timer: TimerState;
  account: AccountState;
  sync: SyncState;
  workspace: WorkspaceState;
}
```

| Slice | What a component learns |
|---|---|
| `domain` | Current pursuits, plays, moves, statuses and presets |
| `preferences` | Appearance and onboarding |
| `timer` | This workspace's timer runtime |
| `account` | User identity, email, timezone and reauthentication state |
| `sync` | Connection/queue/conflict information |
| `workspace` | Which dataset this snapshot belongs to |

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:74)**

```ts
  async bootstrap(): Promise<AppState> {
    const store = this.store, epoch = this.epoch;
    const domain = await store.load(this.options.today);
    if (store !== this.store || epoch !== this.epoch) return this.bootstrap();
    return { domain, preferences: { ...this.preferences }, timer: this.timer.getState(), account: { ...this.account }, sync: structuredClone(this.sync), workspace: this.workspace() };
  }
```

**Read this as:** remember which workspace we started reading, load its domain data, and check that it is still active. If a sign-out or account switch happened while we were waiting, restart bootstrap against the new workspace. Otherwise assemble the complete snapshot.

This extra check solves a subtle problem:

```text
Start reading Alice's data.
Sign out and activate the anonymous workspace.
Alice's slow read finishes.
```

Without the check, old account data could arrive after sign-out. The guard makes bootstrap return the currently active workspace instead.

React still subscribes through the renderer store. It does not hold Supabase tokens, run SQL, or choose a database filename. Temporary UI state—such as the text currently being typed—can live in React. Persisted data comes from main.

## 6. Follow one edit all the way to local SQLite

Suppose you rename a pursuit to “Learn Spanish.” The intent is a command:

```ts
// Example command; pursuitId stands for a real UUID.
{ type: 'renamePursuit', id: pursuitId, name: 'Learn Spanish' }
```

### Step A: attach the workspace and cross the bridge

**Current code — [app-store.ts](/Users/kiarash/Desktop/productivity-app/src/renderer/app-store.ts:35)**

```ts
  dispatch<C extends AppCommand>(command: C): Promise<AppCommandResult<C>> {
    const workspace = this.requireState().workspace;
    return this.bridge.dispatch({ ...command, workspace });
  }
```

**Read this as:** send the requested action with the active workspace identity and epoch attached. Object spread (`...command`) copies the command's fields into the outgoing message.

`C extends AppCommand` and `AppCommandResult<C>` are TypeScript's way of preserving the relationship between a command and its result. A `createPursuit` call returns a pursuit; a preferences command does not suddenly return a timer. These types help developers, but untrusted runtime input still needs validation.

**Current code — [main.ts](/Users/kiarash/Desktop/productivity-app/src/main/main.ts:227)**

```ts
function installIpc(): void {
  ipcMain.handle(APP_CHANNELS.bootstrap, () => appService.bootstrap());
  ipcMain.handle(APP_CHANNELS.dispatch, (_event, command: unknown) => appService.dispatchFromIpc(command));
  ipcMain.handle(APP_CHANNELS.importBackup, () => importBackup());
  ipcMain.handle(APP_CHANNELS.exportBackup, () => exportBackup());
}
```

**Read this as:** when the renderer invokes `app:dispatch`, main hands the unknown value to the application boundary. Preload transports the message; it does not implement the domain operation.

### Step B: validate and calculate a new state

`WorkspaceService` checks the workspace, handles account/preferences/timer commands itself, and sends domain commands to `WorkspaceDatabase.execute`.

**Current code — [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts:82)**

```ts
  async execute(command: DomainCommand, today: string): Promise<unknown> {
    return this.serial(async () => {
      const before = await this.readState(today);
      const { data, result } = applyDomainCommand(before, command, { userId: this.userId ?? LOCAL_USER_ID, id: crypto.randomUUID(), now: new Date().toISOString() });
      await this.persist(before, data, command); return result;
    });
  }
```

**Read this as:** run the operation in the repository's sequence, read the current state, ask the shared domain code for a valid next state, persist the differences, and return the command's result.

```text
Simplified execute(command):
    previous = read current local data
    next, result = apply the domain rules to previous
    commit differences between previous and next
    return result
```

The domain snapshot is a temporary input to that calculation. It does not reintroduce the old long-lived mutable service cache; persisted rows remain in the workspace database.

The domain transition itself is a pure calculation. It clones its input and changes the clone. It does not perform HTTP requests or write SQL.

**Current code — [commands.ts](/Users/kiarash/Desktop/productivity-app/src/domain/commands.ts:64)**

```ts
    case 'renamePursuit': Object.assign(pursuit(c.id), { name: clean(c.name), updatedAt: context.now }); break;
```

**Read this as:** find the live pursuit, normalize and validate its new name, and update its timestamp. The pursuit lookup rejects an absent/deleted parent or target as appropriate; `clean` rejects empty normalized text.

“Pure” does not mean it has no rules. It means its rules produce an output from explicit input rather than secretly modifying a database. The context supplies ownership, an ID for a possible new entity, and a timestamp.

### Step C: commit the differences

The repository compares the previous and next domain states. It encodes JavaScript field names into database field names (`pursuitId` becomes `pursuit_id`, `sortOrder` becomes `sort_order`) and persists only changed rows.

**Current code — [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts:106)**

```ts
    // Existing rows must generate PATCH operations, preserving PowerSync's previous-value tracking.
    const { rows } = await tx.execute(`SELECT id FROM ${table} WHERE id = ?`, [id]);
    const values = fields.map(f => f === '_metadata' ? JSON.stringify({ mutationId: mutation!.id }) : row[f] ?? null);
    if (rows?.length) {
      await tx.execute(`UPDATE ${table} SET ${fields.slice(1).map(f => `${f} = ?`).join(', ')} WHERE id = ?`, [...values.slice(1), id]);
    } else await tx.execute(`INSERT INTO ${table} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`, values);
  }
```

**Read this as:** update existing rows with `UPDATE`; insert new rows with `INSERT`. Include a mutation reference on account writes. An existing edit should produce a PowerSync `PATCH`, retaining the information needed to understand previous values.

After the local transaction, the service refreshes state and emits events. You see the edit without waiting for cloud acceptance. That is an optimistic local view: “saved on this Mac” and “accepted by the cloud” are separate milestones.

### A small concurrency detail

**Current code — [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts:52)**

```ts
  serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation); this.tail = next.catch(() => undefined); return next;
  }
```

**Read this as:** add this operation after the previous repository operation. Return its actual result to its caller. If it fails, keep the queue usable for the next operation instead of leaving every future action chained to a rejected promise.

This is an in-process sequence, not a distributed lock. Separate clients coordinate later through server revisions and transactions.

## 7. A mutation is more than “this row changed”

A **command** describes intent: “complete this play” or “reorder this list.” A **row change** describes the before/after data. A **mutation** packages them with retry and account information.

**Current code — [sync.ts](/Users/kiarash/Desktop/productivity-app/src/shared/sync.ts:7)**

```ts
export interface Mutation {
  id: string; deviceId: string; generation: number; command: DomainCommand | { type: 'mergeLocal' };
  changes: RowChange[]; base: Partial<Record<EntityTable, EntityRow[]>>;
}
```

**Read this as:** every upload says who/what generated the work, which restore generation it belongs to, what the user intended, what rows changed, and what relevant data the client previously saw.

| Field | Why it exists |
|---|---|
| `id` | Stable identity for this attempted action, so a retry is recognizable |
| `deviceId` | Identifies the originating workspace client for bookkeeping; created and retained in that workspace |
| `generation` | Identifies which account-restore era produced the work |
| `command` | Lets the server validate the intended domain operation |
| `changes` | The changed rows, including previous and desired values |
| `base` | Relevant table snapshots used to verify intent and detect ordering races |

The current baseline is conservative: it includes the affected tables, not just a tiny changed field. It is separate from `before`, which belongs to each individual row change.

**Current code — [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts:90)**

```ts
    const changes = explicitChanges ?? dataChanges(before, after);
    if (!changes.length) return;
    const mutation: Mutation = {
      id: crypto.randomUUID(), deviceId: await this.deviceId(), generation: await this.generation(), command, changes,
      base: command.type === 'mergeLocal' ? {} : Object.fromEntries([...new Set(changes.map(c => c.table))].map(table => [table, before[stateKey(table)].map(encodeRow)])),
    };
    await this.db.writeTransaction(async tx => {
      if (this.userId) await this.setSetting(`mutation:${mutation.id}`, mutation, tx);
      for (const change of changes) await this.put(tx, change.table, change.id, change.after, mutation);
    });
  }
```

**Read this as:** compute the differences, build the complete mutation once, and—in one local transaction—save its recovery record and changed rows. The PowerSync queue rows carry a small reference to that saved record.

For an account mutation, the local transaction prevents this split outcome:

```text
Row saved successfully.
Process exits before the upload description is saved.
```

Either the transactional writes commit together or they do not. For anonymous data, local-only table configuration prevents an upload queue from accumulating. The code can reuse the same domain path without pretending anonymous edits are awaiting a server.

UUIDs are generated on the client. A client can create records while offline without asking a server to allocate an ID. The same IDs survive migration, transfer and portable backup import.

## 8. Uploading: PowerSync calls our connector

When a signed-in workspace connects, it gives PowerSync two callbacks:

- `fetchCredentials`: obtain a token and the PowerSync endpoint.
- `uploadData`: submit queued work through our application API.

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:212)**

```ts
      fetchCredentials: async () => {
        if (this.epoch !== epoch || this.lastSignedInId !== userId) return null;
        try {
          const token = await this.cloud.token(userId);
          return this.epoch === epoch ? { endpoint: this.cloud.config.powerSyncUrl, token } : null;
        }
        catch (error) { if (this.epoch === epoch && (error as Error).message.includes('Sign in again')) { this.account.needsSignIn = true; this.emit({ type: 'accountChanged', account: this.account }); } throw error; }
      },
```

**Read this as:** only supply credentials for the account and epoch that opened this connection. Use a Supabase session token to authenticate to the PowerSync service. If signing in again is required, expose that state to the UI.

This token is not the privileged database writer key. It represents the signed-in user.

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:224)**

```ts
        const transaction = await database.getNextCrudTransaction();
        if (!transaction) return;
        const metadata = transaction.crud.find(x => x.metadata)?.metadata;
        if (!metadata) throw new Error('Pending transaction has no recovery metadata.');
        const mutation = await store.pendingMutation(metadata);
        let result: MutationOutcome;
        try { result = await this.call<MutationOutcome>('mutate', { mutation }, userId); failures = 0; retryAt = 0; }
        catch (error) {
          retryAt = Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5));
          if (this.epoch === epoch && (error as Error).message.includes('Sign in again')) {
            this.account.needsSignIn = true; this.emit({ type: 'accountChanged', account: this.account });
          }
          throw error;
        }
        if (this.epoch !== epoch) return;
        // Applied, conflicted and rejected transactions all have durable server receipts.
        await store.setSetting(`receipt:${mutation.id}`, result);
        await transaction.complete(result.checkpoint);
        if (result.status === 'applied') await store.deleteSetting(`mutation:${mutation.id}`);
        if (!((await database.getUploadQueueStats()).count)) await store.setSetting('generation', result.generation);
```

**Read this as:**

```text
Take the next complete local CRUD transaction.
Load its saved mutation using the queue metadata.
Submit that mutation to the authenticated API.
If transport fails, keep the queue entry and retry later.
If the server returns a durable outcome, record it locally.
Acknowledge the queue transaction.
For applied work, remove the no-longer-needed mutation recovery record.
```

**CRUD** means create, read, update and delete. Here the CRUD transaction groups queued writes; it is not a new product entity.

Notice that queue completion happens for **applied, conflict and rejected** outcomes. Completion means the upload has a durable disposition. It does not mean every desired value won.

For a conflict or rejection, the server saves candidate data before acknowledgement, and the local mutation record remains available. This prevents one permanently unaccepted transaction from blocking all unrelated uploads forever. Dependent later edits still have to pass reconciliation and may need their own recovery; there is no guarantee that every dependent action can automatically proceed.

Network failures and unsuccessful HTTP responses take a different path. The queue entry is not acknowledged, and upload backoff grows up to 30 seconds. PowerSync also runs its connection retry loop. Account switching or closing the service can abort a pending retry wait.

## 9. The HTTP request and the server's trust boundary

**Current code — [cloud-client.ts](/Users/kiarash/Desktop/productivity-app/src/main/cloud-client.ts:82)**

```ts
  async call<T>(action: string, input: object = {}, expectedUserId?: string): Promise<T> {
    const response = await fetch(`${this.config.supabaseUrl}/functions/v1/doer-api`, {
      method: 'POST', headers: { apikey: this.config.publishableKey, Authorization: `Bearer ${await this.token(expectedUserId)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, action }), signal: AbortSignal.timeout(25_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `Cloud request failed (${response.status}).`);
    return result as T;
  }
```

**Read this as:** send a JSON action to `/functions/v1/doer-api`, attach the public project key and the user's bearer token, and reject unsuccessful HTTP responses. Each request has a timeout.

The public key identifies the Supabase project. The bearer token proves the user's authenticated session. Neither is the server writer credential.

### Why validate again on the server?

A desktop binary can be modified. Someone can also call the HTTP endpoint without using our renderer. Local validation makes the app pleasant and consistent; server validation protects the shared database.

**Current code — [source.ts](/Users/kiarash/Desktop/productivity-app/supabase/functions/doer-api/source.ts:18)**

```ts
      const auth = await requestFetch(`${config.url}/auth/v1/user`, { headers: authHeaders });
      if (!auth.ok) {
        const temporary = auth.status === 429 || auth.status >= 500;
        return Response.json({ error: temporary ? 'Authentication service is temporarily unavailable. Your offline changes remain saved.' : 'Sign in again to resume sync.' }, { status: temporary ? auth.status : 401, headers });
      }
      const user = await auth.json() as { id: string };
```

**Read this as:** ask Supabase Auth to verify the supplied token. Only continue after receiving a verified user identity. An unavailable authentication service is treated differently from an invalid session.

The server derives ownership from `user.id`. It does not accept an arbitrary `userId` in the uploaded JSON as authorization.

The function configuration disables the gateway's default JWT verification, but the handler still requires a bearer token and verifies it through Auth on every request. `verify_jwt = false` here does **not** mean “anonymous writes allowed.”

### Why reuse the domain code on the server?

The server reconstructs a baseline, replays the command through the same reducer, and compares the expected changes with the uploaded changes.

**Current code — [sync-merge.ts](/Users/kiarash/Desktop/productivity-app/src/domain/sync-merge.ts:59)**

```ts
      const expected = applyDomainCommand(base, mutation.command, { id: created?.id ?? mutation.id, userId, now: stamp });
      if (stable(dataChanges(base, expected.data)) !== stable(mutation.changes)) return reject('Mutation does not match its domain command.');
    }
```

**Read this as:** “Given the state you say you had, does this command actually produce these row changes?” A client cannot call its action `renamePursuit` while smuggling unrelated edits into the same envelope.

That check is followed by reconciliation against the current server state. The client baseline is evidence of its editing context, not a license to overwrite whatever exists now.

For first-time imports, the special `mergeLocal` operation has no shared baseline. It follows explicit import reconciliation rules and still undergoes ownership and whole-data validation. It does not pretend a local import is an ordinary rename.

## 10. Postgres makes the server decision durable

The Edge Function calculates a candidate outcome. It then asks Postgres to commit it. Calculating in TypeScript and committing in SQL are separate because another client could change the account between those two moments.

**Current code — [source.ts](/Users/kiarash/Desktop/productivity-app/supabase/functions/doer-api/source.ts:82)**

```ts
        const merged = mergeMutation(state, mutation, user.id);
        const conflict: SyncConflict | null = merged.status === 'applied' ? null : { id: crypto.randomUUID(), mutation, reason: merged.reason ?? 'Mutation needs attention.', cloud: cloudCandidates(state, mutation), revision: state.revision + 1, status: 'open' };
        try {
          const result = await rpc<MutationOutcome>('doer_commit', { p_revision: state.revision, p_generation: state.generation, p_id: mutation.id, p_request: body.action === 'resolve' ? { id: body.id, choice: body.choice, revision: body.revision, text: body.text ?? null } : mutation, p_status: merged.status, p_changes: merged.changes, p_conflict: conflict, p_resolve: resolving });
          console.info('doer-api', { operationId, status: result.status, revision: result.revision });
          return Response.json({ ...result, message: merged.reason }, { headers });
```

**Read this as:** read the current account, decide whether the mutation applies or needs attention, and submit that decision with the revision we examined. Log the operation identity and outcome, not the user's text.

The SQL `doer_commit` function locks the account settings row and checks the revision inside the transaction:

**Current code — [20261121223739_restrict_mutation_api.sql](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121223739_restrict_mutation_api.sql:19)**

```sql
  select * into a from public.account_settings where id=u for update;
  if not found then raise exception 'Initialize account first'; end if;
  select * into receipt from doer_private.mutation_receipts where user_id=u and id=p_id;
  if found then
    if receipt.request is distinct from p_request then raise exception 'Mutation ID reused with another payload'; end if;
    return receipt.outcome;
  end if;
  if a.revision<>p_revision or a.generation<>p_generation then raise exception 'Account changed; retry' using errcode='40001'; end if;
```

**Read this as:**

```text
Lock this account's commit gate.
If this mutation ID already has a receipt:
    Require the same request payload.
    Return the outcome saved the first time.
Otherwise:
    Require the same revision and generation the API examined.
    Continue only if the account has not changed underneath that decision.
```

`FOR UPDATE` locks that account row while the transaction is in progress. Writes for the same account therefore coordinate through one gate. This is deliberately simpler than allowing unrelated account transactions to commit without any shared revision check.

If another client wins the race, SQL raises `40001`, used here as the retry signal. For an ordinary mutation, the Edge handler rereads and recomputes, for up to four attempts. Conflict resolution instead asks the user to refresh rather than silently changing the meaning of an explicit choice.

Within a successful commit, Postgres writes either accepted entity rows or a durable recovery/conflict record, increments the account revision, and saves a receipt:

**Current code — [20261121223739_restrict_mutation_api.sql](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121223739_restrict_mutation_api.sql:40)**

```sql
  update public.account_settings set revision=revision+1 where id=u returning * into a;
  outcome := jsonb_build_object('status',p_status,'revision',a.revision,'generation',a.generation,'conflictId',p_conflict->>'id');
  insert into doer_private.mutation_receipts(user_id,id,request,outcome) values(u,p_id,p_request,outcome);
```

**Read this as:** store the result of this action with its stable mutation ID, in the same transaction as the decision it describes.

### Why receipts matter: the lost-response example

```text
1. Mac A uploads mutation M.
2. The server commits M.
3. The response is lost on the network.
4. Mac A still has M in its local queue.
5. Mac A retries M.
6. The server returns M's original receipt.
```

Without a receipt, a retry could repeat an action. “Retry-safe” is often called **idempotent**: delivering the same mutation again has the effect of one accepted delivery. Reusing its ID for a different payload is rejected.

### Why a reorder is one transaction

Moving one item can update several siblings' positions. The local mutation groups those changes; the server commits the accepted changes atomically. Other clients should not receive a half-applied server reorder simply because the operation touched multiple rows.

The local and server transactions are two separate transactions on two separate machines. There is no lock spanning the internet. Durable queues, receipts, reconciliation and revisions connect them safely over time.

## 11. Security: account separation happens in several places

Public signup means anyone can create an account. It does not make account data public.

### Record identity includes the owner

Cloud entity primary keys use `(user_id, id)`. The entity UUID remains portable, while its identity in the cloud is scoped to an account. Two accounts can import the same backup UUID without becoming owners of one shared record.

For a play's parent reference, the SQL includes:

**Current code — [20261121214332_accounts_and_sync.sql](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121214332_accounts_and_sync.sql:22)**

```sql
  primary key(user_id,id), foreign key(user_id,pursuit_id) references public.pursuits(user_id,id) deferrable initially deferred
);
```

**Read this as:** a play belongs to an account, and its pursuit must exist in that same account. Knowing another user's pursuit UUID is not enough to attach a play to it. `deferrable initially deferred` lets Postgres check that parent relationship at transaction completion, so a multirow transaction can establish its references together without committing an invalid final result.

The database also enforces the daily-status rule:

**Current code — [20261121214332_accounts_and_sync.sql](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121214332_accounts_and_sync.sql:36)**

```sql
create unique index daily_status_active on public.daily_statuses(user_id,pursuit_id,day) where deleted_at is null;
```

**Read this as:** for one account, one pursuit and one day, at most one status row may be active. Soft-deleted historical rows do not count as an active status.

Normal synchronized deletion uses `deleted_at`, a **tombstone**, rather than removing the row immediately. Other clients can receive that deletion, and reconciliation can detect deletion-versus-edit races. Account-wide restore is a separate replacement operation and does physically remove old account entity rows inside its transaction.

### Supabase RLS protects reads through the database API

RLS means **row-level security**. The migrations enable it and create an ownership rule equivalent to this teaching version:

```sql
-- Reading-friendly equivalent of the policy generated by the migration.
create policy own_rows on public.pursuits
for select to authenticated
using (user_id = (select auth.uid()));
```

Read this as: a signed-in caller can select only rows whose owner matches their verified database identity. The real migration applies the ownership policy to all seven public sync tables.

Ordinary `anon` and `authenticated` clients do not receive direct entity-write permission. They cannot bypass our domain validation by calling a raw table update.

### The privileged writer path is deliberately narrow

The Edge Function uses its server credential for commit/restore RPCs and supplies the identity it just verified. The SQL function checks that this is the server writer path:

**Current code — [20261121223739_restrict_mutation_api.sql](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121223739_restrict_mutation_api.sql:3)**

```sql
create function doer_private.require_writer() returns uuid
language plpgsql stable security invoker set search_path = '' as $$
declare u uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Use the application mutation API' using errcode='42501';
  end if;
  u := (current_setting('request.headers',true)::jsonb->>'x-doer-user')::uuid;
  if u is null then raise exception 'Verified user identity required' using errcode='42501'; end if;
  return u;
end $$;
```

**Read this as:** only a server-role request may enter this write function, and it must include the verified target user. A client cannot gain that role by supplying the same HTTP header with its ordinary user token.

The commit/restore SQL functions use `SECURITY DEFINER`, so they run with their owner's database privileges. Their explicit identity checks, pinned search path, restricted callable roles and row ownership validation are therefore essential. You should not imagine that RLS alone protects this privileged write path.

Snapshot/timezone functions are different: signed-in users can call those account-scoped RPCs, and those functions derive ownership from `auth.uid()` themselves.

### PowerSync has its own download boundary

**Current code — [sync-config.yaml](/Users/kiarash/Desktop/productivity-app/infra/powersync/sync-config.yaml:1)**

```yaml
config:
  edition: 3
streams:
  account:
    auto_subscribe: true
    queries:
      - SELECT * FROM pursuits WHERE user_id = auth.user_id()
      - SELECT * FROM plays WHERE user_id = auth.user_id()
      - SELECT * FROM moves WHERE user_id = auth.user_id()
      - SELECT * FROM daily_statuses WHERE user_id = auth.user_id()
      - SELECT * FROM blocks WHERE user_id = auth.user_id()
      - SELECT * FROM account_settings WHERE user_id = auth.user_id()
      - SELECT * FROM sync_conflicts WHERE user_id = auth.user_id()
```

**Read this as:** automatically subscribe the client to seven queries, each filtered by the verified account identity. The client does not choose someone else's `user_id` as an arbitrary subscription parameter.

PowerSync's replication connection is not an ordinary user request passing through Supabase RLS. Download filters must therefore express the ownership boundary independently. RLS controls database API access; Sync Streams control which rows reach a local replica. [PowerSync RLS and Sync Streams](https://docs.powersync.com/integrations/supabase/rls-and-sync-streams).

A useful way to remember the boundaries:

```text
Normal database read -> database grants and RLS
Application write    -> verified Edge API + restricted SQL writer + constraints
PowerSync download   -> verified token + account-filtered Sync Streams
```

## 12. Downloads: how another client's edit appears here

Suppose Mac A successfully renames a pursuit while Mac B is closed.

```text
Mac A's upload is accepted into Postgres.
PowerSync observes the database change through replication.
Mac B later opens its saved account workspace.
Mac B reconnects and downloads changes into its local SQLite replica.
A local database notification tells WorkspaceService to refresh.
WorkspaceService publishes a new domain snapshot.
The renderer store updates and React redraws.
```

The desktop does not need to poll a custom “give me all changes since Tuesday” API. PowerSync handles the download synchronization machinery.

The application still needs to turn a changed database into changed application state:

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:102)**

```ts
    this.disposeWatch = store.db.onChange({ onChange: () => { if (epoch === this.epoch) this.scheduleRefresh(); } }, { tables: [...entityTables, 'account_settings', 'sync_conflicts'], throttleMs: 30 });
```

**Read this as:** watch the domain tables, account settings and conflicts; when they change, schedule a refresh for this workspace only. Notifications are throttled, and refresh scheduling also coalesces nearby events.

Local commands explicitly refresh too. A watcher can produce additional notifications, so correctness should not depend on exactly one event per user action.

During refresh, the service reconciles the local timer against downloaded preset definitions:

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:123)**

```ts
    const active = this.timer.getState().active;
    if (active) {
      const block = data.blocks.find(x => x.id === active.id && !x.deletedAt);
      if (block) {
        if (active.name !== block.name || active.allocationSeconds !== block.allocationSeconds) this.timer.syncActiveBlock({ id: block.id, name: block.name, allocationSeconds: block.allocationSeconds });
      } else this.timer.removeBlock(active.id);
    }
    for (const id of Object.keys(this.timer.getState().accumulatedMsByBlock)) if (!data.blocks.some(b => b.id === id && !b.deletedAt)) this.timer.removeBlock(id);
    this.emit({ type: 'domainChanged', domain: data });
```

**Read this as:** update an active timer's name/budget if its preset changed; remove its selection if the preset was deleted; clear totals for presets that no longer exist; then publish the latest domain state. This changes local runtime to remain consistent with shared definitions without replicating timer ticks.

The UI reads its local replica even while online. The cloud is the accepted account state; the local replica can temporarily include optimistic edits that have not been accepted. “Source of truth” needs that qualification now: local SQLite is the desktop's immediate read/write surface, and Postgres holds the reconciled shared state.

### What the account menu's sync states mean

| Internal phase | User-facing meaning |
|---|---|
| `local` | Anonymous workspace; no account upload is expected |
| `syncing` | Connecting/catching up, transferring data, or working through queued changes |
| `synced` | Connected and caught up according to current SDK state, with no queued uploads |
| `offline` | Account workspace is available, but the sync connection is unavailable or has failed |
| `needsSignIn` | Cached work is retained; authentication must be renewed before network sync resumes |
| `conflicts` | Open recovered transactions need review |
| `error` | Setup/bootstrap or other sync work needs attention; the menu includes an explanation |

The service also exposes queue count, the SDK's last successful sync time and retry access. Queue count reflects queued CRUD entries, so a multirow reorder can represent more than one pending change even though it was one gesture. The menu's phase is a useful status summary, not proof that every historic conflict was silently solved.

## 13. Accounts: email codes, tokens and secure persistence

The user-facing flow is:

```text
Enter an email -> request code -> receive email -> enter code -> verify -> open account
```

**Current code — [cloud-client.ts](/Users/kiarash/Desktop/productivity-app/src/main/cloud-client.ts:53)**

```ts
    const { error } = await this.client.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true } });
    if (error) throw new Error(error.message);
  }
  async verifyCode(email: string, token: string): Promise<AccountState> {
    if (!this.client) throw new Error('Cloud sign-in has not been configured.');
    if (!/^\d{6,10}$/.test(token)) throw new Error('Enter the code from your email.');
    const { error } = await this.client.auth.verifyOtp({ email, token, type: 'email' });
    if (error) throw new Error(error.message);
    this.client.auth.startAutoRefresh();
    return this.account();
  }
```

**Read this as:** ask Supabase to send an email code. `shouldCreateUser: true` allows self-service account creation if that email is new. When the code is verified, start session refresh and return the current account state.

The UI sends only account commands over the existing bridge. The renderer does not create its own Supabase client.

### The credentials involved

| Value | Meaning | Where it may live here |
|---|---|---|
| Public project key | Identifies the Supabase project for API use | Desktop public configuration |
| User access token | Short-lived proof of an authenticated user session | Electron main; transmitted to the authorized services |
| Refresh token | Allows the Auth SDK to renew that session | Encrypted persisted session, managed in main |
| Server writer credential | Authorizes privileged database functions | Supabase function environment only |

An access token is a JWT: a signed set of claims about a session. A valid signature/verification establishes the identity those claims represent. It does not automatically decide every domain permission or conflict outcome.

A refresh token is not another copy of the email code. The code establishes the session; the session can then renew without asking for a fresh email on each request.

### What is encrypted on the Mac?

**Current code — [cloud-client.ts](/Users/kiarash/Desktop/productivity-app/src/main/cloud-client.ts:27)**

```ts
          setItem: async (_key, value) => {
            if (!encryption.isEncryptionAvailable()) throw new Error('Secure session storage is unavailable.');
            await mkdir(directory, { recursive: true });
            const temporary = `${sessionPath}.tmp`;
            await writeFile(temporary, encryption.encryptString(value), { mode: 0o600 });
            await rename(temporary, sessionPath);
          },
```

**Read this as:** if secure encryption is available, encrypt the SDK's serialized session, write a temporary file with owner-only permissions, and rename it into place. Do not persist plaintext as a fallback.

Main injects Electron `safeStorage`, which uses the macOS-backed encryption facility. The code stores an encrypted blob in `session.encrypted`; it is not storing each session field as a separate Keychain item. Tests can inject another encryption implementation without changing account orchestration.

The renderer receives displayable account state—email, user ID, timezone, `needsSignIn`—rather than access or refresh tokens.

### Offline is different from signed out

If a token refresh cannot reach the network, the app can retain its cached workspace and local edits. If credentials require reauthentication, it requests sign-in before resuming network sync. Neither situation means “delete the account database.”

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:266)**

```ts
      case 'signOut': {
        this.timer.pause(); await this.store.serial(async () => undefined); await this.store.db.disconnect();
        await this.cloud.signOut(); await this.local.setSetting('activeAccount', null);
        await this.activate(this.local, { ...localAccount(), configured: !!this.cloud.client }); return;
      }
```

**Read this as:** explicit sign-out pauses the timer, waits for queued local persistence, disconnects sync, removes the local session, clears the remembered active account, and activates the anonymous workspace. It preserves the signed-out account's cache and pending edits in its own file.

Session removal here uses Supabase's local sign-out scope. It is not an instruction to delete all account data or sign every other device out.

### Email delivery is separate from account architecture

The code supports self-service email-code signup. Actual delivery also depends on hosted Auth settings and email templates. The local environment includes code templates and a captured mailbox. The operations notes retain hosted email delivery/template verification as rollout work; this guide does not claim it was retested while writing the document.

The built-in hosted sender has delivery restrictions and is not a general public-signup mail service. That affects deployment readiness, not the account isolation or queue design. [Supabase SMTP documentation](https://supabase.com/docs/guides/auth/auth-smtp).

## 14. First sign-in: claiming existing anonymous work

Signing in should not discard the data you made before having an account. It also should not overwrite a populated cloud account with an unrelated local snapshot.

The transfer path roughly does this:

```text
Read the account's current generation and settings.
Check whether this anonymous workspace is already claimed or archived.
Save a recovery backup of its contents.
Durably queue an account-owned merge, with parents before children.
Copy the local timer state into that account workspace.
Mark this transfer queued for that account.
Clear/archive the anonymous source after its contents are durably queued.
Let normal upload reconciliation decide the cloud outcome of each imported record.
```

The ownership/archiving guards are small but consequential:

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:180)**

```ts
    const owner = await this.local.setting<string | null>('claimedBy', null);
    if (owner && owner !== this.account.userId) return;
    if (await this.local.setting('transferArchived', false)) return;
```

**Read this as:** data claimed for Alice cannot automatically transfer into Bob's account. A transfer that was already archived cannot run again merely because somebody signs in.

Imported rows preserve entity UUIDs and get the destination account owner. First-transfer rows use a `mergeLocal` intent with no shared baseline:

| Local/cloud relationship | What reconciliation does |
|---|---|
| Different UUIDs | Treat them as separate records, even if names look similar |
| Same UUID, same meaningful content | Deduplicate; timestamp differences alone do not define a content conflict |
| Same UUID, different content, no shared baseline | Preserve a conflict rather than guessing which side wins |
| Daily statuses with different IDs but same pursuit/day | Compare using the natural pursuit/day identity so the uniqueness rule survives |

The name is not the identity. Two pursuits named “Fitness” can be two distinct pursuits.

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:196)**

```ts
    // The source is archived once its complete contents are durably queued in the account database.
    // It must not remain visible after sign-out while uploads are still pending.
    await this.local.replaceLocal({ pursuits: [], plays: [], moves: [], statuses: [], blocks: [] }, this.options.today);
    await this.local.setSetting('timer', emptyTimer(this.options.today));
    await this.local.setSetting('transferArchived', true);
  }
```

**Read this as:** once the account database durably holds the queued candidates, remove them from the anonymous source and mark it archived. Signing out must not reveal already-transferred account work as anonymous data while uploads are still pending.

“Archived” here means the transfer flags and retained recovery copy; it is not another hidden live workspace containing an editable duplicate dataset. The account queue is the durable destination for pending work.

If a crash interrupts transfer, retained IDs and markers allow resumption. Because row imports are queued individually with parents first, a conflict on one matching UUID does not by itself discard unrelated imported rows. A later anonymous edit starts a new transfer identity.

The timer is copied locally into the first account workspace, not uploaded as shared elapsed time. Appearance and onboarding remain device preferences.

## 15. Conflicts: compare the baseline, local intent and current cloud

A useful three-version vocabulary is:

```text
Baseline: what this client had before editing
Local:    what this client wants after its edit
Cloud:    what the server has now
```

The server compares each field the local action actually changed.

**Current code — [sync-merge.ts](/Users/kiarash/Desktop/productivity-app/src/domain/sync-merge.ts:93)**

```ts
        for (const field of fields) if (stable(current[field]) !== stable(baseline[field]) && stable(current[field]) !== stable(desired[field])) return conflict(`Both clients changed ${field.replaceAll('_', ' ')}.`);
        merged = { ...current, updated_at: desired.updated_at };
        for (const field of fields) merged[field] = desired[field];
```

**Read this as:** if the cloud value differs both from the old baseline and from the desired value, both sides changed that field differently. Ask for resolution. Otherwise copy the locally changed fields onto the current cloud row, preserving unrelated cloud edits.

### Work through an independent-field example

```text
Baseline: name = Focus,     allocation = 3600
Mac A:    name = Deep work, allocation = 3600
Mac B:    name = Focus,     allocation = 5400
```

If A uploads first, the server now has `Deep work / 3600`. B's actual change is allocation. Cloud allocation still equals B's baseline allocation, so B's upload can produce `Deep work / 5400` without restoring the old name.

Now change the example:

```text
Mac A renames Focus to Deep work.
Mac B renames Focus to Concentration.
```

Both changed the same field differently, so neither is silently discarded. If both chose `Deep work`, the equal desired values are compatible.

### Some fields must be considered together

**Current code — [sync-merge.ts](/Users/kiarash/Desktop/productivity-app/src/domain/sync-merge.ts:88)**

```ts
        const group = ['bucket', 'completed_on', 'recurrence', 'sort_order', 'now_sort_order'];
        if (fields.includes('deleted_at') || current.deleted_at !== baseline.deleted_at) {
          if (stable(semantic(current)) !== stable(semantic(baseline)) && stable(semantic(current)) !== stable(semantic(desired))) return conflict('A deletion conflicts with an edit.');
        }
        if (change.table === 'plays' && fields.some(k => group.includes(k)) && group.some(k => stable(current![k]) !== stable(baseline[k]) && stable(current![k]) !== stable(desired[k]))) return conflict('Play completion, recurrence, or ordering changed on another client.');
```

**Read this as:** deletion versus a competing edit needs attention. For plays, bucket, completion date, recurrence and related positions form a coherent state. Do not merge them independently into a combination that neither user's operation intended.

For explicit reorder/sort/archive operations, the current code compares ordering projections of the affected **table baselines**. This is more conservative than checking only one visual list: a concurrent ordering change elsewhere in the same table can also require resolution. The implementation favors a visible conflict over inventing a merged numeric ordering.

| Concurrent situation | Expected treatment |
|---|---|
| Different independent fields | Merge when domain validation allows it |
| Same field, same value | Accept the compatible value |
| Same field, different values | Conflict |
| Delete versus a competing edit | Conflict |
| Incompatible recurring completion/bucket/order state | Conflict |
| Competing explicit reorder baselines | Conflict |
| Invalid operation or malformed ownership | Rejected; do not apply it |
| Older account generation after restore | Recover explicitly; do not replay automatically |

### How the conflict UI works

An unaccepted transaction is stored with its full mutation, reason and cloud candidates. The screen displays local/cloud values and offers **Keep local**, **Keep cloud**, **Use combined text** for supported single-record text changes, and **Save recovery copy**.

Resolution is another authenticated server action, not a renderer-side SQLite overwrite. It refetches current cloud values and checks the account revision the user reviewed.

“Keep local” rebases the originally edited fields onto current cloud data when a baseline exists, preserving independent cloud changes. “Keep cloud” accepts the cloud version and resolves the saved candidate. Combined text uses the text the user entered and undergoes validation. If the cloud changed after the review, the user must refresh before confirming that decision.

A processable mutation that receives a `rejected` outcome also gets an open durable recovery record; the current UI presents it through this same review/recovery mechanism. There is not a completely separate rejection inbox. Choosing local cannot make invalid data bypass validation.

Distinguish that outcome from a request that cannot reach the commit stage: invalid authentication, invalid JSON or malformed mutation identity can return an HTTP error instead of a durable application outcome. The connector retains that queue entry and retries with backoff. It does not automatically convert every HTTP 400 into a resolved or server-preserved rejection.

## 16. Revisions, epochs and generations solve different problems

It is easy to confuse a domain revision, an account revision, a workspace epoch and an account generation. Keep them separate:

| Name | Scope | What it protects against | What makes it change |
|---|---|---|---|
| Domain revision | In-memory repository read sequence | Older domain snapshots replacing newer snapshots in one workspace | Loading domain state increments it |
| Timer revision | Local timer controller | Out-of-order timer snapshots | Local timer state transitions |
| Workspace epoch | Application workspace activation | Alice's delayed events/commands affecting Bob or the anonymous workspace | Activating a workspace |
| Account revision | Shared Postgres account settings | A server decision committing against changed cloud data | Accepted commits, recorded conflict/rejection outcomes, timezone changes, restores |
| Account generation | Shared account restore era | Old offline writes undoing a replacement restore | Account-wide restore |

A domain revision is not a global cloud version or a count of successful user edits. The repository increments it when loading data; it resets with a new repository instance. A timer revision is also local. Neither decides which of two offline users “wins.”

### Epochs handle account-switch races

**Current code — [app-store.ts](/Users/kiarash/Desktop/productivity-app/src/renderer/app-store.ts:68)**

```ts
    if (event.type === 'workspaceChanged') {
      if (event.state.workspace.epoch < current.workspace.epoch) return;
      this.state = event.state; this.notify(); return;
    }
    if (event.workspace.epoch !== current.workspace.epoch || event.workspace.id !== current.workspace.id) return;
```

**Read this as:** a workspace-change event can replace the whole cache and reset the relevant state. Other state events must match the current workspace identity and epoch. Late events from an old activation are discarded.

Why both identity and epoch? Alice can sign out and later sign back into Alice. Her UUID is the same; that does not make an old delayed event from the previous activation current.

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:253)**

```ts
    const { workspace: scope, ...payload } = value as AppCommand;
    // Account transitions must not overlap a mutation or another transition.
    const operation = this.lifecycle.then(() => {
      const current = this.workspace();
      if (scope && (scope.id !== current.id || scope.epoch !== current.epoch)) throw new Error('The workspace changed. Please try the action again.');
      return this.dispatchValue(payload as AppCommand);
    });
    this.lifecycle = operation.catch(() => undefined); return operation;
  }
```

**Read this as:** remove the scope wrapper, serialize the operation with account transitions, and check that its intended workspace is still active immediately before executing it.

Renderer commands always attach scope. The shared command type permits it to be absent for internal main-process calls. That optional scope is an intentional internal convenience, not the removed fallback for an old renderer.

The UI also keys workspace-sensitive components by epoch. Account switching remounts them, clearing an old editor or form that could otherwise hold values from the previous dataset. Native navigation events carry no domain data and are a separate, unscoped event type.

## 17. Backup restore: replacement needs a new generation

A portable backup still uses `doer.backup`, version 1. It contains domain rows, preferences and portable timer state. It does not export PowerSync's internal tables, session tokens, upload queues, or mutation receipts.

Local-only import retains its local replacement behavior. Signed-in import is deliberately different: it replaces synchronized data for the whole account, affecting every client.

### The signed-in restore sequence

```text
Read and validate the selected portable backup.
Read the destination account's cloud snapshot and revision/generation.
Save a local recovery backup and a cloud recovery snapshot.
Show the destination account, entity counts and replacement warning.
Wait for explicit confirmation.
Ask the server to replace the account, conditional on the previewed versions.
Atomically remove old account entities and insert imported entities.
Preserve imported UUIDs; assign ownership to the authenticated account.
Increment account revision and generation.
Reconnect the importing client to the replacement dataset.
Apply portable preferences/timer state on the importing Mac only.
```

A cloud recovery snapshot is packaged using the portable backup envelope, but cloud data does not contain shared running timers or appearance. Those portions are filled with local/default values; the preserved cloud content of interest is the synchronized entity dataset.

The preview is stored in the account workspace and bound to the account user ID. A preview ID alone is not permission to restore into whichever account happens to be active later.

### Why compare the preview revision?

```text
You preview replacing account revision 40.
Another client creates a move, producing revision 41.
You confirm the old preview.
```

The server rejects that stale preview. The application asks for a fresh preview and confirmation so the new work is not silently erased under an outdated decision.

### Why revision is not enough for old offline clients

Suppose Mac B made edits offline before the restore. Mac A restores a backup and reconnects. B comes back much later.

A revision can tell a fresh commit that the account changed, but the mutation still needs to express that it belongs to the pre-restore dataset. That is what `generation` records.

**Current code — [20261121223739_restrict_mutation_api.sql](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121223739_restrict_mutation_api.sql:63)**

```sql
  update public.sync_conflicts set status='resolved' where user_id=u;
  update public.account_settings set generation=generation+1,revision=revision+1 where id=u returning * into a;
  outcome:=jsonb_build_object('status','applied','revision',a.revision,'generation',a.generation);
  insert into doer_private.mutation_receipts(user_id,id,request,outcome) values(u,p_id,p_rows,outcome);
```

**Read this as:** close old conflict entries as part of replacement, increment the account's restore generation and revision, and save a retry receipt for the restore itself. This happens within the restore transaction that replaces the entity tables.

**Current code — [sync-merge.ts](/Users/kiarash/Desktop/productivity-app/src/domain/sync-merge.ts:39)**

```ts
  if (mutation.generation !== snapshot.generation) return conflict('The account was restored. Recover this older offline work explicitly.');
```

**Read this as:** if a queued mutation belongs to a different account generation, preserve it as recoverable work. Do not automatically reinterpret it against the restored dataset.

A restore is an intentional new starting point. Old queued writes cannot silently recreate deleted cloud-only records just because the client finally found Wi-Fi.

### What the importing Mac does after the server accepts

**Current code — [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts:346)**

```ts
    const result = await this.call<MutationOutcome>('restore', { id, revision: saved.preview.revision, generation: saved.preview.generation, backup: saved.backup });
    // Preserve pending candidate values before clearing optimistic rows from the previous account generation.
    await this.saveRecovery('pre-restore-pending', { data: await this.currentBackup(), pending: await this.store.db.getAll('SELECT * FROM ps_crud') });
    await this.store.db.disconnectAndClear({ clearLocal: false });
    await this.store.setSetting('generation', result.generation);
    await this.applyLocalBackupState(saved.backup);
    await this.store.setSetting('restore', null);
    await this.connect(); await this.refresh(this.epoch);
  }
```

**Read this as:** save the local snapshot and pending queue before clearing optimistic account rows; retain local settings, adopt the new generation, apply the backup's local-only state, and reconnect for authoritative downloads.

Other clients' old queues are not physically deleted by that API call. Their old generations are detected when they upload, creating recoverable conflicts.

Timer import follows the existing rules: exported running time is materialized into elapsed totals, imported timers are paused, and timer data from another local day is reset. Appearance and onboarding from the backup apply on this Mac. The server account's identity is never imported from a backup.

## 18. Timezones and dates: two related meanings of “today”

There are two clocks to keep straight:

- The desktop's local date controls its day-scoped timer behavior and current desktop view.
- The account has a stored IANA timezone such as `America/Toronto`, initialized when its first snapshot/settings are created and editable in the account UI.

An IANA timezone includes daylight-saving rules; it is more meaningful than a fixed offset such as “UTC minus five hours.”

Existing `day` keys are preserved through migration and sync. A move for `2026-08-21` does not get shifted to another date because a second Mac is in another timezone. Domain commands with dates carry explicit validated day strings.

The snapshot RPC validates a supplied timezone against Postgres timezone names and initializes settings only if they do not already exist. A later device does not overwrite the account default merely by opening Doer. Downloaded timezone changes update the account slice.

The account default is useful for future remote callers that need a default date. This phase does not implement an MCP command that interprets “today”; a future adapter will need to choose an explicit date or use this stored default. Changing the account timezone also does not rewrite this Mac's operating-system timezone or retroactively redate history.

## 19. Why there is still a legacy migration reader

The old application stack was removed:

```text
Removed: AppService, SqliteDomainService, BackupService, SqliteDatabase
Current: WorkspaceService, WorkspaceDatabase, shared domain commands
Retained: a small one-time reader for the old on-disk format
```

Old application behavior and old file compatibility are different responsibilities. Keeping two live implementations would create confusing duplication. Keeping a narrow import adapter lets an existing installation upgrade without pretending its old SQLite file is already a PowerSync database.

**Current code — [legacy-migration.ts](/Users/kiarash/Desktop/productivity-app/src/main/legacy-migration.ts:63)**

```ts
    const source = new Database(legacyPath, { readonly: true, fileMustExist: true });
    const temporary = `${backupPath}.${crypto.randomUUID()}.tmp`;
    try {
      // SQLite's backup API includes committed WAL data without checkpointing the source.
      await source.backup(temporary);
      await rename(temporary, backupPath);
    } finally {
      source.close();
      await rm(temporary, { force: true });
    }
  }
```

**Read this as:** open the old database read-only, use SQLite's backup API to create a complete snapshot, then atomically name it as the retained migration backup. Include committed write-ahead-log data without checkpointing or modifying the source.

The **WAL** is SQLite's write-ahead log. Copying only the main database file while committed changes are still in the WAL could miss data. That is why this is a database snapshot operation rather than a plain filesystem copy.

The reader maps historical rows into today's domain representation. It handles historical preferences that predate `onboarding_completed`, preserves entity IDs/history/order, and reads timer runtime without reviving deleted presets.

**Current code — [legacy-migration.ts](/Users/kiarash/Desktop/productivity-app/src/main/legacy-migration.ts:75)**

```ts
  const { data, preferences, timer } = readSnapshot(backupPath, today);
  await workspace.replaceLocal(data, today);
  await workspace.setSetting('preferences', preferences);
  await workspace.setSetting('timer', timer);
  await workspace.setSetting('legacyMigrated', true);
}
```

**Read this as:** import domain data, preferences and timer state, then mark migration complete last. An interruption before the final marker can be retried from the retained snapshot, even if the original file is later unavailable.

After successful migration, normal operations use only the workspace repository. Old-format fixtures live under tests to verify upgrades; they are not a second application implementation. The packaged upgrade test deliberately seeds an old database, while ordinary UI tests now seed current workspaces.

This migration is separate from **Supabase migrations**. SQLite migration moves an existing local user's data into the new persistence layout. Supabase migration files establish/version the server schema and database functions.

## 20. Packaging: why the database worker matters

The PowerSync Node SDK uses a native SQLite driver and background workers. Development succeeding does not prove the packaged macOS app can find or execute them.

A native dependency is compiled code loaded by the JavaScript runtime. A worker is another JavaScript execution thread. Both must be shipped in usable locations and be compatible with Electron.

**Current code — [forge.config.ts](/Users/kiarash/Desktop/productivity-app/forge.config.ts:9)**

```ts
    // Vite normally excludes every dependency. Native PowerSync workers must ship unbundled.
    ignore: (file) => !!file && !file.startsWith('/.vite') && !file.startsWith('/node_modules') && file !== '/package.json',
    asar: { unpackDir: 'node_modules' },
```

**Read this as:** include production dependencies in the application package and unpack them outside the `app.asar` archive so native modules and workers remain accessible.

**Current code — [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts:38)**

```ts
      database: { dbFilename: path.resolve(filename),
        openWorker: (filename, options) => {
          const target = typeof filename === 'string' ? filename.replace('/app.asar/', '/app.asar.unpacked/') : new URL(filename.href.replace('/app.asar/', '/app.asar.unpacked/'));
          return new Worker(target, { ...options, execArgv: [] });
        },
      },
```

**Read this as:** use an absolute database path as the SDK's database/lock identity, and redirect packaged worker paths from `app.asar` to the unpacked directory. Start the worker without inheriting unrelated process execution arguments.

Absolute filenames also prevent two different test/development data roots with the same SQLite basename from being mistaken for one sync lock identity.

The main Vite bundle keeps PowerSync, Supabase and `better-sqlite3` external instead of bundling their runtime internals into one JavaScript file. The old `node:sqlite` path has been removed. Packaged tests verify the real dependency/worker arrangement while production inspector-related Electron fuses remain disabled.

Closing the window normally hides the app; it does not mean Electron main, the tray or a running local timer has quit. Actual service shutdown stops watchers/retries, disconnects sync, waits for pending local persistence, and closes databases. A running timer can still be reconstructed from its saved start time after relaunch.

## 21. Local development and hosted production use the same design

The environment changes; the logical paths do not.

| Component | Local development | Production |
|---|---|---|
| Desktop database | Isolated file on the Mac | User's workspace file on the Mac |
| Auth / source Postgres | Local Supabase services | Dedicated hosted Doer Supabase project |
| Write API | Locally served `doer-api` | Deployed Supabase Edge Function |
| Download service | PowerSync service in Docker | PowerSync Cloud instance |
| Mail | Captured local mailbox | Configured Supabase Auth delivery |

The extra Postgres container in the PowerSync Compose setup stores PowerSync's own synchronization-service state. It is not a second application source database where we independently write pursuits. Supabase Postgres remains the account dataset source.

Desktop public configuration includes only:

```ts
// Reading-friendly configuration shape; values omitted intentionally.
{
  supabaseUrl: 'project API URL',
  publishableKey: 'public client key',
  powerSyncUrl: 'download service endpoint'
}
```

These are loaded from checked-in public configuration with optional `DOER_SUPABASE_URL`, `DOER_SUPABASE_KEY` and `DOER_POWERSYNC_URL` process-environment overrides. The app does not contain the server-role key, SMTP secrets, or database replication credentials.

A PowerSync production replication role can read the configured source tables. It is not the credential used by each signed-in desktop, and it should not replicate Auth tables or private receipts.

### Source versus generated Edge code

**Current code — [build-cloud.mjs](/Users/kiarash/Desktop/productivity-app/scripts/build-cloud.mjs:1)**

```js
import { build } from 'esbuild';
await build({ entryPoints: ['supabase/functions/doer-api/source.ts'], outfile: 'supabase/functions/doer-api/index.ts', bundle: true, format: 'esm', platform: 'neutral', target: 'es2022' });
```

**Read this as:** bundle the editable Edge entry point and its imported shared domain code into a deployable function entry file.

The source is [source.ts](/Users/kiarash/Desktop/productivity-app/supabase/functions/doer-api/source.ts). The generated `index.ts` is build output. We keep desktop and server rules in shared source instead of manually maintaining a second copy of the reducer inside the function bundle. A domain-rule change needs a new server build/deployment as well as the desktop build; changing shared source on your Mac does not alter already-deployed cloud code.

### What the development scripts mean

| Script | Purpose |
|---|---|
| `npm start` | Run Electron development UI/main builds |
| `npm run cloud:build` | Generate the function bundle from shared source |
| `npm run cloud:start` | Build cloud code, start local Supabase, start local PowerSync Compose services |
| `npm run cloud:serve` | Serve the function locally; usually kept open in another terminal |
| `npm run verify` | Type checking, lint and ordinary tests |
| `npm run test:cloud` | Opt into tests that require running local backend services |
| `npm run test:e2e` | Package the app and run Electron end-to-end tests |

Docker is needed for the local backend integration environment, not ordinary local-only UI use or the installed app's connection to hosted services. Stopping Docker on the Mac does not stop hosted Supabase or PowerSync Cloud.

Use a disposable `--doer-data-dir=/absolute/path` when developing/testing alongside the installed Doer app. That option changes Electron's data root, so caches and queues do not land in the installed app's real workspace.

### The current design's scope

This implementation favors explicit recoverability over sophisticated distributed merging. It reads a whole domain snapshot for commands, can include affected table baselines in mutation envelopes, and serializes server commits through an account revision gate. That makes the behavior understandable for a personal productivity dataset; it is not evidence of performance at very large dataset sizes. Requests and mutation change counts also have finite limits. Scaling would need measurement and narrower reads/baselines rather than assuming the current full-snapshot path is free.

The server currently loads account snapshots through an RPC and uses its revision to detect races. PowerSync remains the ongoing download path; the snapshot API is used for bootstrap metadata, validation/reconciliation, conflict review and restores. Having it does not mean the desktop replaces PowerSync with manual full-dataset polling.

## 22. What tests prove, and what they do not

The cleanup's latest verification passed type checking, lint, 91 ordinary tests and 3 Electron tests. Six cloud integration tests were skipped in that run because the backend environment was not started. Earlier Phase IV operations notes record successful local integration runs; those are a separate result, not six tests rerun by the cleanup.

| Test layer | What it helps establish |
|---|---|
| Pure domain command tests | Valid operations, recurrence/completion semantics, ordering, input rejection |
| Reconciliation tests | Independent-field merges, conflicts, candidate handling, restore-generation checks |
| Workspace repository tests | Durable local writes, no anonymous upload queue, mutation metadata, targeted queued changes |
| Workspace service/persistence tests | Full bootstrap, events, timer/preset coordination, preferences, reopen behavior and recovery backups |
| Legacy migration tests | Old schema versions, committed WAL contents, unchanged original, interrupted/repeatable migration |
| Renderer tests | UI behavior, event ordering, workspace isolation |
| Local cloud integration tests | Actual local Auth/Postgres/API/PowerSync behavior with isolated users and clients |
| Electron tests | UI flows, persistence, onboarding and packaged native migration/worker startup |

An in-memory merge test cannot prove a hosted stream filter was deployed correctly. A local encryption test with an injected cipher cannot prove the packaged macOS Keychain path succeeded for a real sign-in. A healthy PowerSync endpoint cannot prove an authenticated second client converged.

The operations notes therefore retain these hosted acceptance gates:

1. Verify hosted email-code delivery and the intended Auth email templates.
2. Verify authenticated packaged sign-in and macOS-backed encrypted session persistence.
3. Verify two isolated hosted clients converge, including a remote edit made while one client is closed.
4. Only then connect the existing real dataset through the backed-up first-sign-in path.

The code structure is implemented; those deployment/acceptance checks are separate evidence. This documentation task does not perform them or change the hosted services.

## 23. Put it together with three worked stories

### Story A: ordinary offline editing

```text
Alice is signed in on Mac A.
The network disappears.
Alice renames a pursuit.
```

The renderer sends a command with Alice's workspace epoch. Main validates it. The repository calculates the new domain state and commits the changed row and mutation recovery record together. React sees the updated local snapshot. PowerSync's queue retains the work.

Alice quits and reopens Doer while still offline. The app opens Alice's cached workspace and local queue. It does not require an email exchange to display saved data. When connectivity and a valid session are available, the connector uploads the same durable mutation. If the server accepts it, a receipt makes retries safe. The accepted data returns through downloads and reaches another connected client.

**Checkpoint:** the thing that survived relaunch was a database-backed queue and workspace state, not an array in React memory.

### Story B: two clients edit the same text

```text
Both clients start with pursuit name “Spanish.”
Mac A changes it to “Spanish practice.”
Mac B changes it to “Speak Spanish.”
```

A's mutation reaches Postgres first. B uploads with a baseline still containing “Spanish.” The server sees that the cloud name differs from both B's baseline and desired name. It persists B's whole candidate as a conflict, records an outcome, and lets B acknowledge the queue transaction.

Other unrelated work can upload. The conflict screen retrieves fresh cloud candidates. Alice chooses a version or enters combined text. Resolution checks that the reviewed server revision is still current and commits the decision atomically. PowerSync then distributes the resolved state.

**Checkpoint:** acknowledging a queue item did not erase B's alternative. It moved the decision into a durable recovery/resolution workflow.

### Story C: backup replacement while a client is away

```text
Mac B is offline with queued work from generation 3.
Mac A previews and confirms an account restore.
The restore establishes generation 4.
Mac B later reconnects.
```

The restored account contains exactly the imported synchronized dataset, with imported IDs and Alice's ownership. B's queued mutation still says generation 3. The server refuses automatic replay and records recoverable work. B can review/recover it explicitly rather than accidentally undoing the restore.

A normal downloaded generation can be adopted when the client has no pending work. Existing pending mutations retain their original generation. This distinction is why simply reconnecting does not rewrite old intent to look newly created.

**Checkpoint:** an account generation is a boundary around an intentional replacement, not another name for a timestamp.

## 24. A map of the changed code, now that you know its jobs

These links are an index, not reading assignments. The relevant behavior and examples are already explained above.

| Area | Current source |
|---|---|
| Electron composition, native dialogs and bridge handlers | [main.ts](/Users/kiarash/Desktop/productivity-app/src/main/main.ts) |
| Application lifecycle and sync connector | [workspace-service.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-service.ts) |
| Async repository and client schema | [workspace-database.ts](/Users/kiarash/Desktop/productivity-app/src/main/workspace-database.ts) |
| Auth, session persistence and HTTP transport | [cloud-client.ts](/Users/kiarash/Desktop/productivity-app/src/main/cloud-client.ts) |
| One-time upgrade adapter | [legacy-migration.ts](/Users/kiarash/Desktop/productivity-app/src/main/legacy-migration.ts) |
| Shared domain transitions | [commands.ts](/Users/kiarash/Desktop/productivity-app/src/domain/commands.ts) |
| Merge, conflict and restore validation | [sync-merge.ts](/Users/kiarash/Desktop/productivity-app/src/domain/sync-merge.ts) |
| Mutation/account/sync data contracts | [sync.ts](/Users/kiarash/Desktop/productivity-app/src/shared/sync.ts) |
| Renderer command/event contract | [api.ts](/Users/kiarash/Desktop/productivity-app/src/shared/api.ts) |
| Renderer snapshot cache and event isolation | [app-store.ts](/Users/kiarash/Desktop/productivity-app/src/renderer/app-store.ts) |
| Signup, sync state, timezone and conflict UI | [AccountControls.tsx](/Users/kiarash/Desktop/productivity-app/src/renderer/components/AccountControls.tsx) |
| Server HTTP implementation | [source.ts](/Users/kiarash/Desktop/productivity-app/supabase/functions/doer-api/source.ts) |
| Cloud schema, permissions and SQL transactions | [initial migration](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121214332_accounts_and_sync.sql), [write restriction migration](/Users/kiarash/Desktop/productivity-app/supabase/migrations/20261121223739_restrict_mutation_api.sql) |
| Authorized download queries | [sync-config.yaml](/Users/kiarash/Desktop/productivity-app/infra/powersync/sync-config.yaml) |
| Native dependency packaging | [forge.config.ts](/Users/kiarash/Desktop/productivity-app/forge.config.ts) |

The application bridge remains the familiar one from before this phase. What changed most is behind it: one workspace at a time, asynchronous persistence, a durable description of each account edit, and a trusted server decision before that edit becomes shared state.

## 25. Vocabulary and syntax you can refer back to

| Term | Meaning in this implementation |
|---|---|
| Workspace | A separately stored anonymous or account dataset with its own local runtime/pending work |
| Repository | The application-facing boundary for local database operations |
| Replica | A local copy of account data, temporarily including optimistic edits |
| Mutation | Intent plus before/after changes, retry identity and generation metadata |
| Baseline | The state the editing client used before making its change |
| Receipt | Durable server outcome for a specific mutation ID |
| Reconciliation | Comparing local intent with current cloud state to apply, conflict or reject |
| Tombstone | A retained row marked deleted so deletion can synchronize and conflict safely |
| Epoch | Local workspace activation identity used to reject late work |
| Generation | Account-wide restore era used to quarantine old offline intent |
| RPC | An HTTP-callable database function; here used for snapshots, commits, restores and timezone changes |
| RLS | Database policies that restrict rows visible to a caller |
| JWT | Signed session claims used to authenticate requests |
| IPC | Messages between Electron renderer and main processes |
| Eventual convergence | Clients reach the same accepted state after reconnection, successful delivery and any required conflict decisions |
| `Promise<T>` / `await` | A result available asynchronously; wait before using it |
| `T` or `C extends ...` | TypeScript generic parameters that preserve relationships between inputs and outputs |
| `??` | Use a fallback only for `null` or `undefined` |
| `?.` | Read/call only if the value exists |
| `!` after a value | A TypeScript non-null assertion; it is not runtime validation |
| `!!value` | Convert a value to a boolean |
| `{ ...value }` | Copy an object's fields into another object |
| Callback | A function supplied for another component to call later, such as PowerSync's upload handler |
| Transaction | A group of database changes that commits together or rolls back together |

## 26. Questions you should now be able to answer

**Does renaming a pursuit require the network?** No. The local command and SQLite commit happen first. Account sync waits until the upload path can authenticate and reach the server.

**If PowerSync is doing sync, why do we have an HTTP API?** The SDK delivers queued work to our upload callback. The API verifies identity and applies Doer's domain/conflict rules before committing shared state. PowerSync delivers accepted source-database changes back to clients.

**Why validate in three places?** Main validates user commands for immediate correctness; the server independently validates untrusted requests and reconciles them; Postgres enforces durable ownership, reference, uniqueness and transaction constraints. They protect different boundaries.

**Can two accounts import the same backup?** Their cloud identity is scoped by account and UUID, and imported ownership is assigned to the destination account. Sharing an entity UUID does not share ownership.

**Does signing out lose unsynced edits?** It disconnects and returns to the anonymous workspace. Account edits remain in their separate account database and pending queue.

**Does a sync conflict mean the upload is lost?** No. The candidate is durably preserved before queue acknowledgement. A visible decision or recovery may still be necessary.

**Why keep a migration file after removing legacy code?** Existing installations still have the old on-disk format. A one-time reader preserves upgrade compatibility without keeping a second application service stack.

**Is the MCP already implemented?** No. This phase creates authenticated account storage and shared command validation. A later MCP adapter still needs its own tool interface and authorization flow, then can route operations through this cloud command boundary.
