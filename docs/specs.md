# Doer — Product Spec

*Working title. Draft v3. High-level and expected to change during build.*

The accepted local application behavior is detailed in [phase1-decisions.md](./phase1-decisions.md) and [phase2-decisions.md](./phase2-decisions.md). The next phases below cover account authentication and sync, a learning MCP server, and the complete Doer MCP integration.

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
| **Plan** | Set up pursuits and plays. Timer presets are managed in Track. |
| **Track** | Record the current day and run timers. The primary daily surface. |
| **Review** | Look at pursuits over weeks and months. Read-only. |

The tool is **synchronous**: it is used during the day, in the moment, rather than as a nightly journalling exercise. The main window holds all three modes. A menu bar extra provides a popover for the running timer so the clock stays reachable without keeping the window open. Backfilling earlier days is supported but is not the intended mode of use.

The macOS app remains the primary visual interface. ChatGPT, connected to Doer's remote MCP server, provides the phone interface for reading and changing the shared pursuit record. A separate native phone app is no longer planned. The user has verified that an MCP connection created on desktop can be used from ChatGPT on their phone; this exact workflow must also be verified with Doer's own server.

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

**Timer presets (managed in Track)**
- Add, edit, delete.
- Each carries an **Allocation**, a daily time budget.

### 3.2 Track

The primary surface. Two independent things happen here.

**Annotating pursuits.** For each active pursuit, on the selected day:
- Set **status**: Nothing / Thought / Moved. Default is untagged, which reads as Nothing. Status is set manually and can be changed in any direction at any time.
- Add **moves** as bullet points, with the same seamless add / edit / delete behaviour as plays. Each move is its own record, attached to that pursuit on that day.
- Expand a pursuit to see its Now and Later plays inline, and mark them Played.

Status is independent of moves. Logging a move does not auto-set Moved — an idea recorded as a move may still be Thought. Auto-promoting status on text entry would collapse the two states.

**Running timers.** Timers attach to blocks.
- Starting a block's timer opens the popover.
- Two equivalent displays, switchable: **burn-down** (allocation remaining) and **stopwatch** (elapsed). Same underlying clock.
- Past zero, the burn-down continues into negative with clear visual treatment for overtime; the stopwatch keeps counting up. Zero is neutral — neither a finish line nor a violation.
- Pause, or stop and close the popover.
- **Exclusive**: only one timer runs at a time. Starting a second stops the first.
- No pomodoro, no fixed intervals, no time-blocking.
- Accumulated time for a block on a day is directly editable.
- If the app quits or the machine sleeps with a timer running, it resumes — it knows when it started and that it has not been stopped.
- No idle detection.

**Day handling**
- The active day rolls over at midnight by default.
- A control allows continuing the previous day past midnight, keeping it as the active day, with the option to return to today.
- A date selector allows moving to earlier days. On a non-active day, timers and the popover are unavailable; moves, status, and plays work normally.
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

### 3.4 ChatGPT through MCP

ChatGPT is an additional client of the same account data, not a separate record to reconcile manually. Initial remote workflows include asking what is in Now, adding or completing plays, recording moves and daily status, maintaining pursuits, and reviewing a week or month.

- The integration works against the hosted backend while the Mac is asleep or Doer is closed. Changes reach the desktop when it reconnects.
- Anyone can create a Doer account through self-service signup. Each account has its own data and independently authorizes ChatGPT access. Shared pursuits and collaboration remain outside these phases.
- Existing domain semantics apply equally through ChatGPT: completing a play does not create a move or change status; recording a move does not change status; recurrence and ordering retain their existing meaning.
- Running timers, timer controls, and elapsed totals remain local to the Mac. MCP may manage synchronized timer presets, but does not start, pause, resume, stop, or adjust a running desktop timer.
- The initial integration uses conversational tools. A custom ChatGPT widget or embedded recreation of the desktop UI is not required.

---

## 4. Tech stack

**Electron** with React, TypeScript, Vite, and Tailwind.

Chosen over Tauri deliberately: broader ecosystem, more predictable native module support, and far more training data for agentic coding, which is how this is being built. The cost is bundle size and idle memory, which is a real downside for an app that stays running all day and is accepted.

**No Xcode IDE required.** Xcode Command Line Tools are needed for the compiler, linker, and code signing. Xcode itself is never opened.

### Data, authentication, and hosting

