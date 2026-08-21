# Doer Architecture Cheatsheet

This is a compact guide to the Phase 2 application flow. The central rule is:

> SQLite is authoritative; Electron main performs mutations; preload transports typed messages; the renderer stores a synchronized read cache for React.

## The main pieces

| Piece | Responsibility |
|---|---|
| [`main.ts`](../src/main/main.ts) | Electron lifecycle, window, tray, menus, IPC wiring, and native theme |
| [`AppService`](../src/main/app-service.ts) | Main-process facade coordinating domain data, preferences, timers, and backups |
| [`SqliteDatabase`](../src/main/sqlite-database.ts) | Schema, migrations, queries, transactions, and persistence |
| [`SqliteDomainService`](../src/main/domain-service.ts) | Validates and executes pursuit, play, move, status, and block commands |
| [`TimerController`](../src/main/timer-controller.ts) | Timer transitions, elapsed-time calculation, and day rollover |
| [`preload.ts`](../src/preload/preload.ts) | Securely exposes the small `window.doer` bridge |
| [`RendererAppStore`](../src/renderer/app-store.ts) | Renderer-side cache of the latest authoritative application state |
| [`hooks.ts`](../src/renderer/hooks.ts) | Connects React to store slices with `useSyncExternalStore` |

## Startup

After Electron is ready, [`main.ts`](../src/main/main.ts) creates `AppService` with:

```ts
new AppService({
  databasePath: path.join(userDataPath, 'doer.sqlite3'),
  userDataPath,
  today,
});
```

- `databasePath` identifies the SQLite file itself.
- `userDataPath` identifies the application data directory, also used for recovery backups.

`AppService` opens SQLite, loads preferences and timer state, and assembles its services. Main applies the persisted native theme before showing the window.

The renderer subscribes to events and requests one bootstrap snapshot before mounting React:

```ts
interface AppState {
  domain: DomainState;
  preferences: AppPreferences;
  timer: TimerState;
}
```

## Why application state has three slices

- `DomainState` contains pursuits, plays, moves, statuses, blocks, the current day, and a revision.
- `AppPreferences` contains appearance, palette, and onboarding completion.
- `TimerState` contains the current timer day, selected block, phase, totals, display mode, and a revision.

They share one bridge and store, but remain separate because they change independently. Replacing only the changed slice also avoids rerendering unrelated React consumers.

Temporary component state—open popovers, form text, selected screen—uses `useState`. Persisted state originates outside React, so its hooks use `useSyncExternalStore`:

```ts
export function useTimerState(): TimerState {
  return useSyncExternalStore(
    appStore.subscribe,
    appStore.getTimer,
    appStore.getTimer,
  );
}
```

## Commands: renderer to main

Commands are plain objects with a discriminating `type`:

```ts
{ type: 'createPursuit', name: 'Learn Spanish' }
{ type: 'startTimer', blockId }
{ type: 'setPreferences', preferences }
```

They are constructed where the user acts, usually in a React event handler. Their allowed inputs and results are defined once by `DomainCommandMap` and `AppCommandMap` in [`shared/types.ts`](../src/shared/types.ts) and [`shared/api.ts`](../src/shared/api.ts).

The bridge does not implement each command. Its single dispatcher transports any valid `AppCommand` over one IPC channel:

```ts
dispatch: (command) =>
  ipcRenderer.invoke(APP_CHANNELS.dispatch, command)
```

Main receives the value as `unknown`. [`AppService`](../src/main/app-service.ts) validates the command type and handles preferences and timers. Other commands go to [`SqliteDomainService`](../src/main/domain-service.ts), whose switch validates their fields and calls the appropriate database-backed operation.

## Events: main to renderer

Events report authoritative state after a change:

```ts
type AppEvent =
  | { type: 'domainChanged'; domain: DomainState }
  | { type: 'preferencesChanged'; preferences: AppPreferences }
  | { type: 'timerChanged'; timer: TimerState }
  | { type: 'navigate'; mode: Mode };
```

The first three contain a complete updated state slice, not a patch. `navigate` is a native-menu or tray instruction and does not represent persisted state.

The event path is:

```text
Service changes state
  -> AppService.emit(event)
  -> main.ts broadcast(event)
  -> webContents.send('app:event', event)
  -> preload bridge subscriber
  -> RendererAppStore.receive(event)
  -> replace one state slice
  -> notify React subscribers
```

Domain and timer revisions let the store ignore older events. During startup, the store subscribes before bootstrap and temporarily queues events so it cannot miss a change between subscribing and receiving the initial snapshot.

## Full command-and-event chain

Creating a pursuit demonstrates the complete round trip:

```mermaid
sequenceDiagram
    participant UI as Plan.tsx
    participant Store as RendererAppStore
    participant Bridge as Preload bridge
    participant Main as AppService
    participant Domain as DomainService
    participant DB as SQLite

    UI->>Store: dispatch({ type: "createPursuit", name })
    Store->>Bridge: dispatch(command)
    Bridge->>Main: IPC app:dispatch
    Main->>Domain: executeFromIpc(command)
    Domain->>DB: transactional INSERT
    DB-->>Domain: created Pursuit + new revision
    Domain->>Main: notify domain changed
    Main->>DB: read fresh DomainState
    Main-->>Bridge: IPC domainChanged event
    Bridge->>Store: receive(event)
    Store->>Store: replace domain slice and notify
    Store-->>UI: React rerenders
    Domain-->>Main: created Pursuit result
    Main-->>Bridge: resolve dispatch
    Bridge-->>UI: promise resolves with Pursuit
```

The command produces two related outputs:

1. The result returns to the caller, allowing `Plan.tsx` to select the newly generated pursuit ID.
2. The `domainChanged` event updates the renderer cache with the complete state accepted by SQLite.

If validation or persistence fails, the dispatch promise rejects and no successful state-change event is emitted.

## Timer detail

Timer transitions are persisted immediately, but the database is not updated every display tick. A running timer stores its accumulated total and `startedAtMs`; elapsed time is calculated as:

```ts
accumulatedMs + (Date.now() - startedAtMs)
```

The renderer uses a local 250 ms `useState` interval only to redraw the clock. Start, pause, resume, stop, elapsed edits, preset changes, deletion, and day rollover publish `timerChanged` events.

## Backup and lifecycle changes

Not every update begins in a React component. Import, native menu actions, sleep/resume, and midnight rollover can originate in main. They use the same event stream, so the renderer receives authoritative updates regardless of their source.

Closing the window normally hides it; the main process, database, tray, and timer continue running. On a real quit, main closes SQLite. On relaunch, bootstrap restores persisted state, and a running timer derives its current elapsed time from its saved wall-clock start.
