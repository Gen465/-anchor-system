# Anchor System — Plan

Living document. Update the **Status** table at the end of every working session.
Decisions are recorded here so any session (any model) can pick up without re-asking.

> This repo is **public**. Never put journal text, notes, plans, tasks, check-off
> history, health or personal details, keys or tokens in this file, in commits,
> or in test fixtures. Fixtures are synthetic. Describe the owner's needs in
> general terms only.

## Goal

Make Anchor a **low-friction, no-pressure** daily companion: know what you
committed to today, capture thoughts in seconds during the day, close the day
with a short reflection and a plan for tomorrow, and be able to read and export
the journal from the desktop. Missing days must never feel like failing.

## What the owner wants (decided 2026-11-30)

**Devices**
- Mainly an **Android** phone (installed from Chrome to the home screen), sometimes a desktop.
- Not used on iPhone: no iOS-specific work.

**Daily flow — fewer screens, less pressure**
- Three main tabs instead of six:
  - **Today** (morning view): "what I'm supposed to do today, in big strokes".
    Show today's anchors and their plans, and last night's note to self.
  - **Evening**: wind-down, then plan tomorrow (see Journal).
  - **Journal**: write and look back.
- Setup moves behind a gear icon.
- Stats stay, but they have to **motivate**, not judge. How is an open question (P4).
- No red "missed" marks, no failure language, no shaming percentages. Days
  without entries simply don't count against anything.
- Morning and evening routines are wanted but not yet a habit: keep both short,
  optional and skippable.

**Quick capture during the day**
- An always-visible "+" to jot a thought in seconds. It is saved with the time
  and appears in that evening's journal.
- **Voice:** a record button that turns speech into text. It uses Android
  Chrome's built-in speech recognition (Web Speech API): free, no API key, no
  desktop needed. No audio files are kept. Speech is processed by the browser's
  speech service (Google on Android); the phone keyboard's mic is the fallback.

**Journal**
- **Guided wind-down** (8a): review today (tick anchors, "what I did") → reflect
  → let go → note for tomorrow morning → plan tomorrow's anchors. Every step skippable.