- **Phase 1**: in-memory only. Nothing persists.
- **Phase 2**: local SQLite. Local is the source of truth for all reads and writes; there is no network on the interaction path.
- **Phase 4**: Supabase Auth and Postgres for self-service accounts, per-user data isolation, and bidirectional sync with desktop SQLite.
- **Phase 5**: a Supabase Edge Function exposes one static MCP learning tool.
- **Phase 6**: an authenticated Doer MCP server exposes the agreed remote workflows against the shared backend.

**Accepted stack:** Supabase for the remote database and authentication, email one-time-code sign-in, and Supabase Edge Functions for MCP hosting. Cloudflare is optional for hosting the small web login/consent frontend or for a later hosting change. D1 and a second remote database are not part of the baseline.

**Data ownership:** SQLite remains the store read by the desktop UI, with mutations owned by Electron main. Supabase holds accepted data for each account, shared between that account's desktop and MCP clients. Each user's records, local cache, pending changes, and sync cursors must remain isolated from other accounts. Offline desktop changes commit locally and remain pending until accepted remotely; downloading remote changes must not silently erase pending work. The renderer continues to use its existing typed bridge and revision-aware cache.

**Initial synchronization scope**

| Data | Initial behavior |
|---|---|
| Pursuits, plays, moves, daily statuses | Sync, including ordering, archive state, recurrence, and soft deletions |
| Timer presets (`blocks`) | Sync names, allocations, ordering, and deletion; reconcile changes with the existing local timer controller |
| Running/paused timer state and elapsed totals | Remain local to the Mac |
| Appearance, palette, onboarding, and temporary UI state | Remain local initially |
| Local backup files | Remain local; define how importing a backup affects a connected account before enabling that combination |

The local schema is built sync-ready from the start, before any sync exists:
- Client-generated **UUID primary keys**, never auto-increment — offline devices must be able to create rows without a server round trip.
- **`updated_at`** on every row.
- **Soft deletes** via `deleted_at`. A deletion must be able to propagate; the absence of a row cannot.
- A **`user_id`** column, using a local placeholder until phase 4 explicitly associates existing local records with the authenticated user's account.
- Row-level security policies written into the first Supabase migration rather than retrofitted.

These columns cost nothing now and are expensive to add to months of existing data later.

**Sync uses PowerSync Cloud.** Electron main uses `@powersync/node` with `better-sqlite3`, one asynchronous repository and a separate database per account and local-only workspace. PowerSync manages downloads and a durable offline upload queue; Doer validates commands and resolves conflicts through its authenticated Supabase Edge API. Local-only tables create no upload queue. The desktop revision remains a local renderer-cache mechanism; workspace generations discard late events after account switches. Account revisions and restore generations are separate cloud concepts. See [Phase IV decisions and operations](./phase4-decisions.md).

**Authentication has two roles.** Users create and sign into their own Doer accounts through Supabase Auth. Separately, each user grants ChatGPT delegated access to their own Doer account through OAuth. The MCP server verifies access tokens and enforces user and client permissions; it derives ownership from the verified identity rather than trusting a tool argument. Normal tool queries run with user-scoped database access under Row Level Security. Database administrator credentials are not supplied to ChatGPT or the desktop.

The baseline is Supabase Auth's OAuth server, with a small hosted sign-in/consent page and registered ChatGPT callbacks. Selecting OAuth in ChatGPT is the final connection configuration, after those server components exist. Provider capabilities, client registration, token audience, and permission enforcement must be checked during implementation; custom tool scopes must not be assumed to exist merely because a provider supports OAuth.

Implementation references:

