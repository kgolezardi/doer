# Doer — Phase 1 Decisions

Status: accepted prototype decisions  
Companion to: [specs.md](./specs.md)

## How to read this document

This document records the product and architecture decisions made while iterating on the Phase 1 prototype. It does not repeat the full product specification.

- Where this document conflicts with `specs.md` for Phase 1, this document is authoritative.
- Decisions here describe intended behavior and stable domain semantics. Exact spacing, colors, timing curves, and other visual constants remain implementation details.
- Features assigned to later phases in `specs.md` remain deferred unless this document explicitly supersedes them.
- Some internal names still reflect earlier terminology. Those names are implementation details and may be migrated later without changing the product language below.

## 1. Product language

### Plan, Track, and Review

The three user-facing modes are:

- **Plan** — maintain pursuits and decide what could be done next.
- **Track** — record what happened and use the timer.
- **Review** — inspect status and moves over time.

“Define” has been replaced by **Plan** in the product. Any remaining internal `define` identifiers are legacy implementation details.

### Pursuits, Plays, and Moves

- A **Pursuit** is an ongoing direction or area of effort.
- A **Play** is a prospective action or outcome: something the user may do. Plays live in Now, Later, or Played.
- A **Move** is a concrete record of something the user actually did.
- A pursuit’s daily **Status** is Nothing, Thought, or Moved.

“Candidate” is no longer product terminology. A play and a move deliberately operate at different levels of abstraction: “Connect with five people” can be a play, while “Connected with Peter” can be a move.

### Timer presets, not Blocks

`Block` remains the internal domain name for a named time allocation. In the UI, this area is presented as the **Timer** and its saved choices as timer presets. “Blocks” is not a user-facing section or planning concept.

Timer presets are not linked to pursuits in Phase 1.

## 2. Independent concepts stay independent

Status, moves, plays, and timer activity are separate signals:

- Recording a move does not automatically set status to Moved.
- Setting status to Moved does not create a move.
- Completing a play does not create a move or change status.
- Running a timer does not change a pursuit, play, move, or status.

The UI may celebrate related positive actions, but it must not silently infer domain changes between them.

## 3. Play completion and recurrence

Every play has:

- an underlying bucket: Now, Later, or Played;
- a recurrence setting: `daily` or none;
- `completedOn`, containing a local-day key or `null`.

There is no separate `PlayCompletion` entity in Phase 1.

Completing any play sets `completedOn` to the selected day.

- A non-recurring play also moves permanently to the underlying Played bucket.
- A recurring play keeps its underlying Now or Later bucket. It is treated as Played only when `completedOn` equals the selected day.
- On another day, a recurring play automatically appears in its underlying bucket again. This is derived at read time; no cron job, rollover task, or background mutation is used.
- Dragging a recurring play out of its effective Played state clears `completedOn` and moves it to the selected underlying bucket.

The effective bucket rule is therefore:

```text
if recurring and underlying bucket is not Played and completedOn == selectedDay
  effective bucket = Played
else
  effective bucket = underlying bucket
```

`completedOn` is a current completion marker, not a completion-event ledger. Phase 1 Review does not report historical play completions. If a later phase needs a durable completion history, that must be introduced as an explicit product and migration decision rather than changing these semantics incidentally.

## 4. Ordering is domain data

Ordering is not merely visual state. It must remain persistable when the in-memory repository is replaced.

- Pursuits have a stable `sortOrder`. Plan, Track, Review, and pursuit navigation use the same canonical pursuit order.
- Plays have `sortOrder` for ordering within a pursuit and bucket.
- Effective Now plays also have `nowSortOrder`, which provides a single cross-pursuit order for What’s now.
- Dragging between buckets updates both bucket membership and the relevant ordering values.
- Dragging within the same bucket reorders items.

Drag interactions show both a row preview attached to the pointer and an insertion indicator. Keyboard-accessible alternatives must exist for actions that cannot reasonably depend on drag alone.

## 5. Application shell and navigation

- The main modes use a compact top segmented tab bar, not a permanent left navigation pane.
- Plan, Track, and Review retain the `⌘1`, `⌘2`, and `⌘3` shortcuts.
- Track is the default mode.
- What’s now and the account/avatar control live at the top right.
- Native macOS traffic lights and standard application menus remain.
- Closing the main window hides it without quitting Doer. Dock or menu-bar activation reopens it. `⌘Q` quits.
- Interactive controls use a pointer cursor and visible keyboard focus where applicable.

