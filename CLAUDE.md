# Developing Doer

## Objective and scope

Preserve Doer’s Plan, Track, Review, What’s now, timers and visual detail. The current branch implements optional public accounts and offline sync through Supabase and PowerSync, using the restored Phase IV source and the handoff refactor. MCP and ChatGPT OAuth remain later work.

Electron main owns authentication, encrypted sessions, the async repository and sync. Keep the renderer behind its typed bridge. Read `docs/sync-protocol-v2.md` before changing mutation handling and `docs/phase4-decisions.md` before deploying. Local-only use, pending account isolation, portable backups and real-data recovery must remain supported. Do not migrate the installed app’s real data during development.

The repository also serves as a reference for a future Claude artifact port. The artifact guidance below applies when that port is explicitly requested; it does not prohibit the account/sync implementation on this branch.

## Reading order and authority

1. `docs/screenshots/` for the actual app’s Plan, Track, Review, What’s now, timer, onboarding, and light appearance. These use synthetic demo data.
2. `src/renderer/App.tsx`, `src/renderer/styles.css`, and the four screen components for the actual interface.
3. `docs/phase1-decisions.md` for accepted UI behavior, terminology, recurrence, and ordering.
4. `docs/phase2-decisions.md` for the later persistence, date, onboarding, and timer behavior that supersedes Phase I’s prototype limits.
5. `src/domain/`, `src/main/workspace-service.ts`, and the tests for exact transitions and edge cases.
6. `docs/specs.md` for product intent and the current roadmap.

Do not reproduce obsolete concepts listed as superseded in the Phase I document: Define, a Blocks screen, a timer popover, a permanent left sidebar, or automatically coupled statuses/moves/plays.

## Preserve the product

- **Plan:** resizable pursuit master/detail layout; active/archived pursuits; inline editing; ordered Now/Later/Played sections; recurrence; completion and drag movement with visible previews/insertion feedback.
- **Track:** a day selector and pursuit table beside a narrower timer column; independent Nothing/Thought/Moved statuses and dated moves; inline effective Now plays; timer preset editing, exclusive clock controls, elapsed/remaining views, editable totals and negative overtime.
- **Review:** weekly/monthly periods and daily matrix/aggregated views; status precedence Moved > Thought > Nothing; move deduplication with counts; archived pursuits included only when they have relevant content.
- **What’s now:** a cross-pursuit Now overlay with saved global order, completion, pursuit navigation back to Plan, and a collapsed completed-today section.
- Light/dark appearance, Ember/Saffron/Moss/Cornflower palettes, compact typography, restrained motion, accessible labels/focus behavior, reduced motion, and the existing onboarding flow.
- Long play text wraps naturally across multiple lines in every surface. Completion measures the actual row height before animating removal.

Use the renderer source for spacing, colors, transitions, keyboard behavior, and empty states. Use the decision documents to understand why the controls behave as they do.

## Keep the concepts independent

A pursuit is an ongoing area of effort. A play is a prospective action or outcome. A move is a dated record of something done. Status is an independently selected observation. Timer presets are unrelated to pursuits.

Completing a play must not create a move or change status. Recording a move must not set Moved. Timer actions must not mutate pursuits, plays, statuses, or moves.

## Domain and time rules

- Preserve stable UUIDs, soft deletion, archive state, ordering and local `YYYY-MM-DD` date keys.
- Pursuit `sortOrder`, play bucket-local `sortOrder`, and cross-pursuit `nowSortOrder` are distinct persisted orders.
- Non-recurring completion moves a play permanently to Played and sets `completedOn`.
- Daily recurring completion keeps the underlying Now/Later bucket; it is effectively Played only on `completedOn`. On another day it appears in its underlying bucket again. Derive this at read time.
- Reopening/moving a completed play to Now or Later clears completion. `completedOn` is a current marker, not a historical completion ledger.
- Backfill supports past local days. Future editing and continuing the previous day past midnight are not implemented reference features.
- Timers use accumulated milliseconds plus a running start timestamp, not tick counts. Suspension must not lose elapsed time. Only one preset runs at once; switching first commits the previous timer’s elapsed time.
- Timer totals are current-day only. At midnight totals reset; a running timer continues from midnight, and a paused preset remains selected with zero elapsed time. Deleted presets lose their active/totals state.
- `src/main/timer-controller.ts`, `src/shared/date.ts`, and their tests define these transitions.

## Port the implementation boundary

The current React UI reads a cached `AppState` and sends typed commands through `window.doer`. Electron main validates commands, changes local SQLite, and publishes state slices. This bridge will not exist inside the artifact.

Implement an artifact-compatible state/storage adapter and command boundary. Reuse pure domain functions and shared types where possible; translate the desktop command handlers into equivalent artifact behavior. React components can then keep the same concepts and interaction patterns without importing Electron or SQLite.

Use storage actually supported by the target artifact environment, and keep explicit portable export/import. Do not assume cross-device persistence or hidden server capabilities. Validate imports before replacing state. Preserve `doer.backup` version 1, including preferences and portable timer fields; imported timers restore paused and obey the existing date rules. Keep recovery/export access visible.

Native window controls, menu-bar items, Dock behavior, native file dialogs, and background application lifecycle need artifact-appropriate equivalents. Keep all timer controls accessible within the artifact. Do not claim a timer continues executing while its environment is closed; derive elapsed time from saved timestamps when the environment resumes.

## Validation examples

Use the existing tests as a behavior specification. At minimum, exercise:

- Pursuit creation, rename, archive/restore, deletion and ordering.
- Moving/reordering plays within and between buckets, recurring completion across two dates, reopening, and global Now order.
- Independent status/move/play changes and historical backfill.
- Daily/aggregated Review, whitespace/case-normalized duplicate moves, and archived pursuit visibility.
- Starting, pausing, resuming, switching, editing and deleting timer presets; suspension, overtime and midnight rollover.
- Appearance/onboarding persistence and validated version-1 backup round trips.
- Wrapped text in Plan, Track, What’s now and completed rows, including completion animation.

For the current reference app, run `npm run verify` and `npm run test:e2e` on macOS. The latter uses disposable app data. An artifact port needs equivalent checks appropriate to its environment; Electron-specific test machinery is reference tooling, not a required runtime dependency.
