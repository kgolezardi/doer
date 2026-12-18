# Phase IV — Accounts, offline sync, and operations

## Accepted architecture

Doer supports public self-service accounts and optional email-code sign-in. Each account has a private dataset. Local-only use continues. MCP and ChatGPT OAuth remain in Phases V and VI.

Electron main owns `WorkspaceService`, the asynchronous `WorkspaceDatabase` repository, Supabase authentication, and PowerSync. React reads cached state over the existing preload bridge; no tokens or database credentials cross that bridge. `src/domain/commands.ts` contains the shared command reducer. The Edge API uses the same reducer and `sync-merge.ts` reconciliation logic.

| Data | Persistence and replication |
|---|---|
| Pursuits, plays, moves, daily statuses, timer presets | Per-workspace PowerSync SQLite; signed-in workspaces replicate through Supabase |
| Running timer, elapsed totals, timer display mode | Local settings within the active workspace |
| Appearance, palette, onboarding | Device settings in the local workspace |
| Auth session | `session.encrypted`, encrypted by Electron `safeStorage` on macOS, mode 0600 |
| Offline mutation candidates and recovery receipts | Account-local settings, separate from portable backups |

`@powersync/node` uses its `better-sqlite3` driver and worker threads. The obsolete synchronous service stack has been removed. A small read-only adapter in `src/main/legacy-migration.ts` handles upgrades; normal operations and regression tests use the current workspace implementation. Each workspace uses a separate file, and the SDK receives an absolute filename so distinct roots have distinct process-wide sync locks. Domain tables in the local-only database are explicitly local-only and produce no upload queue.

## Workspace lifecycle

The files under Electron's user-data directory are:

- `doer.sqlite3`: retained original legacy database.
- `doer.sqlite3.phase4-backup`: legacy recovery copy made before migration.
- `workspaces/local.sqlite3`: anonymous workspace and device preferences.
- `workspaces/<account UUID>.sqlite3`: account-specific data, pending uploads and local timer state.
- `session.encrypted`: encrypted session; never include it in a support attachment.
- `backups/`: portable snapshots and mutation/conflict recovery files.

SQLite WAL and SHM sidecars can accompany each active database. Stop Doer before making filesystem recovery copies.

Migration checks a durable completion marker and creates a recovery snapshot through the SQLite backup API, including committed WAL contents without checkpointing or writing the original. A narrow reader supports the historical schema versions without running their old migrations. Repeating an interrupted import replaces the target from the retained snapshot, preserving UUIDs and history even if the original file is unavailable. Preferences and timer state are copied before the completion marker is saved. The original file is never opened as a PowerSync database. Historical schema fixtures live only in tests.

First sign-in backs up the unclaimed local dataset and durably queues an account-bound merge. Different UUIDs remain separate. Identical matching records deduplicate; differing values without a common baseline become conflicts. Statuses match by pursuit/day. Initial transfer queues independent rows separately, with parents first, so choosing the cloud version for a conflicting UUID does not discard unrelated imported records. After durable transfer, the anonymous source is archived so sign-out cannot reveal transferred account data or transfer it into another account. New anonymous work starts a new transfer identity.

Sign-out pauses the account timer, disconnects replication, removes the session, and opens the anonymous workspace. Pending account work remains in its own file. Cached signed-in data opens without waiting for online authentication; failed refresh does not remove offline editing. Reauthentication is required before network sync resumes. Account changes publish a new workspace epoch, reset renderer revisions and unmount workspace editing UI; commands and events carrying an old epoch are discarded.

## Mutation and conflict contract

Each local domain transaction records one complete mutation plus a small reference on each PowerSync queue row. It contains a stable UUID, device identity, account generation, command intent, changed rows, previous values, and a bounded record/list baseline defined in [write protocol v2](sync-protocol-v2.md). New writes never include unrelated history; unversioned v1 queue entries retain their original representation. Transactions including reorders upload atomically.

The Edge Function verifies the bearer token through Supabase Auth. Snapshots use the caller's JWT and RLS. Version-2 command reads use a server-role-only scoped RPC with an explicit verified-account predicate. Receipt, scoped-read, commit and restore RPCs are callable only by the server role; the Edge Function supplies the verified user ID and the database enforces ownership and same-account references. The server credential remains in Supabase's function environment and never ships in Electron. Direct client table writes and commit/restore RPC calls are denied.

Supabase stores immutable mutation receipts containing a server-computed canonical SHA-256 request hash and the outcome, without a second copy of successful record text. Existing v1 receipt requests are hashed before their redundant payloads are cleared. No receipt TTL is applied. Repeating a mutation ID returns its original outcome; reusing an ID for different input fails. Conflict or rejected outcomes retain the complete transaction before its PowerSync queue entry is acknowledged. Unrelated work can continue. Recovery candidates for dependent edits remain available for resolution.

