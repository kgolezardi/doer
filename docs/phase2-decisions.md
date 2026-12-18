# Doer — Phase 2 Decisions

Status: historical Phase II record; the service implementation and persistence verification below were superseded by [Phase IV](./phase4-decisions.md). See the [current architecture](./architecture-cheatsheet.md) for the code in use today.

Companion to: [specs.md](./specs.md) and [phase1-decisions.md](./phase1-decisions.md)

## Local source of truth

- SQLite in Electron's main process is authoritative. The main process does not keep a mutable domain-data model; `SqliteDomainService.getData()` queries SQLite and the sandboxed renderer keeps only a revision-aware `AppStore` cache.
- Domain commands use targeted transactional SQL: creates insert one row, edits and soft deletion update one row, statuses update or insert the active row, and reordering batch-updates only affected rows. Full-table replacement is reserved for backup import.
- `AppService` is the single main-process application boundary. It owns domain, preference, timer, and backup orchestration, while the focused SQLite, timer, and backup implementations remain internal collaborators.
- The shared `AppCommandMap` extends `DomainCommandMap`, defining every renderer command's input and result once. `AppService` validates and dispatches untrusted IPC input and coordinates coupled behavior such as updating or deleting an active timer preset.
- Every successful domain transaction increments `app_metadata.data_revision`. Renderer caches ignore older broadcasts, and failed transactions neither increment the revision nor publish a change.
- There is no in-memory repository or renderer fallback. One preload API exposes bootstrap, dispatch, events, and backup dialogs; renderer tests install an explicit typed API mock while domain-service tests use isolated SQLite databases.
- A new installation starts empty. `seed.example.json` is an optional import containing the prototype pursuits, plays, and timer presets; synthetic history lives only in the test fixture.
- Domain rows preserve UUID identity, `userId`, timestamps, soft deletion, archive state, recurrence, and explicit ordering.

## Persistence verification

- Domain-command behavior tests run against a fresh SQLite `:memory:` database for each test, exercising the actual migrations, strict tables, foreign keys, checks, transactions, targeted writes, and serialization path.
- File-backed SQLite tests separately cover closing and reopening the database, import replacement and rollback, preferences, timer persistence, and backups.
- Component tests mock the typed renderer application API rather than substituting another persistence implementation. Electron E2E uses isolated file-backed `userData` directories.

## Portable backups

- Import and export use the strict, versioned `doer.backup` JSON format rather than copying a SQLite database file. Its shared type is `DoerBackupV1`.
- Backups include all domain rows, preferences (including onboarding completion), and the current day's timer state. Import replaces local state atomically after validation and creates a recovery backup first.
- A running exported timer is materialized at export time and restored paused. Timer data from a different local day is discarded on import.

## State vocabulary

- `AppState` is the renderer bootstrap snapshot containing `DomainState`, `AppPreferences`, and `TimerState` slices.
- `DomainState` is the revisioned domain read model queried from SQLite.
- `TimerState` is the current mutable, day-scoped timer state.
- `DoerBackupV1` is the portable JSON import/export envelope.
- “Database” refers only to the SQLite connection, schema, migrations, and transactions.

## Dates and timers

- Track uses real local dates and supports unrestricted backfill to any past day. Future editing remains unavailable.
- Only the current day's timer totals are retained. A running timer survives relaunch from its stored start timestamp.
- `TimerController` exclusively removes deleted presets from current-day timer state; deleting either an active or inactive preset clears its accumulated total before the state is persisted.
- At midnight, prior totals are discarded. A running preset continues from midnight; a paused preset remains selected and paused with zero elapsed time.
- Accumulated time is editable in whole hours and minutes. Previous-day continuation remains deferred.

## Preferences and controls

- Appearance and palette are persisted and applied before the window is shown.
- Onboarding completion is persisted with preferences. New installations and databases upgraded from an earlier schema start incomplete and show onboarding on launch. Reaching the final “Start with Plan” action records completion immediately; closing early dismisses it for the current session, so it appears again on the next launch. The help control can replay onboarding without resetting that preference.
- The example seed and synthetic full fixture mark onboarding complete, so importing either does not reopen the walkthrough.
- The renderer initializes one `AppStore` before React renders. Domain, preference, and timer hooks are stable selectors over that store and share one IPC event subscription.
- Import and Export are available from both the native File menu and the account popover.
