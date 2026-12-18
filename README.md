# Doer

A quiet record of thought and movement: **Plan** what could happen, **Track** what happened, and **Review** patterns over time.

Doer is a personal app for making the gap between intention and action visible. Organize pursuits and plays, record daily moves and status, use optional timers, and review patterns over weeks and months.

The current implementation is a local macOS app with persistent data, portable backups, and a React interface. The next direction is to recreate that experience as a Claude artifact. [CLAUDE.md](./CLAUDE.md) describes the migration; the product itself does not require shared databases, account signup, or MCP.

Start with [CLAUDE.md](./CLAUDE.md) for the migration brief, [the product specification](./docs/specs.md) for context, and the [accepted UI decisions](./docs/phase1-decisions.md) and [persistence decisions](./docs/phase2-decisions.md) for precise behavior. Phase II supersedes the in-memory and date-limit assumptions in the Phase I document.

## Run the reference app

The desktop reference uses macOS, Node with `node:sqlite` support, and Xcode Command Line Tools for Electron packaging. Install dependencies and run:

```sh
npm ci
npm start -- -- --doer-data-dir="$HOME/Library/Application Support/Doer Development"
```

The separate directory lets the installed `/Applications/Doer.app` stay open with its own data. Docker and cloud services are unnecessary for this version.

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
| Desktop command handling and persistence | `src/main/{app-service,domain-service,sqlite-database,backup-service}.ts` |
| Authoritative clock transitions | `src/main/timer-controller.ts` |
| UI cache and Electron transport | `src/renderer/{api,app-store,hooks}.ts`, `src/preload/preload.ts` |
| Behavioral examples and regression checks | `tests/` |

The [architecture cheatsheet](./docs/architecture-cheatsheet.md) traces the reference app’s command/event flow. The artifact will need its own implementation behind that boundary.

## Example data and portability

`seed.example.json` is a sample version-1 backup. `tests/fixtures/demo.backup.json` adds synthetic history for regression tests. Neither file is a copy of the installed app’s current database. Real data can be exported through Doer’s File menu; preserve the backup schema and date semantics when implementing artifact import/export.

## Parked work

Phase IV source and its generated local cache are preserved in named **local Git stashes**. They are not included in `main` and ordinary GitHub clones do not contain them. On the original Mac, `git stash list` identifies them; `git stash branch codex/phase-4 <stash-reference>` can restore the source onto a separate branch if it is ever needed. Restoring it is not part of the artifact migration.
