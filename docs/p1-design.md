# P1 design — sign-in and sync

Status: **approved 2026-11-30, built** on branch `claude/confident-albattani-1sck3u`;
migration applied to the project (additive). Section 9 lists what changed while building.

## 1. What is there now (metadata only, read 2026-11-30)

| Item | Finding |
|---|---|
| Project | shared with Finanzas, eu-west-1, Postgres 17, healthy |
| `public.anchor_data` | 1 row, 2.2 KB, last updated 2026-09-15. Columns `id text, data jsonb, updated_at`. Top-level keys: `alignment, anchors, done_notes, journal, notes, scorecard, skipped, startDate, tasks` |
| RLS on `anchor_data` | policy `owner_all`, role `authenticated`, `using/with check (select private.is_owner())`. Grants: `authenticated` only (S/I/U/D); `anon` has none |
| `private.is_owner()` | `security definer`, `search_path ''`, checks `private.owner` against `auth.uid()`. `authenticated` may execute it |
| Default privileges (tables made by `postgres` in `public`) | `anon`/`authenticated` get **no** read/write by default → new tables need explicit grants to `authenticated` |
| Auth | 1 user, 1 identity, 1 passkey credential registered (native passkeys are on) |
| Migrations | 5, all Finanzas (`p0_owner_rls` … `p2_inbox_recon`). None from Anchor yet |

Side note, not ours to change: the advisor flags `private.owner` as having RLS
off. The `private` schema is not exposed through the API, so the anon key can't
reach it; it belongs to Finanzas, so I leave it alone.

## 2. Sign-in

- **supabase-js 2.119.0** from jsDelivr, pinned with an SRI hash (computed at
  build time from the exact file), `crossorigin="anonymous"`.
- **Passkey first** (one tap; same RP ID `gen465.github.io`, so the passkey
  already registered for Finanzas works), **email one-time code** as the
  fallback, `shouldCreateUser: false`. Same calls as Finanzas.
- **Session: separate key `anchor_auth` (recommended)**, not Finanzas's
  `finanzas-auth`. Cost: one passkey tap once per device; the session then stays
  signed in (refresh token). Benefits: signing out of one app doesn't sign out
  the other; the two apps never race to refresh the same token; a bug in one
  can't break the other's session. Security is the same either way, because
  both apps share the origin. (Sharing is possible if you prefer: one line
  changes, `storageKey: 'finanzas-auth'`.)
- **Sign-in never blocks the app.** Anchor opens straight into Today and works
  offline as now. When signed out, a calm line says "Not signed in — entries
  stay on this device" with a **Sign in** button; the sign-in sheet also opens
  once on the first launch after the update. Setup gets **Sign out**.
- The sync-key field and the old `anchor_data` push/pull are removed. The old
  `syncKey` value is left in localStorage untouched (ignored).

## 3. Schema (one new table, one function)

Migration `supabase/migrations/<ts>_anchor_p1_records.sql`, applied with
`apply_migration`. It touches only new Anchor objects.

```sql
create table public.anchor_records (
  key        text primary key
             check (key = 'config' or key ~ '^\d{4}-\d{2}-\d{2}$'),  -- 'config' or zero-padded day
  fields     jsonb not null default '{}',  -- {"<field>": {"v": value|null, "t": "<client ISO time>", "d": "<device id>"}}
  kept       jsonb not null default '[]',  -- older versions of text replaced by a concurrent edit (never dropped)
  updated_at timestamptz not null default now(),  -- server clock; the pull cursor
  created_at timestamptz not null default now()
);
create index on public.anchor_records (updated_at);
alter table public.anchor_records enable row level security;
create policy owner_all on public.anchor_records for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
revoke all on public.anchor_records from anon, public;
grant select, insert, update on public.anchor_records to authenticated;   -- no delete

-- anchor_push(records jsonb) : [{key, fields:{f:{v,t,d,base}}}] -> merged rows
--   security invoker (RLS applies) + explicit is_owner() check;
--   execute revoked from public/anon, granted to authenticated.
```

**Why one table with text keys:** zero-padded `YYYY-MM-DD` sorts correctly as
text, so date ranges (`key between '2026-11-01' and '2026-11-30'`) work for
desktop reading/export; one table means one policy, one pull query and one merge
function. The single `config` row sits in the same table.