Independent fields merge automatically and equal values are accepted. Same-field differences, deletion versus editing, daily-status collisions, incompatible completion/recurrence/bucket/order changes and concurrent reorder baselines require resolution. The conflict screen shows local and current cloud values, supports keeping either version, combining single-record text, and saving a recovery copy. Resolution checks the current account revision again.

Downloaded account timezone changes update the active account immediately; cached settings remain available offline. An idle client adopts a downloaded restore generation before creating new work. Existing submitted mutations retain their original generation. A new v2 edit created before the first account metadata response uses generation 0 locally, binds once before its first request, and persists an exact wire copy before network I/O; retries always use that copy. Legacy entries are never rebound.

PowerSync owns reconnection and durable queue retry; failed uploads additionally back off exponentially up to 30 seconds and cancellation interrupts the wait on workspace changes or quit. Network waits run outside the lifecycle queue. Short local edits, receipt application and workspace transitions are guarded by account/epoch and a network generation. SDK disconnects drain outside that queue to avoid waiting for an upload that itself needs the queue. Typed HTTP/database failures distinguish auth, revision races, transient errors and permanent rejection. Permanent work is saved in account-local recovery before acknowledgement; dependent work is retained and unrelated uploads continue. The account menu can export recovery records and never reports up to date while local recovery needs attention. The app exposes pending counts, last sync time, offline state, reauthentication, conflicts, errors and manual retry. Accepted downloads refresh the renderer and reconcile changes/deletion of a preset with the local timer controller. Timers and elapsed totals are never uploaded.

## Backup restore

The portable format remains `doer.backup` version 1 and excludes replication metadata. Local import replaces only local data.

Signed-in import requires an online preview showing counts and destination account, followed by explicit confirmation that all connected clients are affected. Preview saves both local and cloud snapshots in `backups/`. Commit compares the preview revision/generation, atomically replaces the five entity tables, reassigns ownership to the authenticated account, preserves imported UUIDs, and increments the account generation. A changed revision requires a new preview and confirmation.

Before clearing optimistic cache state, the importing client saves its pending queue and current snapshot. Other clients' older queued mutations become recoverable conflicts rather than automatically replaying over the restore. Portable preferences and timer state apply only on the importing Mac; timers restore paused with the existing day rules.

## Development

Prerequisites: Node/npm, Docker Desktop, and the dependencies from `npm ci`. Local integration tests refuse non-loopback Supabase URLs. Test users and data are disposable and cleaned up.

```sh
npm ci
npm run cloud:start
npx supabase migration up
npm run cloud:serve
```

Keep `cloud:serve` running in a separate terminal. The local services are Supabase API `127.0.0.1:54321`, Postgres `54322`, Mailpit `54324`, and PowerSync `8080`. Local email codes appear in Mailpit; nothing is sent to real recipients. `supabase/config.toml` includes both confirmation and magic-link code templates. PowerSync's tested service image is pinned by digest in `infra/powersync/compose.yaml`.

```sh
npm run verify
npm run test:cloud
npm run test:e2e
```

The integration suite exercises two users, direct-write denial, duplicate delivery, conflicts/resolution, restore generations, actual PowerSync download isolation and offline relaunch, email-code signup, encrypted session persistence, account switching, stale commands, restore preview races two-client restore propagation, remote preset changes/deletion with an active local timer, and completely unavailable network requests across offline relaunch. Unit tests cover migration/recovery, pure conflict behavior, local-only queue exclusion and renderer event isolation. Electron tests exercise the three modes, timer/palette persistence, onboarding, and native packaged migration/worker startup.

To stop local services without deleting their data:

```sh
docker compose -f infra/powersync/compose.yaml stop
npx supabase stop
```

## Restarting development after shutdown

The installed `/Applications/Doer.app` runs independently of these development services. Use a separate development data directory so the installed app can stay open.

For desktop/UI work, Docker is optional:

```sh
cd /Users/kiarash/Desktop/productivity-app
npm start -- -- --doer-data-dir="$HOME/Library/Application Support/Doer Development"
```

For local database, authentication and sync work, start the backend in one terminal:

```sh
cd /Users/kiarash/Desktop/productivity-app
docker desktop start
npm run cloud:start
npx supabase migration up
npm run cloud:serve
```

Leave `cloud:serve` running. In another terminal, run `npm run test:cloud` from the project directory for the automated local integration suite. `npm run verify` does not require Docker.

To connect the development desktop to this local backend, obtain the **publishable key** from `npx supabase status`, then run the following in another terminal. Replace `LOCAL_PUBLISHABLE_KEY` with that public key; never use the service-role/secret key.

