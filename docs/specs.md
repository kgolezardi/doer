# Doer — Product Spec

*Phase I–III reference. Next direction: recreate this application as a Claude artifact.*

This repository preserves the local application through Phase III. Read [phase1-decisions.md](./phase1-decisions.md) for accepted interaction and visual behavior, [phase2-decisions.md](./phase2-decisions.md) for persistence and timer rules, and [../CLAUDE.md](../CLAUDE.md) for the artifact migration brief. Later decisions supersede earlier prototype limitations. Public accounts, database sharing, remote synchronization, and MCP are outside the new direction.

---

## 1. The origin of the problem

There is a gap between the things a person intends to make progress on and the things they actually act on. Intentions get thought about, researched, and planned repeatedly without ever producing an action, and because thinking feels productive, the gap is hard to see from the inside.

This tool exists to make that gap visible. It records, day by day, which ongoing areas were engaged with and whether that engagement was thinking or acting.

It is not a productivity app and does not attempt to drive behaviour through goals, scores, or streaks. Its job is observation.

---

## 2. Overall concept

A standard macOS desktop app with three modes:

| Mode | Purpose |
|---|---|
| **Plan** | Maintain pursuits and organize plays. Timer presets are edited in Track. |
| **Track** | Record the current day and run timers. The primary daily surface. |
| **Review** | Look at pursuits over weeks and months. Read-only. |

The tool is **synchronous**: it is used during the day, in the moment, rather than as a nightly journalling exercise. The main window holds all three modes. The menu bar item displays remaining timer time and opens Track; timer controls stay inside Track. There is no separate timer popover. Backfilling earlier days is supported but is not the intended mode of use.

### Vocabulary

- **Pursuit** — an ongoing area the user wants to make progress on. No completion state. User-defined and fully dynamic: pursuits can be added, edited, and archived at any time.
- **Play** — a planned action or desired outcome for a pursuit, expressed before the concrete result is known. Lives in one of three buckets: **Now**, **Later**, **Played**. A play may recur daily.
- **Move** — a concrete thing actually done for a pursuit on a given day, recorded against that day.
- **Status** — the state of a pursuit on a given day. One of **Nothing** (not touched), **Thought** (planned, researched, considered), or **Moved** (something was done that advanced it).
- **Block** — a named daily time budget. Timers run against blocks.
- **Allocation** — the daily time budget attached to a block.

### Two deliberate non-relationships

**Plays and Moves are independent lists.** A play is not automatically converted into a move, and both can be created directly. The only convenience link is that plays can be moved easily between Now / Later / Played from Plan and the supported Track controls.

Every play stores a nullable `completedOn` local-day key. Completing any play sets that field. Non-recurring plays also move permanently to Played. Recurring plays retain their underlying Now or Later bucket and are treated as Played only when `completedOn` matches the selected day, so they return automatically on another day without a scheduled reset job.
Dragging any play out of Played clears `completedOn` and moves it to the chosen Now or Later position.

**Blocks and Pursuits are not linked.** The timer does not know which pursuit is being worked on. Allocation naturally happens at the level of a block of the day, and a single block may span several pursuits, while status and moves are recorded per pursuit. The two operate at different granularities. The timer exists for motivation; the pursuit record exists for observation.

A consequence of the second point: Track is two panes rather than one list — pursuits to annotate, and a timer running beside them.

---

## 3. Use cases

*High-level. Details will shift during build.*

### 3.1 Plan

**Pursuits**
- Add, edit, delete, archive. Archived pursuits retain their history.
- Renaming preserves identity; history does not split.

**Plays**, per pursuit
- A bullet list with seamless add / edit / delete.
- Bucketed into **Now**, **Later**, **Played**.
- Easy movement between buckets.

### 3.2 Track

The primary surface. Two independent things happen here.

**Annotating pursuits.** For each active pursuit, on the selected day:
- Set **status**: Nothing / Thought / Moved. Default is untagged, which reads as Nothing. Status is set manually and can be changed in any direction at any time.
- Add **moves** as bullet points, with the same seamless add / edit / delete behaviour as plays. Each move is its own record, attached to that pursuit on that day.
- Expand a pursuit to see its effective Now plays inline, and mark them Played.

Status is independent of moves. Logging a move does not auto-set Moved — an idea recorded as a move may still be Thought. Auto-promoting status on text entry would collapse the two states.

**Running timers.** Timers attach to saved presets (internally named blocks). Presets are created, renamed, allocated, and deleted in Track.
- Starting a preset updates the large clock in Track.
- Two equivalent displays, switchable: **burn-down** (allocation remaining) and **stopwatch** (elapsed). Same underlying clock.
- Past zero, the burn-down continues into negative with clear visual treatment for overtime; the stopwatch keeps counting up. Zero is neutral — neither a finish line nor a violation.
- Pause, resume, or stop through the clock controls in Track.
- **Exclusive**: only one timer runs at a time. Switching presets first commits elapsed time on the previous preset.
- No pomodoro, no fixed intervals, no time-blocking.
- Accumulated time for a block on a day is directly editable.
- If the app quits or the machine sleeps with a timer running, it resumes — it knows when it started and that it has not been stopped.
- No idle detection.

**Day handling**
- The active day rolls over at midnight by default.
- Continuing the previous day past midnight remains deferred; it is not implemented in the reference app.
- A date selector allows moving to earlier days. On a non-active day, timer controls are unavailable; moves, status, and plays work normally.
- Backfill has no limit on how far back it reaches.

