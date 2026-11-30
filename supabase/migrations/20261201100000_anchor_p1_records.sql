-- Anchor P1: per-day records with field-level merge (sign-in + sync).
-- Creates only new anchor_* objects. Does not touch Finanzas tables, policies
-- or private.* (it only calls private.is_owner(), set up by Finanzas P0).
-- Idempotent: safe to run twice.

-- One row per day ('YYYY-MM-DD', zero-padded so text order = date order)
-- plus one row with key 'config'.
--   fields: {"<field>": {"v": value|null, "t": "<client ISO time>", "d": "<device id>"}}
--           v = null is a deletion (tombstone); rows are never deleted.
--   kept:   older versions of text/objects that a concurrent edit replaced,
--           [{"f", "v", "t", "d", "at"}]. Never dropped.
--   updated_at: server clock, set on every change; the clients' pull cursor.
create table if not exists public.anchor_records (
  key        text primary key
             check (key = 'config' or key ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$'),
  fields     jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  kept       jsonb not null default '[]'::jsonb check (jsonb_typeof(kept) = 'array'),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists anchor_records_updated_at_idx on public.anchor_records (updated_at);

-- Owner-only. Reads go through RLS; writes only through anchor_push() below,
-- so every write is merged and nothing can be deleted through the API.
alter table public.anchor_records enable row level security;
drop policy if exists owner_all on public.anchor_records;
create policy owner_all on public.anchor_records for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
revoke all on public.anchor_records from public, anon, authenticated;
grant select on public.anchor_records to authenticated;

-- anchor_push(records): merge a batch of changed fields, field by field.
--   records = [{"key": "2026-11-30", "fields": {"check:a1": {"v": true, "t": "...", "d": "dev1", "b": "..."}}}]
--   b (optional) = the server stamp the device last saw for that field, i.e.
--   what the edit was based on.
-- Rule: the newer t wins (tie: higher d). If the two values come from
-- different devices and the edit was not based on the current server value
-- (b differs), the losing text/object is appended to kept (deduplicated).
-- Returns the merged rows: [{"key", "fields", "kept", "updated_at"}].
create or replace function public.anchor_push(p_records jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec      jsonb;
  k        text;
  inc      jsonb;
  f        text;
  iv       jsonb;
  cv       jsonb;
  winner   jsonb;
  loser    jsonb;
  cur_f    jsonb;
  cur_k    jsonb;
  old_f    jsonb;
  old_k    jsonb;
  ts       timestamptz;
  max_t    text;
  result   jsonb := '[]'::jsonb;
begin
  if not (select private.is_owner()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_records) is distinct from 'array' then
    raise exception 'records must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_records) > 400 then
    raise exception 'too many records in one push' using errcode = '22023';
  end if;

  -- a device clock far in the future must not win forever
  max_t := to_char((now() at time zone 'utc') + interval '10 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  for rec in select value from jsonb_array_elements(p_records) loop
    k := rec->>'key';
    if k is null or not (k = 'config' or k ~ '^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$') then
      raise exception 'bad record key: %', coalesce(k, '(none)') using errcode = '22023';
    end if;
    inc := rec->'fields';
    if jsonb_typeof(inc) is distinct from 'object' then
      raise exception 'fields must be an object (%)', k using errcode = '22023';
    end if;

    insert into public.anchor_records (key) values (k) on conflict (key) do nothing;
    select r.fields, r.kept into cur_f, cur_k from public.anchor_records r where r.key = k for update;
    old_f := cur_f; old_k := cur_k;

    for f, iv in select e.key, e.value from jsonb_each(inc) e loop
      if length(f) > 200
         or jsonb_typeof(iv) is distinct from 'object' or not (iv ? 'v')
         or jsonb_typeof(iv->'t') is distinct from 'string' or jsonb_typeof(iv->'d') is distinct from 'string'
         or length(iv->>'d') > 64 or (iv->>'t') !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$' then
        raise exception 'bad field % in %', f, k using errcode = '22023';
      end if;
      if (iv->>'t') collate "C" > max_t collate "C" then
        iv := jsonb_set(iv, '{t}', to_jsonb(max_t));
      end if;
      cv := cur_f->f;
      iv := jsonb_build_object('v', iv->'v', 't', iv->'t', 'd', iv->'d');   -- drop b and anything else

      if cv is null then
        cur_f := cur_f || jsonb_build_object(f, iv);
        continue;
      end if;
      if cv = iv then
        continue;                                    -- already have it (idempotent)
      end if;

      if (iv->>'t') collate "C" > (cv->>'t') collate "C"
         or ((iv->>'t') = (cv->>'t') and (iv->>'d') collate "C" > (cv->>'d') collate "C") then
        winner := iv; loser := cv;
      else
        winner := cv; loser := iv;
      end if;

      if (cv->>'d') is distinct from (iv->>'d')
         and (inc->f->>'b') is distinct from (cv->>'t')
         and jsonb_typeof(loser->'v') in ('string', 'object')
         and loser->'v' <> '""'::jsonb
         and loser->'v' is distinct from winner->'v'
         and not exists (select 1 from jsonb_array_elements(cur_k) x where x->>'f' = f and x->'v' = loser->'v') then
        cur_k := cur_k || jsonb_build_array(jsonb_build_object(
                   'f', f, 'v', loser->'v', 't', loser->'t', 'd', loser->'d', 'at', now()));
      end if;

      cur_f := cur_f || jsonb_build_object(f, winner);
    end loop;

    if cur_f is distinct from old_f or cur_k is distinct from old_k then
      update public.anchor_records r set fields = cur_f, kept = cur_k, updated_at = now()
       where r.key = k returning r.updated_at into ts;
    else
      select r.updated_at into ts from public.anchor_records r where r.key = k;
    end if;

    result := result || jsonb_build_array(jsonb_build_object(
                'key', k, 'fields', cur_f, 'kept', cur_k, 'updated_at', ts));
  end loop;

  return result;
end $$;

revoke all on function public.anchor_push(jsonb) from public, anon;
grant execute on function public.anchor_push(jsonb) to authenticated;