```sh
cd /Users/kiarash/Desktop/productivity-app
DOER_SUPABASE_URL=http://127.0.0.1:54321 \
DOER_SUPABASE_KEY=LOCAL_PUBLISHABLE_KEY \
DOER_POWERSYNC_URL=http://127.0.0.1:8080 \
npm start -- -- --doer-data-dir="$HOME/Library/Application Support/Doer Local Backend"
```

The separate `Doer Local Backend` directory keeps local test accounts apart from workspaces using the hosted backend. Without these environment overrides, the development app uses the checked-in hosted configuration. Local email codes are available at `http://127.0.0.1:54324`.

To stop again, exit foreground development commands with Ctrl+C, then run:

```sh
docker compose -f infra/powersync/compose.yaml stop
npx supabase stop --project-id productivity-app
docker desktop stop
```

These commands retain development database data and Docker volumes. The hosted Supabase and PowerSync services remain online independently of Docker on this Mac.

## Hosted infrastructure and deployment

Dedicated Supabase project: **Doer**, project ref `dvnhsyvxyuybezztdpes`, organization **Me, Myself, and I**, Canada Central. API: `https://dvnhsyvxyuybezztdpes.supabase.co`. The public URL/key are in `src/main/cloud.public.json`; optional public overrides are documented in `.env.example`. Only public configuration ships in the app. Do not place service-role, SMTP or replication credentials in either file.

PowerSync Cloud: organization `kgolezardi`, project **Doer**, production instance `6b020ee0cccfdb199949a655` on the Free plan. The guided Supabase connection uses a dedicated replication role with SELECT access only to the seven public sync tables. Never replicate `doer_private.mutation_receipts`, auth tables or migration tables. The hosted stream must exactly match `infra/powersync/sync-config.yaml`: every query filters `user_id = auth.user_id()`. PowerSync does not inherit Postgres RLS. Client auth uses the Supabase JWKS endpoint and the authenticated audience. Earlier rollout checks found the production liveness endpoint returning 200 and an active replication slot; they are historical checks, not a new hosted acceptance result. The seven filtered streams are unchanged by protocol v2.

Migrations are versioned under `supabase/migrations/`. The hosted v1 deployment used `20261121214332` and `20261121223739`; the refactor adds `20261218211255_scoped_protocol_v2.sql`. Deploy that additive migration first, then the rebuilt Edge API, and finally the desktop. The server retains the v1 reconciliation path, and receipt lookup precedes reconciliation, so an old possibly-accepted request remains safe to retry. Do not ship a v2 desktop against the old API. Back up before deployment: receipt compaction is intentionally irreversible, but its hashes preserve duplicate detection. Deploy from an authenticated Supabase CLI session:

```sh
npx supabase link --project-ref dvnhsyvxyuybezztdpes
npx supabase db push --remote=dvnhsyvxyuybezztdpes
npm run cloud:build
npx supabase functions deploy doer-api --remote=dvnhsyvxyuybezztdpes --no-verify-jwt
```

The function performs authentication itself on every request. Gateway JWT verification is disabled to support Supabase's asymmetric signing keys; an unauthenticated request must still return 401. Supabase supplies the function's server-side URL, anon key and service-role key. Keep secrets out of build artifacts and logs.

Copy the PowerSync production endpoint from its Connect panel into `src/main/cloud.public.json`, deploy the checked-in filtered streams, verify the connection/auth settings, then rebuild with `npm run package`. Production native modules and workers are unpacked next to `app.asar`. The production inspector fuse remains disabled. Use `--doer-data-dir=/absolute/disposable/path` for isolated packaged verification.

The owner requested Supabase's built-in email sender, so no external provider or domain has been configured. Keep that selection for staging. The owner reports the code templates are already configured; this refactor does not request or repeat dashboard edits. Current [Supabase SMTP documentation](https://supabase.com/docs/guides/auth/auth-smtp) still limits its built-in sender to project-team addresses. Hosted delivery and public signup therefore remain acceptance checks. Do not disable verification to work around delivery, and do not connect real data until those checks pass.

## Recovery and rollout

Do not connect the existing real dataset until isolated hosted accounts converge. Keep an exported version-1 backup before first sign-in and preserve the legacy file, migration backup and account files.

For migration rollback, quit Doer, copy the entire user-data directory to a recovery location, and use the retained legacy file with the previous app version. Preserve the new workspace and its queue for later recovery; never overwrite the only copy. To retry migration into a fresh workspace, move the existing `workspaces` directory aside while Doer is stopped. Device preferences and account pending work live there too, so retain it intact.