- [Supabase OAuth server setup](https://supabase.com/docs/guides/auth/oauth-server/getting-started)
- [Supabase MCP authentication](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication)
- [Deploy an application MCP server on Supabase](https://supabase.com/docs/guides/ai-tools/byo-mcp)
- [ChatGPT MCP authentication requirements](https://developers.openai.com/plugins/build/auth)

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

Address issues exposed by real use before expanding the architecture. Long play text now wraps in Plan, Track, What's now, and completed rows; rows grow with their content and preserve the completion animation.

Continuing the previous day past midnight remains an outstanding product feature. It is not automatically a prerequisite for cloud sync; schedule it separately unless real use makes it a blocker. Further refinements can continue alongside later phases without silently expanding their scope.

### Phase 4 — User accounts and database sync

**Purpose:** let anyone create an account and reliably synchronize their own data before connecting real MCP tools. Account isolation is part of the initial implementation. This phase does not require an MCP server or a native phone app.

Accepted implementation sequence:

1. **Establish persistence.** Use the asynchronous PowerSync repository and packaged native driver/workers. Back up and copy the legacy database through a resumable migration while retaining the original. Preserve UUIDs, history, ordering and timer behavior.
2. **Create the cloud foundation.** Use a dedicated Doer Supabase project, PowerSync Cloud, versioned migrations, same-account references, RLS and identity-filtered PowerSync streams. Restrict domain writes to the validating Edge API. Local Docker services support development and integration tests.
3. **Add public self-service accounts.** Email-code sign-in remains optional. Store sessions in Electron main using macOS-backed encryption. First sign-in merges unclaimed local data with the account, including populated cloud accounts, using normal conflict rules. Archive the transferred local workspace; isolate every account cache and pending queue. Sign-out pauses its timer and returns to local use. Expired sessions retain cached data and offline editing.
4. **Upload and reconcile.** Stable mutation IDs, previous values and command intent support atomic transactions and durable retry receipts. Independent fields merge automatically; same-field changes, deletion versus editing, incompatible play transitions and competing reorders require resolution. Persist conflicting/rejected transactions before acknowledgment. Expose local/cloud candidates, text merging, recovery export, pending counts, sync time and retry.
5. **Restore the account.** Signed-in backup import requires connectivity and replaces synchronized data on every client. Save local and cloud recovery backups, preview destination/counts, recheck cloud revision, replace atomically and increment the restore generation. Preserve stale queued work for explicit recovery. Preferences and paused timer state restore only on the importing Mac.
6. **Verify and roll out.** Exercise isolated accounts, offline relaunch/retries, convergence, conflict and restore cases, then verify the packaged app before connecting real data. Record deployment and recovery procedures.

The account timezone starts with the first device's IANA timezone and is editable. Existing date keys remain unchanged. Supabase's built-in email sender is retained at the owner's request; its current organization-member delivery restriction blocks unrestricted public email signup until an external sender is configured. No SMTP provider or domain has been purchased or configured.

**Implementation status:** desktop and local cloud integration are implemented; packaged and unit checks run against disposable data. Production Supabase and filtered PowerSync replication are deployed; hosted email-code delivery and authenticated two-client acceptance remain before declaring Phase IV complete. Current infrastructure and remaining rollout steps are recorded in [phase4-decisions.md](./phase4-decisions.md).

**Exit conditions:**

- Existing real data is preserved locally and remotely, with a recoverable backup.
- Desktop changes reach Supabase; authorized remote changes made through a test client or harness reach the desktop. No production MCP tool is needed to test this.
- Remote changes made while Doer is closed appear after reopening and reconnecting.
- Offline edits survive quit/relaunch and repeated upload attempts without duplicate records or unintended replay of an action.
- Conflict, deletion, recurrence, and ordering behavior is specified and exercised, including the interaction of downloaded preset changes with a local active timer.
- A new user can create and verify an account, sign in, and sync without a manually provisioned account or owner allowlist.
- At least two independent accounts are exercised: unauthenticated requests and cross-account reads or writes are rejected, and new accounts do not inherit another user's data.
- Switching accounts or reauthenticating preserves pending work under its original owner and does not expose another account's local cache or upload its changes.
- Running timers and elapsed totals remain local, and their existing behavior is preserved.

### Phase 5 — Learn MCP with one static tool

**Purpose:** learn what an MCP server and tool look like, how the protocol is served, and how to deploy and connect them, before adding domain complexity.

Breakdown:

1. **Implement exactly one diagnostic tool**, for example `doer_connection_check`, taking no arguments and returning a fixed response such as `Doer MCP connection is working.` It reads no account data and performs no mutations. It is deliberately redundant from a product perspective.
2. **Explain the small implementation.** Identify the tool's name, description, input schema, handler, response, and registration, plus the distinction between an MCP tool and the server hosting it. Keep the example small enough to inspect together.
3. **Deploy a Supabase Edge Function** exposing the server through a stable HTTPS MCP endpoint. Verify initialization, tool discovery, and invocation with an MCP test client before connecting ChatGPT.
4. **Connect through desktop ChatGPT and invoke from the phone.** Confirm the discovered tool returns the same fixed response on both surfaces. Document the deployed URL, deployment command, connection steps, and how to inspect failures.

The static-only learning deployment may use no authorization because it exposes no private data or capability. That exception ends before any real Doer tool is available. OAuth may also be rehearsed with this same tool without adding a second tool.

**Exit condition:** the developer understands the implementation and can redeploy it, connect it on desktop, and invoke its one static tool from ChatGPT on the phone. The diagnostic tool remains only until the real tool set replaces it in Phase 6.

### Phase 6 — Authenticated Doer MCP integration

**Purpose:** make ChatGPT a usable remote client for each user's synchronized Doer account, including while their Mac is asleep. Phase 4 must already provide reliable sync and account isolation; Phase 5 must already prove deployment and phone access.

Breakdown:

1. **Protect the MCP server with OAuth before exposing real data.** Configure Supabase's OAuth server, implement the hosted login/consent flow, register the ChatGPT client/callbacks, publish MCP authorization metadata, and verify issued tokens and permissions. Confirm expired/revoked access fails correctly and reconnecting works.
2. **Define the complete remote capability inventory.** Use the table below to agree tool boundaries and schemas. Tools should follow user tasks rather than mirror every desktop IPC command. Review reads and writes separately, including destructive operations, before implementation.
3. **Implement tools against the shared cloud command boundary.** Reuse the validation and domain semantics established in Phase 4. Use stable IDs, explicit result/error shapes, safe retry behavior, and concurrency handling. Return enough context to distinguish similarly named pursuits or plays. Resolve ambiguous targets before mutating data and preserve explicit dates for backfill.
4. **Verify desktop and phone workflows.** Exercise creation, updates, completion and reopening, recurrence, review, and deletion against isolated test accounts. Verify that two users can independently connect ChatGPT and access only their own data. Check authorization isolation, retries, and delayed desktop synchronization, including phone writes while the Mac is unavailable.
5. **Remove the static diagnostic tool.** Remove its registration and learning-only code, refresh the ChatGPT connection's advertised tools as needed, and verify it is no longer discoverable. Keep ordinary service diagnostics outside the user-facing tool inventory.

Initial remote capability inventory:

| Area | Required capabilities |
|---|---|
| Pursuits | List/inspect, create, rename, reorder, archive, restore, and soft-delete |
| Plays | List/filter by pursuit, effective bucket and day; inspect, create, edit, move/reopen, complete, set recurrence, reorder within a bucket and across Now, sort Now by pursuit, and soft-delete |
| Moves | Read, record, edit, and soft-delete for an explicit pursuit and day |
| Daily statuses | Read and set Nothing / Thought / Moved, including supported backfill |
| What's now | Retrieve the cross-pursuit effective Now list in its saved order and complete a selected play |
| Review | Retrieve weekly/monthly, daily/aggregated status and moves using the existing rollup and deduplication rules |
| Timer presets | List, create, rename/change allocation, reorder where supported, and delete; running timer controls and elapsed totals remain local |

This inventory is not a requirement for one tool per row or operation. Phase 6 planning determines the smallest clear tool set that covers it. Local window/menu actions, appearance controls, native backup-file dialogs, and timer runtime operations are outside the MCP surface. Historical play-completion reporting remains outside the current model; `completedOn` must not be presented as a durable completion ledger.

**Exit conditions:**

- Each user can independently authorize ChatGPT and carry out the agreed phone workflows against only their own account.
- A play created on the phone while the Mac is asleep appears once in Doer after reconnecting; a desktop edit is visible to a subsequent MCP read after sync.
- The same domain rules and account boundaries hold across desktop and MCP, including retry and conflict cases.
- The diagnostic tool is gone, and no unauthenticated path can access or mutate private Doer data.

### Later work — Separate decisions

- Notifications.
- Continuing the previous day past midnight, if not completed during refinements.
- Remote timer control or shared elapsed-time state, only if a later need justifies their additional ownership and concurrency rules.
- Optional link between timers and pursuits, if it becomes useful to see how a preset's time was distributed across pursuits.
- Shared pursuits and collaboration between accounts, only as an explicit product expansion. Self-service individual accounts are already in Phase 4.

A native phone app is not on the roadmap; ChatGPT through MCP is the intended phone interface.

### Next phase

Finish Phase IV's hosted rollout and acceptance checks before Phase V. Phase V retains the single static MCP learning tool; Phase VI adds OAuth and real Doer tools through the same validated cloud command boundary. Neither phase starts as part of this implementation.


Phase IV refactor: see [write protocol v2](sync-protocol-v2.md). This branch restores the account/sync implementation requested after the Claude artifact handoff. The artifact direction can reuse the same product and domain behavior.
