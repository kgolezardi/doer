# Doer

A quiet record of thought and movement: **Plan** what could happen, **Track** what happened, and **Review** patterns over time.

Doer is a personal app for making the gap between intention and action visible. Organize pursuits and plays, record daily moves and status, use optional timers, and review patterns over weeks and months.

The implementation is a macOS app with a React interface, offline SQLite persistence, portable backups, and optional account sync through Supabase and PowerSync. Local use does not require an account. This branch restores and refines the account/sync work; MCP and OAuth remain outside its scope. The Claude artifact migration can use the same interface and domain behavior as a reference.

Start with [CLAUDE.md](./CLAUDE.md) for development guidance, [the product specification](./docs/specs.md) for context, and the [accepted UI decisions](./docs/phase1-decisions.md) and [persistence decisions](./docs/phase2-decisions.md) for precise behavior. For sync, read the [write protocol](./docs/sync-protocol-v2.md) and [operations guide](./docs/phase4-decisions.md).

## Run the reference app

The desktop reference uses macOS, Node 22 or later, and Xcode Command Line Tools for Electron packaging. Install dependencies and run:

```sh
npm ci
npm start -- -- --doer-data-dir="$HOME/Library/Application Support/Doer Development"
```

The separate directory lets the installed `/Applications/Doer.app` stay open with its own data. Docker is optional for local UI work. Use the operations guide for the isolated backend and cloud integration tests; keep the real dataset disconnected until hosted acceptance passes.

```sh
npm run verify    # TypeScript, lint, unit/component tests
npm run test:e2e  # Package and test Electron in disposable data directories
npm run package  # Build out/Doer-darwin-arm64/Doer.app
```

## Interface

These screenshots were captured from the reference app using synthetic demo data.

![Doer Track](docs/screenshots/track.png)

[Plan](docs/screenshots/plan.png) · [Review](docs/screenshots/review-daily-matrix.png) · [What’s now](docs/screenshots/whats-now.png) · [Timer](docs/screenshots/track-timer.png) · [Light appearance](docs/screenshots/light-mode.png) · [Onboarding](docs/screenshots/onboarding.png)

## Source map

| Area | Files |
|---|---|
| App shell, navigation, appearance | `src/renderer/App.tsx`, `src/renderer/styles.css` |
| Screens | `src/renderer/components/{Plan,Track,Review,WhatsNow}.tsx` |
| Inline editing, completion, timer display | `src/renderer/components/{ui,PlayCheck,TimerClock}.tsx` |
| Ordering, recurrence, review, selectors | `src/domain/` |
| Domain model, commands, dates, portable backups | `src/shared/` |
| Desktop command handling and persistence | `src/main/{workspace-service,workspace-database,legacy-migration,sync-upload}.ts` |
| Authoritative clock transitions | `src/main/timer-controller.ts` |
| UI cache and Electron transport | `src/renderer/{api,app-store,hooks}.ts`, `src/preload/preload.ts` |
| Behavioral examples and regression checks | `tests/` |

The [architecture cheatsheet](./docs/architecture-cheatsheet.md) traces the reference app’s command/event flow. An artifact port will need its own implementation behind that boundary.

## Example data and portability

`seed.example.json` is a sample version-1 backup. `tests/fixtures/demo.backup.json` adds synthetic history for regression tests. Neither file is a copy of the installed app’s current database. Real data can be exported through Doer’s File menu; preserve the backup schema and date semantics when implementing artifact import/export.

## Account sync work

This branch includes the restored Phase IV source and protocol v2 refactor. The original local stashes remain available for recovery on the original Mac. Generated Edge bundles and local CLI caches are ignored; `npm run cloud:build` rebuilds the deployable function from source. See the operations guide for deployment order, recovery and the remaining hosted acceptance gates.