For a failed upload, inspect account state and retry. Reauthenticate when requested. Do not delete an account database, queue, receipt or session to “fix” a conflict. Use the conflict screen to save candidates and resolve against current cloud data. For restore rollback, import a saved portable recovery snapshot through the same preview/confirmation flow; this is another account-wide restore and creates another generation.

Monitor failed operations and unresolved conflicts using mutation/operation UUIDs, and replication lag through PowerSync metrics. Do not log pursuit/play/move text, email codes, tokens or backup contents. Supabase's security advisor reports the intentionally authenticated `SECURITY DEFINER` snapshot/timezone functions: both derive identity from `auth.uid()`, pin `search_path`, and operate only on that account. Commit/restore are server-role-only. Review new advisories after deployment: [Supabase function advisor](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable).

## Refactor verification and measurements

Protocol v2 has been tested locally, not deployed to the hosted project. The existing hosted API remains v1. The original source/cache stashes remain preserved. The installed app and real dataset were not opened or modified by the refactor.

| Check | Measured result on this Mac with synthetic data |
|---|---|
| Pure planner: edit with 2,000 long Unicode moves | 18,426-byte envelope, 2 baseline records; identical size with the other 1,999 moves removed. Full move JSON was 8,577,781 bytes. |
| Actual local cloud: edit with 2,000 mixed-length Unicode moves | Maximum 9,692-byte request across 8 ordinary edits; duplicate delivery returned identical outcomes and ID reuse with altered payloads was rejected. |
| Compact receipts for that fixture | 9 receipts including restore, no retained request payloads, 32-byte hashes, maximum 109-byte JSONB outcome, 1,237 bytes of hash/outcome values in total. This excludes table/index/page/WAL overhead. |
| Interrupted guest transfer: 1 pursuit and 2,000 moves | Interrupted after 500 committed queue entries; resumed without replacing their IDs. 64 desktop upload requests, maximum 43,014 bytes, 2,588,867 total request bytes; no successful mutation/wire/receipt payload records left locally. |
| Network held indefinitely during timezone, conflicts, restore preview and retry | Timer pause plus a local edit completed in 2–9 ms in the focused run, before any network response. Late responses after sign-out did not change the new workspace. A 1-second test bound allows CI variation. |

Each ordinary v2 upload uses Auth verification and three internal PostgREST RPCs: receipt lookup, scoped read and commit. A duplicate uses Auth plus receipt lookup only. Bootstrap batches amortize desktop HTTP/Auth overhead, while each domain transaction retains its own atomic commit and receipt. This implementation does not combine the internal commits into one bulk Postgres command. V1 pending work intentionally retains its older full-snapshot reconciliation cost until drained.

Bounds and failure behavior are specified in `sync-protocol-v2.md`: 1 MiB per v2 mutation, 512 changed rows, 2,048 baseline/current-scope rows, 32 independent transactions/1 MiB per bootstrap batch, and 8,000,000 bytes per restore request. A large same-list reorder is atomic and may reach these limits; it becomes recoverable work rather than being silently split. A gateway batch rejection falls back to individual requests so a permanently invalid item can be retained without blocking unrelated work. Conflicts retain full candidates until resolved; permanent/dependent local recovery remains until explicitly recovered/exported. No weekly storage estimate is asserted from these fixtures.

## Remaining rollout steps

1. Review and deploy the protocol migration, then the rebuilt API, then the desktop. Keep the current account-filtered PowerSync streams. Use isolated accounts only.
2. Verify hosted email-code delivery using the existing settings, including whether signup works for the intended public audience. No additional sender/domain configuration was made in this refactor.
3. Verify email-code sign-in in the packaged app using disposable data, macOS Keychain-backed session persistence, and two hosted clients. Confirm a remote edit made while Doer is closed appears on reopening.
4. Only after hosted acceptance, export the real dataset and retain the original/migration copies before first account transfer. The real dataset remains untouched.

## Acceptance status

The refactor passes 127 unit/component/repository tests, 8 local cloud integration tests, and 3 packaged Electron end-to-end tests with disposable data. Unit/repository coverage includes delayed-network responsiveness, typed non-JSON failures, durable rejection and dependent recovery, v1 pending compatibility, generation binding, field/list conflicts and account event isolation. Integration coverage includes actual OTP signup, two users, RLS/direct-RPC denial, real PowerSync replication/offline relaunch, restore races, remote preset reconciliation, receipt sizing and interrupted bounded bootstrap.

Authenticated packaged Keychain storage, hosted email/public signup and two-client hosted acceptance remain unverified gates. Protocol v2 has not been deployed. Phase IV is not production-complete until those gates pass; this PR provides the implementation and reproducible local verification.
