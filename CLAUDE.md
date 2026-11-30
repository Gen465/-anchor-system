# Anchor System — instructions for Claude

Personal daily-structure and journal PWA for one owner. Read `PLAN.md` first: it
holds every decision, the phases and the current status. Update its **Status**
table before you finish.

## Privacy rules (non-negotiable)

- The repo is **public**. Never commit, print or log journal text, notes, plans,
  tasks, quick captures, check-off history, or health/personal details. Test
  fixtures are synthetic.
- Never print or log Supabase keys, tokens or the sync key. Don't add new
  secrets to the repo (VAPID keys etc. go into Supabase secrets).
- When inspecting the database, read **metadata only** (counts, dates, sizes,
  key names), never row contents, unless the owner explicitly asks.
- Exports and backups the owner shares are read for structure only and are not
  copied into the repo.
- Describe the owner's needs in general terms in docs and commits; no personal
  circumstances.

## Architecture

- `index.html`: the whole app (vanilla JS, no build, no dependencies yet).
  Supabase via REST/supabase-js. `manifest.json` + `icon.svg` for the PWA.
- Hosted on GitHub Pages from `main`. Pushing to `main` deploys to the owner's
  phone, so **only merge to `main` with the owner's OK**.
- Data: localStorage is the offline cache (keys listed in PLAN.md). From P1,
  Supabase is the store, with per-day records merged by `updated_at`, not
  whole-blob overwrite.
- **Supabase project is shared with Finanzas** (eu-west-1, free tier; it pauses
  after inactivity, and "Failed to fetch" usually means paused). Owner-only RLS via
  `private.is_owner()`, set up by Finanzas P0. Anchor's migrations live in
  `supabase/migrations/` in this repo. **Never alter Finanzas tables,
  policies or `private.*`.**
- Same origin as Finanzas (`gen465.github.io`): shared localStorage and passkey
  RP ID. Don't use localStorage keys Finanzas uses (`finanzas-auth`,
  `invest_*`, `nw_*`, `rw_*`); prefix new keys with `anchor_`.
- Sign-in (from P1): same as Finanzas: supabase-js 2.119.0 pinned with SRI,
  native passkey + email code, `shouldCreateUser:false`.

## Conventions

- Day keys: today `YYYY-M-D` (legacy); from P1, `YYYY-MM-DD`. Never sort day
  keys as strings unless zero-padded. "Today" respects the day-boundary hour
  setting (default 04:00).
- Tone: calm and encouraging. No red "missed" states, no failure or streak-loss
  language; missing days don't count against anything. Everything optional and
  skippable; fewest taps possible.
- Phone-first (Android Chrome, installed PWA) for daily use; desktop for reading,
  history and export. No iOS-specific work.
- Save as you type (debounced); never lose text on app close.
- Any migration of stored data is idempotent, keeps a backup path, and never
  deletes owner data silently.
- UI language: English. Light theme first.
- No paid APIs. Speech-to-text uses the browser's Web Speech API; AI help runs
  through Claude on the owner's desktop.

## Skills in this repo

- `impeccable`: app UI, existing screens (Operate mode). Text-only install: its
  engine and hooks are intentionally absent.
- `apple-design`: motion, gestures, materials, typography.
- `hallmark`: new screens only (e.g. the wind-down flow); use on existing
  screens only when the owner names it.
- Do not install hooks, engines or extra packages for these skills without the
  owner's approval. Provenance: `.claude/skills/SOURCES.md`.

## Working style

- One phase or sub-task per session. Opus/high for auth, sync, schema, push and
  security; Opus/medium for flow and stats design; Sonnet/medium for UI and
  well-specified builds.
- Work on a branch; don't push to `main` without the owner's OK.
- Test in a real browser (Playwright is available) with synthetic data before
  asking to merge.