## 6. Plan

Plan contains pursuits and plays only. Timer-preset editing does not appear here.

### Pursuit navigation

- Plan uses a resizable master/detail layout.
- The master pane lists active or archived pursuits in canonical order.
- Pursuits can be added, renamed inline, reordered, archived, restored where supported, and soft-deleted.
- Selecting pursuit text edits that text in place; it must not visibly swap to a differently sized or styled control.
- Archiving and other state transitions use restrained motion rather than abrupt disappearance.

### Play organization

- The detail pane presents Now, Later, and Played as horizontal sections, using a lightweight document/bullet-list treatment rather than three boxed columns.
- Plays can be created in Now and Later, edited inline, reordered within a bucket, and dragged between buckets.
- Played does not offer “Add a play.” A play reaches Played through completion or movement.
- Hover actions expose delete and recurrence controls without permanently cluttering every row.
- Recurring plays show a recurrence icon wherever they are presented.
- Completing a play checks the circular control, crosses out the row, celebrates briefly, and removes or relocates it after a short transition.
- Empty sections do not display verbose placeholder copy such as “No bullets yet.”

## 7. Track

Track retains the two-column desktop layout: the pursuit table is the primary surface and the Timer is a narrower secondary column.

### Pursuit table

- Pursuits appear in canonical order.
- The header and Timer remain sticky during scrolling without introducing opaque bands that visually detach them from the page.
- Rows are compact and do not show play/move counts.
- Nothing, Thought, and Moved use an animated sliding selection treatment.
- Each pursuit exposes a persistent compact `+` beside its name. On interaction it expands to **Record a move**, so “move” is not mistaken for a movement command.
- Pressing Enter records a move; there is no redundant Add button.
- Recorded moves use the same typography while editing and at rest.
- Move deletion is shown only on row hover or focus.
- A newly recorded move enters near its final row with a local celebration around the move itself.
- Changing status to Moved also receives a restrained positive celebration.

### Plays in Track

- Expanding a pursuit reveals **Plays** and contains only effective Now plays. “Candidate” and “Candidate Moves” must not return as product copy.
- A play is completed through a circular checkbox at the start of its row, not a “Set played” button.
- Completion uses the same checked, strike-through, celebration, and delayed-removal behavior as elsewhere.

### Timer in Track

- Timer presets are edited in Track through a compact edit mode.
- Editing supports preset name, hours, and minutes. The domain continues to store allocation in seconds.
- Presets are compact rows, not tall nested cards.
- The selected timer has a large, animated clock above the preset list.
- Remaining and Elapsed are two views of the same accumulated timer state.
- There is no expanded full-width Timer layout.

## 8. What’s now

What’s now is a centered overlay for acting across pursuits without changing screens manually.

- It lists all effective Now plays across active pursuits using global `nowSortOrder`.
- Each row places the play on the left and its pursuit badge at the far right.
- The overlay supports drag reordering and play completion.
- It does not expose deletion.
- Clicking a pursuit badge closes the overlay, opens Plan, and selects that pursuit.
- A collapsed-by-default section shows plays completed on the selected day.
- Moving a completed recurring play to Now or Later clears its completion marker, so it must immediately leave the completed section.

## 9. Review

Review supports Weekly or Monthly periods and Daily or Aggregated presentation.

### Daily

Daily is a horizontally scrollable matrix:

- one band per pursuit;
- one column per date in the selected period;
- each cell shows that pursuit’s status and moves for that date;
- empty move content is represented compactly with `–`, not “No moves recorded.”

This replaces the earlier day-first layout that repeated pursuit groups under every date.

### Aggregated

- Period status follows Moved → Thought → Nothing precedence.
- Moves are deduplicated by trimmed, case-insensitive, whitespace-collapsed text.
- The earliest observed spelling is preserved and repeated entries show `×N`.
- Archived pursuits appear only when they contain content in the selected period.

Period navigation and selectors share the Review heading area instead of creating an otherwise empty extra row.

## 10. Timer and menu-bar lifecycle

The main-process `TimerController` is authoritative while the application process is running.

