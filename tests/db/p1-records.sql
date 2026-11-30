\set ON_ERROR_STOP 1
\o /dev/null
-- Checks for anchor_records / anchor_push. Synthetic data, local only.
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
insert into private.owner (user_id) values ('00000000-0000-0000-0000-00000000000a');

create function pg_temp.f(k text, f text) returns jsonb language sql as $$ select fields->f from public.anchor_records where key = k $$;
create function pg_temp.kept(k text) returns jsonb language sql as $$ select kept from public.anchor_records where key = k $$;
create function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin if c then raise notice 'ok: %', msg; else raise exception 'FAIL: %', msg; end if; end $$;
grant execute on all functions in schema pg_temp to anon, authenticated;

set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';

-- T1 new day, two fields
select public.anchor_push('[{"key":"2020-01-05","fields":{
  "check:a1":{"v":true,"t":"2020-01-05T08:00:00.000Z","d":"phone"},
  "journal:wentWell":{"v":"synthetic A","t":"2020-01-05T21:00:00.000Z","d":"phone"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-05','check:a1')->'v' = 'true' and pg_temp.f('2020-01-05','journal:wentWell')->>'v' = 'synthetic A', 'T1 new record stored');

-- T2 other device, based on the current value (b = server t), newer: wins, nothing kept
select public.anchor_push('[{"key":"2020-01-05","fields":{
  "journal:wentWell":{"v":"synthetic A edited","t":"2020-01-05T22:00:00.000Z","d":"desk","b":"2020-01-05T21:00:00.000Z"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-05','journal:wentWell')->>'v' = 'synthetic A edited' and pg_temp.kept('2020-01-05') = '[]', 'T2 sequential edit from another device wins, nothing kept');

-- T3 concurrent older edit (b null) from phone: loses, its text is kept
select public.anchor_push('[{"key":"2020-01-05","fields":{
  "journal:wentWell":{"v":"synthetic offline B","t":"2020-01-05T21:30:00.000Z","d":"phone"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-05','journal:wentWell')->>'v' = 'synthetic A edited'
  and jsonb_array_length(pg_temp.kept('2020-01-05')) = 1 and pg_temp.kept('2020-01-05')->0->>'v' = 'synthetic offline B', 'T3 older concurrent text loses and is kept');

-- T4 same push again: idempotent, kept not duplicated, updated_at unchanged
create temp table t4 as select updated_at from public.anchor_records where key = '2020-01-05';
select public.anchor_push('[{"key":"2020-01-05","fields":{
  "journal:wentWell":{"v":"synthetic offline B","t":"2020-01-05T21:30:00.000Z","d":"phone"}}}]');
select pg_temp.ok(jsonb_array_length(pg_temp.kept('2020-01-05')) = 1
  and (select updated_at from public.anchor_records where key = '2020-01-05') = (select updated_at from t4), 'T4 repeated push: no change, kept deduplicated');

-- T5 concurrent newer edit from phone: wins, the replaced desk text is kept
select public.anchor_push('[{"key":"2020-01-05","fields":{
  "journal:wentWell":{"v":"synthetic C","t":"2020-01-05T23:00:00.000Z","d":"phone","b":"2020-01-05T21:00:00.000Z"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-05','journal:wentWell')->>'v' = 'synthetic C'
  and pg_temp.kept('2020-01-05') @> '[{"v":"synthetic A edited","d":"desk"}]', 'T5 newer concurrent text wins, replaced text kept');

-- T6 same device sequential edits (stale b): no kept spam
select public.anchor_push('[{"key":"2020-01-05","fields":{
  "journal:wentWell":{"v":"synthetic C2","t":"2020-01-05T23:01:00.000Z","d":"phone","b":"2020-01-05T21:00:00.000Z"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-05','journal:wentWell')->>'v' = 'synthetic C2' and jsonb_array_length(pg_temp.kept('2020-01-05')) = 2, 'T6 same-device edit replaces without keeping');

-- T7 different fields from two devices both survive; untick (false) newer wins; booleans never kept
select public.anchor_push('[{"key":"2020-01-05","fields":{"plan:a2":{"v":"synthetic plan","t":"2020-01-05T07:00:00.000Z","d":"desk"},
  "check:a1":{"v":false,"t":"2020-01-05T09:00:00.000Z","d":"desk"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-05','plan:a2')->>'v' = 'synthetic plan' and pg_temp.f('2020-01-05','check:a1')->'v' = 'false'
  and pg_temp.f('2020-01-05','journal:wentWell')->>'v' = 'synthetic C2' and jsonb_array_length(pg_temp.kept('2020-01-05')) = 2, 'T7 field-level merge; untick wins; no boolean kept');

-- T8 deletion is a tombstone (v null); row stays
select public.anchor_push('[{"key":"2020-01-05","fields":{"plan:a2":{"v":null,"t":"2020-01-05T10:00:00.000Z","d":"desk"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-05','plan:a2') ? 'v' and pg_temp.f('2020-01-05','plan:a2')->'v' = 'null', 'T8 delete is a tombstone');

-- T9 a stamp far in the future is clamped to now + 10 min
select public.anchor_push('[{"key":"config","fields":{"startDate":{"v":"2020-01-01","t":"2099-01-01T00:00:00.000Z","d":"phone"}}}]');
select pg_temp.ok((pg_temp.f('config','startDate')->>'t') < '2099', 'T9 future stamp clamped');

-- T10 tie on t: higher device id wins, other text kept
select public.anchor_push('[{"key":"2020-01-06","fields":{"alignment":{"v":"synthetic x","t":"2000-01-02T00:00:00.000Z","d":"aaa"}}}]');
select public.anchor_push('[{"key":"2020-01-06","fields":{"alignment":{"v":"synthetic y","t":"2000-01-02T00:00:00.000Z","d":"bbb"}}}]');
select pg_temp.ok(pg_temp.f('2020-01-06','alignment')->>'v' = 'synthetic y' and pg_temp.kept('2020-01-06') @> '[{"v":"synthetic x"}]', 'T10 tie broken by device id, loser kept');

-- T11 bad input refused
do $$ begin
  begin perform public.anchor_push('[{"key":"2020-1-5","fields":{}}]'); raise exception 'T11a FAIL';
  exception when invalid_parameter_value then raise notice 'ok: T11a unpadded key refused'; end;
  begin perform public.anchor_push('[{"key":"2020-01-05","fields":{"x":{"v":1,"t":"yesterday","d":"p"}}}]'); raise exception 'T11b FAIL';
  exception when invalid_parameter_value then raise notice 'ok: T11b bad stamp refused'; end;
  begin perform public.anchor_push('{"key":"config"}'); raise exception 'T11c FAIL';
  exception when invalid_parameter_value then raise notice 'ok: T11c non-array refused'; end;
end $$;

-- T12 the owner can read but not write directly (writes only through anchor_push)
select pg_temp.ok((select count(*) from public.anchor_records) = 3, 'T12a owner reads 3 records');
do $$ begin
  begin insert into public.anchor_records (key) values ('2020-02-01'); raise exception 'T12b FAIL';
  exception when insufficient_privilege then raise notice 'ok: T12b direct insert refused'; end;
  begin update public.anchor_records set fields = '{}'; raise exception 'T12c FAIL';
  exception when insufficient_privilege then raise notice 'ok: T12c direct update refused'; end;
  begin delete from public.anchor_records; raise exception 'T12d FAIL';
  exception when insufficient_privilege then raise notice 'ok: T12d delete refused'; end;
end $$;

-- T13 a signed-in user who is not the owner gets nothing
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.ok((select count(*) from public.anchor_records) = 0, 'T13a non-owner reads nothing');
do $$ begin
  begin perform public.anchor_push('[{"key":"2020-01-05","fields":{"check:a1":{"v":true,"t":"2020-01-05T23:59:00.000Z","d":"x"}}}]'); raise exception 'T13b FAIL';
  exception when insufficient_privilege then raise notice 'ok: T13b non-owner push refused'; end;
end $$;

-- T14 anonymous: no read, no write, no push
reset role; set role anon; set request.jwt.claim.sub = '';
do $$ begin
  begin perform 1 from public.anchor_records; raise exception 'T14a FAIL';
  exception when insufficient_privilege then raise notice 'ok: T14a anon select refused'; end;
  begin insert into public.anchor_records (key) values ('2020-02-01'); raise exception 'T14b FAIL';
  exception when insufficient_privilege then raise notice 'ok: T14b anon insert refused'; end;
  begin delete from public.anchor_records; raise exception 'T14c FAIL';
  exception when insufficient_privilege then raise notice 'ok: T14c anon delete refused'; end;
  begin perform public.anchor_push('[]'); raise exception 'T14d FAIL';
  exception when insufficient_privilege then raise notice 'ok: T14d anon push refused'; end;
end $$;
reset role;
select pg_temp.ok((select count(*) from public.anchor_records) = 3, 'T15 still 3 records, nothing deleted');