**Merge rule (field level, done on the server in `anchor_push`):**
- Each field carries the client time `t` of its last edit and the device id `d`.
  The newer `t` wins (tie → higher device id), so different fields edited on two
  offline devices both survive, and the same field keeps the latest edit.
- A deletion is a field with `v: null` (a tombstone), never a removed row.
- **Nothing is lost:** when a push replaces a non-empty text that the pushing
  device had not seen (its `base` stamp differs from the server's), the
  replaced text goes into `kept` with its time and device. Same if the incoming
  text loses. Setup shows "N earlier versions kept" with a way to read them, and
  the backup download includes them.
- `updated_at` is set by a trigger to `now()` on every write. Clients pull
  `updated_at > cursor − 2 min` (overlap makes it safe against late commits; the
  merge is idempotent).
- No DELETE grant: the app can't delete records at all.

**Field names**

| Record | Field | Value | From today's local key |
|---|---|---|---|
| day | `check:<anchorId>` | true/false | `scorecard[day][id]` |
| day | `plan:<anchorId>` | text | `notes[day][id]` |
| day | `did:<anchorId>` | text | `done_notes[day][id]` |
| day | `task:<anchorId>:<taskId>` | `{text, done}` | `tasks[id][]` with `createdAt` = day |
| day | `skipped` | true | `skipped[day]` |
| day | `journal:<name>` | text / number / bool | `journal[day].wentWell, obstacle, mindDump, letGo, foodNote, ateWell` |
| day | `alignment` | text | `alignment[day]` |
| day | `capture:<id>` | `{at, text}` | new (quick capture, used in P2) |
| config | `anchor:<id>` | block object (`deletedAt` zero-padded) | `anchors[]` |
| config | `startDate`, `dayBoundary` | `YYYY-MM-DD`, `HH:MM` | `startDate`, `anchor_dayBoundary` |

Device-only (never synced): `notified`, `notifDay`, the OneDrive file handle,
the sync queue/cursor, the auth session.

Two small behaviour changes that sync needs:
- Deleted blocks are no longer purged after 30 days (they stay as `deletedAt`
  tombstones). Otherwise one device would purge what another still shows, and
  old stats would change (also fixes known bug 8).
- Past days' unfinished tasks stay in the cloud record but are hidden, as now
  (nothing is deleted from storage).

## 4. Client sync model

- localStorage stays the offline cache. New keys (all `anchor_`-prefixed):
  `anchor_store` (records + field stamps), `anchor_queue` (dirty fields not yet
  pushed), `anchor_cursor`, `anchor_device` (random id), `anchor_auth` (session).
- The rest of the app keeps its in-memory objects (`scorecard`, `journal`, …),
  rebuilt from `anchor_store`. Every existing save path already ends in
  `schedulePush()`; there the app diffs the objects against the store, stamps
  only the changed fields and queues them. So the screens don't need rewriting
  in P1.
- Push: debounced 1 s, one `anchor_push` call per batch, flushed on
  `visibilitychange`/`pagehide`. Pull: on open, on return to the app, on
  `online`, and after each push. Offline → queue grows; next time online it
  drains. The queue survives app close.
- Status line in Setup: "Synced 2 min ago" / "Offline — will sync later" /
  "Not signed in". Calm wording, no red.

## 5. Local key migration (`YYYY-M-D` → `YYYY-MM-DD`)

- Runs once at startup, idempotent (a key already padded is left as is).
- Before it changes anything it stores a raw copy of the 9 data keys in
  `anchor_backup_preP1` (only if that key doesn't exist yet). **Download
  backup** keeps working and **Restore** accepts old and new formats.
- If a day exists in both forms (shouldn't happen, but), the two are merged
  field by field; a differing text is kept, not dropped.
- Also pads `anchors[].deletedAt` and `tasks[].createdAt`.
- `dayKey()` returns the padded form from then on; `parseDayKey()` reads both.

## 6. First sign-in on each device (merge, nothing lost)

1. Pull everything from `anchor_records`.
2. Import this device's local data as fields stamped as **legacy**: journal
   fields use the day's `savedAt` when present, everything else a fixed old
   stamp (2000-01-01). Only non-empty/true values are imported, so "unticked" on
   one device can't wipe a tick on another.
3. Also import the old cloud row from `anchor_data` once (stamped with its
   2026-09-15 `updated_at`); read-only, the row is not changed.
4. Push the merged result. Any text that loses goes into `kept`.
5. Anything edited after P1 has a real timestamp, so it always beats legacy
   imports.
6. A marker `anchor_imported` stops the import repeating on that device.

## 7. Tests (Stage 3, synthetic data only)

I can't sign in as you (and shouldn't), so testing is split in three, none of
which writes to your real data:

- **Browser (Playwright):** two browser contexts as "phone" and "desktop", the
  real `index.html`, with the Supabase endpoints answered by a small local fake
  that runs the same merge rule. Checks: offline edits on both → merge; same
  field on both → newer wins, the other in `kept`; first sign-in with legacy
  data on both devices plus a legacy cloud row → nothing lost; app close
  mid-typing → nothing lost; old day keys migrated, backup copy present.
- **Real database, rolled back:** the real `anchor_push` and RLS exercised
  inside `begin … rollback` transactions (as `authenticated` with your user id,
  and as a non-owner id), so nothing is persisted.
- **Real API, anonymous:** with the public anon key, `select`, `insert`,
  `update`, `delete` on `anchor_records` and `rpc/anchor_push` return nothing or
  are refused.

Then you do the real end-to-end check on your phone and desktop.

## 8. Retiring `anchor_data`

Not in P1. After you confirm sync works, a later migration renames it to
`anchor_data_retired` (no drop) and a later one drops it, each with your OK.

## 9. Changes made while building (2026-11-30)

- **Session:** separate key `anchor_auth` (owner chose it). The sign-in sheet
  opens once on the first launch after the update; "Not now" closes it and it
  is always reachable from Setup → Sync.
- **Writes only through `anchor_push`:** it is `security definer` (checks
  `private.is_owner()` first, `search_path ''`), and `authenticated` gets
  `select` only on `anchor_records`, so the app can't write around the merge
  and nothing can delete. The Supabase advisor flags "signed-in users can
  execute a SECURITY DEFINER function": intended, the function is the only
  write path and refuses non-owners. Future stamps are clamped to now + 10 min.
- **Block list and settings at first sign-in travel as a whole**, not field by
  field: the list from the most recently used device wins (its activity time
  is the newest journal `savedAt` or day with data); blocks it doesn't have
  are cleared and the server keeps them under Earlier versions; a list that
  loses is stored whole as `legacy:<device>` (also shown under Earlier
  versions). Field-by-field union would have brought back blocks deleted on
  another device. A device without any day data never pushes its blocks (the
  built-in examples stay local until the real list arrives). After P1, block
  edits merge per block as designed.
- **Legacy stamps:** journal fields use the day's `savedAt`; other day fields
  use noon UTC of that day; the old cloud row is capped at its `updated_at`.
- **Comparison ignores JSON key order** (Postgres `jsonb` reorders keys) and
  each block keeps its `pos`, so a pull never looks like an edit.
- **Restore from backup** now adds the backup on top (per day/field) instead of
  replacing; with sync, the backup's values win and replaced texts are kept.
  Download backup also includes `anchor_store` and `anchor_backup_preP1`.
- **Deleted blocks are no longer purged** after 30 days (known bug 8).

### Tests run

- `tests/db/run.sh`: migration applied twice on a throwaway local Postgres,
  24 checks (merge rules, kept, tombstones, clamping, bad input, owner can't
  write directly or delete, non-owner and anon refused).
- `node tests/sync-e2e.js`: 79 checks, two browser contexts plus a third fresh
  device, real supabase-js 2.119.0 against `tests/fake-supabase.js`.
- Real database, in a transaction that is rolled back: anon select / insert /
  delete / push and `anchor_data` refused; signed-in non-owner reads 0 rows and
  can't push; owner merge works (newer wins, other kept); owner delete refused.
  The table was empty afterwards. (HTTP calls to the project from the build
  container are blocked by its network policy, so the API itself was checked
  through the same database roles PostgREST uses.)