- **One rotating question** per day on top of a short core set (8d, trial basis).
- **Save as you type** with a "saved" indicator (8e).
- **Past days:** tick anchors for earlier days (e.g. "I went to the gym
  yesterday"). No writing journal entries for past days (8f).
- **History** with month calendar and search (8g). **Weekly review** on Sunday (8i).
- **Day boundary:** journaling time varies, so the day ends at a configurable
  hour (default 04:00): writing at 00:30 still counts for the evening before.
- **Desktop access and export are essential**: read on desktop, export a date
  range as Markdown/text, "copy for Claude / ChatGPT".
- **Assistant** (later): summaries/insights on the journal with **no paid API**,
  run by Claude on the desktop (P6).

**Other decisions**
- Tasks: unfinished tasks are deleted at the end of the day (as today).
- Daily yes/no trackers ("Eating well"): **hidden** for now; maybe configurable later.
- Weekly targets are the owner's own: keep the values, remove the code that forces them.
- Reminders: **morning and evening** notifications (P5).
- Look: light theme first, dark later. UI language: English.
- Security: **same as Finanzas** (passkey + email code, owner-only RLS). Owner
  is the sole user on the same devices, so sharing the sign-in with Finanzas is fine.

## Where data lives (decided)

- **Supabase is the store** (shared project with Finanzas, eu-west-1). Phone and
  desktop sync through it once signed in (P1).
- **OneDrive is a readable copy, not the store.** The existing "Update OneDrive
  file" button writes a .txt via the browser file picker. That only works in
  desktop Chrome/Edge and only when pressed. Plan: on desktop, the app refreshes
  that file automatically (P3). No Microsoft sign-in needed, because the phone's
  data reaches the desktop through sync.
- localStorage stays as the offline cache on each device.

## Architecture today (assessment 2026-11-30)

- Single `index.html` (~1.7k lines: ~340 CSS, rest vanilla JS), no dependencies,
  no build, no tests, no service worker. PWA manifest with an SVG icon. Hosted on
  **GitHub Pages** from `main` of this **public** repo.
- Six tabs: Today, Tomorrow, Week, Stats, Journal, Setup. HTML built as strings,
  inline `onclick` handlers.
- Data: 12 localStorage keys (`anchors`, `scorecard`, `notes`, `skipped`,
  `journal`, `alignment`, `done_notes`, `tasks`, `startDate`, `syncKey`,
  `notified`, `notifDay`). Day keys are `YYYY-M-D` (not zero-padded).
  **Since P1:** day keys are `YYYY-MM-DD`; sync keys `anchor_store`,
  `anchor_queue`, `anchor_cursor`, `anchor_device`, `anchor_auth` (session),
  `anchor_backup_preP1`, plus one-time markers `anchor_legacyCfg`,
  `anchor_cloudImported`, `anchor_signinOffered`, `anchor_restorePending`.
  `syncKey` is left untouched and ignored.
  IndexedDB holds only the OneDrive file handle.
- Sync: table `anchor_data (id text = user-chosen "sync key", data jsonb,
  updated_at)`. The whole state is pushed as one blob on every change and pulled
  on open, last writer wins. It used the anon key with no login.
- **Since 2026-11-30, sync is down:** the Finanzas P0 migration locked
  `anchor_data` to the owner (RLS `owner_all`, no anon grants). Each device works
  locally only. The cloud row was last updated 2026-09-15 and is small. The
  owner's real history is mainly on the phone.

### Known bugs (fix in P0 unless noted)
1. Journal list and export sorted as text → wrong order across months/days (`renderJournal`, `generateExportText`).
2. On the first open of a day with notifications allowed, `checkNotifications()`
   runs `save()` → pushes stale local state **before** the pull (top-level call
   near the notifications section). Can overwrite newer cloud data.
3. `runMigrations()` recreates a "Running" block whenever none exists and
   forces Gym/Social targets: can't delete or clear them.
4. Plan fields push the whole dataset on every keystroke; requests can land out of order.
5. Journal fields save only on blur → text can be lost if the app is closed mid-edit.
6. Pull replaces local state wholesale: two devices overwrite each other (fixed by P1's sync model).
7. Notifications only fire while the app is open on screen (P5).
8. Deleted anchors are purged after 30 days, so old stats/exports change.
9. "This Week" is rolling; Stats weeks are Monday-based. Eating-well week count ignores skipped/pre-start days. Dead rating code.

## Phases (ordered by value to the owner; security hardening last)

### P0 — Safety net and fixes (Sonnet, medium)
1. **Backup first:** "Download backup" (full JSON) and "Restore from backup" in
   Setup. Ship this to `main` on its own **before** any change that touches stored
   data, then the owner downloads a backup on the phone.
2. Fix bugs 1–5 above. Debounce saves (~1 s) and save journal fields as you type.
3. Remove the forced migrations but keep the owner's existing targets.
4. Day boundary setting (default 04:00) used by "today" everywhere.
5. Hide the eating-well tracker (keep its data).
6. Sync stays down until P1: replace "⚠ Sync failed — check key" with a calm
   "Sync paused — sign-in coming" message.
Exit: backup downloaded on the phone; bugs 1–5 verified in a browser test with synthetic data.

### P1 — Sign-in and sync (Opus, high)
Pulled forward from security because phone ↔ desktop sync and desktop journal
access need it. RLS on `anchor_data` already exists (Finanzas P0).
1. Reuse Finanzas auth: supabase-js 2.119.0 pinned with SRI, Supabase Auth
   native passkey + email one-time code (`shouldCreateUser:false`), same owner
   account. Same origin (`gen465.github.io`), so the same passkey works. Decide
   whether to share the session with Finanzas (same `storageKey`, sign in once)
   or keep separate keys (owner is fine with sharing).
2. New sync model: no whole-blob last-writer-wins. Store per-day records
   (check-offs, plans, journal, notes, captures) plus one config record, each
   with `updated_at`, merged per day/field. Zero-padded ISO day keys
   (`YYYY-MM-DD`), with migration of existing keys. Schema owned by this repo:
   `supabase/migrations/` here, owner-only RLS via `private.is_owner()`.
   **Never alter Finanzas tables.**
3. First sign-in on each device: merge local data with the cloud (including the
   Sep-2026 row) without losing anything; keep the backup from P0.
4. Remove the sync-key UI. Retire the old `anchor_data` row/table once migrated
   (owner confirms).
Exit: an entry made on the phone appears on the desktop and vice versa; offline
edits on both merge; anonymous requests return nothing.

### P2 — New daily flow (design: Opus medium with skills; build: Sonnet medium)
- Three tabs (Today / Evening / Journal) + gear for Setup. Week and Tomorrow are folded in.
- Today = morning view: today's commitments, last night's note, plans; tick anchors.
- Quick capture "+" with record button (Web Speech API; text fallback).
- Evening wind-down flow; rotating question; plan tomorrow at the end.
- Tick anchors for past days from a simple day list (no past journal writing).
- Remove red/missed styling and failure wording.
- Skills: `impeccable` (Operate mode) for screens, `apple-design` for motion
  and feel, `hallmark` for the new wind-down flow only.

### P3 — Journal on desktop and export (Sonnet, medium)
- Journal history: month calendar, search, day view (journal + captures + anchors).
- Export a date range as Markdown/text; "copy for Claude / ChatGPT" with an
  optional prompt header.
- Desktop: refresh the OneDrive file automatically when the app opens/changes
  (Chrome/Edge; file handle in IndexedDB as today).

### P4 — Motivating stats and weekly review (design with owner: Opus medium; build: Sonnet medium)
- Rethink Stats to motivate. Candidates: "days you showed up" this week/month,
  progress toward own weekly targets, comeback-friendly counts (no streak
  resets), journal entries written, small wins from the week.
- Sunday weekly review: the week at a glance + "keep / change next week".

### P5 — Morning and evening reminders (Opus, high)
- Real notifications when the app is closed (Android Chrome): service worker +
  Web Push. The phone registers a push subscription (stored owner-only in
  Supabase); a free scheduled job (pg_cron + Edge Function) sends the morning and
  evening reminders at the owner's times. VAPID keys as Supabase secrets, never in the repo.
- Service worker also makes the app open offline.
- Interim (no code): two Android alarms that open the app.

### P6 — Journal assistant on the desktop (Opus, medium)
- No paid API. Claude on the owner's desktop (Claude Code / desktop app on the
  owner's plan) reads an exported range or the OneDrive file and writes a summary
  or insights. Results stay local or go back as a note the owner reviews.
- Optional later: a scheduled weekly run (needs the desktop on).

### P7 — Security hardening (Opus, high) — LAST
Same standard as Finanzas P0:
1. Re-verify owner-only RLS on every Anchor table and storage; an anonymous
   request must return nothing (incl. delete/truncate paths).
2. Supabase key in code: confirm only the anon/publishable key is present
   (public by design with RLS), nothing else; remove dead sync-key code.
3. Public repo + Pages: decide keep public (Finanzas chose this) vs private +
   another host. Review git history for personal data; the author email appears
   in some commits. Consider squashing as Finanzas did (0 forks, 0 PRs today).
4. Shared origin with Finanzas (`gen465.github.io`): both apps can read each
   other's localStorage, incl. the auth session. Owner accepts sharing; document
   it, and add a Content-Security-Policy to both.
5. Note for the record: before 2026-11-30 `anchor_data` was readable/writable by
   anyone holding the public key; the only secret was the sync key.
Exit: anonymous access refused everywhere; repo/hosting decision recorded.

## Model guidance

| Work | Model / effort |
|---|---|
| Auth, sync/merge model, schema migrations, push/Edge Functions, security | Opus, high |
| Flow and stats design, assistant design | Opus, medium |
| UI building, bug fixes, export, well-specified builds | Sonnet, medium |
| Clicking buttons (Supabase dashboard, GitHub settings, Android alarms) | No model |

One phase (or one sub-task) per session; start fresh sessions instead of one long chat.

## Open questions

- P4: what motivates the owner (decide together; try candidates for a week or two).
- P2: exact core reflection questions and the rotating pool.
- P2: content of the morning view beyond "today's commitments + last night's note".
- P5: reminder times (morning / evening).
- P2: Web Speech API sends audio to the browser's speech service. OK, or keyboard mic only?
- P7: keep the repo public, or move to private hosting?
- Later: configurable daily trackers (eating well, etc.)?

## Status

| Phase | State | Notes |
|---|---|---|
| Assessment + plan | done (2026-11-30) | Read-only review; owner Q&A; this file and CLAUDE.md |
| Design skills installed | done (2026-11-30) | `.claude/skills/` copied from finanzas-app (same pinned commits); see `.claude/skills/SOURCES.md` |
| P0 | done, merged to `main` (2026-11-30) | Backup/restore in Setup; bugs 1–5 fixed (sort order, push-before-pull, forced Running/Gym/Social targets removed with existing values kept, 1 s debounced push, save-as-you-type with "saved" indicator); day-boundary setting (default 04:00, key `anchor_dayBoundary`); eating-well tracker hidden (data kept, flag `SHOW_EATING_WELL`); calm "Sync paused — sign-in coming" message. Browser-tested with synthetic data. Owner waived the phone backup. Food-notes field kept |
| P1 | built on branch `claude/confident-albattani-1sck3u` (2026-11-30), **waiting for the owner's phone/desktop check and OK to merge** | Design `docs/p1-design.md` (approved; §9 = changes while building). Sign-in: supabase-js 2.119.0 + SRI, passkey + email code, own session key `anchor_auth`, never blocks the app. Sync: table `anchor_records` (one row per `YYYY-MM-DD` day + `config`), field-level merge in `anchor_push()` (newer wins, replaced text kept under "Earlier versions", no deletes). Migration `supabase/migrations/20261201100000_anchor_p1_records.sql` **applied** (additive). Local day keys migrated to zero-padded with a raw copy in `anchor_backup_preP1`. Sync-key UI removed. Tests: `tests/db/run.sh` (24), `node tests/sync-e2e.js` (79), rolled-back role checks on the real DB. **Owner: sign in on the phone first, then desktop; then confirm before `anchor_data` is retired (rename first, drop later).** |
| P2 | not started | |
| P3 | not started | |
| P4 | not started | |
| P5 | not started | |
| P6 | not started | |
| P7 | not started | |