- Renderers derive visible ticks from transition timestamps; the main process broadcasts state transitions rather than every tick.
- Starting another preset commits elapsed time on the previous one before switching.
- Pause commits elapsed time, resume establishes a new start timestamp, and stop commits then clears the active timer.
- Remaining time is allocation minus accumulated elapsed time and may continue below zero. Elapsed uses the same accumulated clock.
- Changes to the active preset’s name or allocation are reflected in timer state.

The timer popover has been removed, along with its renderer and lifecycle. Timer control happens in Track.

The menu-bar item remains permanently available:

- it uses a monochrome template fire glyph;
- while a timer is active, it includes the remaining time in the menu-bar title;
- clicking it opens or focuses Track;
- its context menu provides Open Doer and Quit.

The Dock item remains visible during normal app operation. Hiding the main window does not stop the timer, but quitting or relaunching resets all Phase 1 state.

## 11. Phase 1 state and day boundaries

- All domain data, timer state, appearance, and palette selection are in memory.
- Relaunching resets the application to seeded prototype state.
- A demo “today” is captured once at launch.
- The prototype seeds a bounded 60-day history and permits navigation only within that range.
- Status and move editing follow the selected demo day.
- Timer controls are enabled only on demo today.

Explicitly deferred:

- midnight rollover;
- previous-day continuation prompts;
- unrestricted backfill;
- manual editing of accumulated timer time;
- timer recovery after process quit or relaunch;
- durable preference and domain persistence.

## 12. Appearance and motion

### Appearance

- Doer supports light and dark appearances.
- The account menu offers Ember, Saffron, Moss, and Cornflower palettes; Ember is the default.
- Palette color is an accent and faint atmospheric glow, not the base surface color. Structural backgrounds remain close to neutral in both appearances.
- Top translucent chrome must allow the underlying palette atmosphere to remain perceptible.
- Light mode uses sufficiently dark secondary text. Muted does not mean low-contrast or washed out.
- Active timer controls follow the selected palette in both appearances, with a white icon on the filled accent control.
- The avatar has no glow. Its menu is materially opaque enough to read as one surface and closes on outside click or Escape.

### Motion

Motion should clarify cause and effect:

- segmented controls slide between selections;
- expandable areas animate height and opacity;
- archive, completion, and row insertion/removal transition smoothly;
- changing status to Moved and recording a move use restrained confetti or celebratory particles;
- completion visibly checks before the row disappears in both light and dark appearances;
- timer digits animate without making the clock hard to read.

Reduced-motion preferences must replace nonessential movement and confetti with immediate, legible state changes.

## 13. Architecture contract for Phase 2

Phase 2 may replace storage and transport, but should preserve these boundaries:

- In Phase 1, React screens depended on repository hooks and the asynchronous `DoerRepository` contract rather than directly on the in-memory implementation. Phase 2 replaced that interim contract with one renderer `AppStore`, a typed application-command API, and a revisioned `DomainState` read model backed only by SQLite.
- Electron main, secure preload, and React renderer remain separated.
- Context isolation and sandboxing remain enabled; Node integration remains disabled.
- Preload exposes only typed, allow-listed operations.
- Timer authority remains outside individual renderer components.
- Review rollups and effective-play calculations remain pure domain functions where practical.
- UUID identity, `userId`, timestamps, nullable soft deletion, archive state, and explicit sort values remain first-class data.
- Deleting parent content hides it without physically removing historical identity.

SQLite persistence should map these semantics rather than redesigning them through incidental schema choices. In particular, Phase 2 must preserve pursuit order, bucket-local play order, global Now order, soft deletion, and the distinction between an underlying and effective play bucket.

## 14. Superseded Phase 1 concepts

The following concepts from earlier specifications or prototypes are not part of the accepted Phase 1 experience:

- the user-facing name Define;
- a Blocks subview inside Plan;
- a timer popover or separate popover renderer;
- a full-width expanded Timer view;
- a permanent left navigation sidebar;
- showing both Now and Later plays inside Track expansion;
- a day-first Daily Review layout;
- automatic coupling between status, moves, plays, and timers;
- a Sleep timer preset;
- persistent logout behavior—the current Logout item is only a placeholder.

## 15. Phase 1 acceptance boundary

Phase 1 is an intentionally polished, in-memory macOS prototype. It is complete when the behaviors above work coherently in one process session, the app feels visually and behaviorally native to macOS, and the repository and domain boundaries are strong enough to support persistence later.

Persistence, authentication, synchronization, notifications, unrestricted historical editing, and advanced day lifecycle behavior are not required to validate Phase 1.