### 3.3 Review

Read-only. Editing happens in Track via its date selector.

Two independent selectors:
- **Period**: Weekly / Monthly
- **View**: Daily / Aggregated

**Daily view** shows each day within the period. For each pursuit on each day: its status and its moves.

**Aggregated view** collapses the period into one row per pursuit:
- **Status rollup**: Moved if any day in the period was Moved; otherwise Thought if any day was Thought; otherwise Nothing.
- **Moves** are aggregated across the period. Duplicates collapse with a count (`Read 10 pages ×3`) rather than repeating. Deduplication is by string matching, normalized on whitespace and case. Imperfect for free text; may be revisited.

Archived pursuits appear only if they have content in the selected period.

---

## 4. Tech stack

**Electron** with React, TypeScript, Vite, and Tailwind.

Chosen over Tauri deliberately: broader ecosystem, more predictable native module support, and far more training data for agentic coding, which is how this is being built. The cost is bundle size and idle memory, which is a real downside for an app that stays running all day and is accepted.

**No Xcode IDE required.** Xcode Command Line Tools are needed for the compiler, linker, and code signing. Xcode itself is never opened.

### Data

The Phase III reference uses local SQLite, owned by Electron main, for domain records, preferences, and timer persistence. A typed preload bridge supplies a revision-aware renderer cache. There is no network dependency on the interaction path.

Records retain UUIDs, creation/update timestamps, soft-deletion timestamps, archive state, explicit ordering, and the original local-date keys. `userId` is a legacy local metadata field in the portable format, not an active account feature. Import/export uses the versioned `doer.backup` format; importing replaces local data after validation and saves a recovery backup.

The Claude artifact should preserve these behaviors using storage supported by its target environment and portable JSON backups. Electron main, SQLite, native menus, and the tray are reference implementation details to adapt. No shared database, remote sync, authentication server, or MCP service is required.

### Design references

macOS conventions matter more than framework specifics here. Apple HIG agent-skill packages exist and are useful for the conventions layer — menu structure, keyboard shortcut expectations, sidebar and toolbar patterns — but most assume SwiftUI or AppKit and will give wrong API advice for an Electron app. Use them for conventions, not for implementation.

---

## 5. Overall design direction

The primary risk in this product is not the data model. It is whether the tool actually gets reached for in the middle of a working day. That makes UX the main risk surface, and visual quality a retention mechanism rather than polish.

Principles:

- **The main window is the primary interface.** All three modes live here; Track is the most used.
- **The popover is secondary and minimal.** It appears only when a timer is running or paused, and does very little: show the clock, switch its display, pause, stop.
- **No streaks.** Streaks punish the disrupted day, and disrupted days are normal.
- **No hard targets and no report card.** Allocations drive a countdown; they do not produce pass or fail.
- **The timer is always optional.** Forgetting to start it must never mean the work did not count. Status and moves are the record; time is secondary.
- **Honest over flattering.** The value comes from making a real pattern visible, not from producing green checkmarks.

---

## 6. Phases

### Phase 1 — UI/UX, in-memory only

All three modes rendered and fully interactive against mock state. Menu bar extra, popover, main window.

**No backend of any kind.** No database, no persistence, no server. Mock data lives behind a single data-access module exposing the same interface the real implementation will have, so phase 2 swaps the implementation without touching components.

**The timer is fully real in this phase** — start timestamp plus tick, burn-down and stopwatch, exclusive switching, negative overtime. All of that is component state and needs no persistence. The only thing lost is survival across reload, which is nearly free during a phase of constant relaunching.

*Rationale:* the risky assumption is UX, and the scarce resource is review attention rather than build hours. Every backend surface in phase 1 is code that has to be read and held in mind while iterating on feel.

**Exit condition:** the app is something the user looks at and wants to use. A judgment call, not a checklist.

### Phase 2 — Local persistence

SQLite is the sole source of domain truth behind the renderer's typed IPC interface; there is no parallel in-memory repository or mutable main-process data model. Domain commands perform targeted transactional SQL, and tests run against isolated SQLite databases. Day rollover, editable accumulated time, real dates, unrestricted backfill, persisted appearance and onboarding completion, and portable backup import/export. Users who have not completed onboarding see it automatically at startup; an early dismissal lasts only for the current session. Schema built sync-ready as described above.

Then use it for real for two weeks before building further. This step is slow for reasons unrelated to engineering.

### Phase 3 — Repair and refinement

The reference includes Plan pane overflow fixes, improved drag ordering and previews, and long-play-text wrapping in Plan, Track, What’s now, and completed rows. Completion animation measures each row’s actual height so wrapped text does not clip during removal. Internal component names consistently use Plan.

Previous-day continuation remains deferred. Existing midnight rollover, persisted timers, manual elapsed-time editing, unrestricted past-date backfill, appearance palettes, onboarding, and backup behavior are defined by Phase II.

### Next direction — Claude artifact

Recreate the current interface and domain behavior as a Claude artifact. Preserve Plan, Track, Review, What’s now, recurrence, ordering, independent statuses/moves/plays, timers, appearance, and backups. Adapt desktop-specific controls to the artifact surface. Source components and tests, followed by the accepted decision documents, are the reference for exact current behavior.

The former accounts/sync/MCP work is parked locally in Git stashes and is excluded from this committed baseline. Do not resume that roadmap as part of the artifact migration. See [../CLAUDE.md](../CLAUDE.md) for the implementation map and acceptance checklist.
