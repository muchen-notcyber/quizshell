-- NOT EXECUTED HERE. For a disposable local Supabase/PostgreSQL test database
-- named quizshell_sync_test_*. Requires the base schema and delta proposal.
-- Never run against a production project. Every synthetic row is rolled back.
begin;
do $$ begin
  if current_database() !~ '^quizshell_sync_test_[a-z0-9_]+$' or
     (inet_server_addr() is not null and inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet)) then
    raise exception 'Requires a disposable loopback quizshell_sync_test_* database';
  end if;
end $$;
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000001','one@synthetic.invalid'),
 ('00000000-0000-4000-8000-000000000002','two@synthetic.invalid');
insert into public.study_records(user_id,revision,payload) values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010',
 '{"version":2,"banks":{"b":{"answers":{"q":{"selected":"A"}},"notes":{},"learning":{"deleted":{"retired":1}}}},"vocabByBank":{"b":[]}}');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
do $$ declare n integer; r uuid; begin
  select count(*) into n from public.quizshell_apply_delta_v1(
    '00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000011',
    '[{"p":["banks","b","answers","q","selected"],"v":"B"},{"p":["banks","b","notes","中文/键~"],"v":{"text":"synthetic 🙂","updatedAt":2}},{"p":["vocabByBank","b"],"v":[{"word":"synthetic"}]},{"p":["extra"],"v":null}]');
  if n <> 1 or (select payload#>>'{banks,b,answers,q,selected}' from public.study_records) <> 'B' or
     (select payload#>>'{banks,b,learning,deleted,retired}' from public.study_records) <> '1' or
     not (select payload ? 'extra' and payload->'extra' = 'null'::jsonb from public.study_records) then
    raise exception 'Lossless patch failed';
  end if;
  select count(*) into n from public.quizshell_apply_delta_v1(
    '00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000011',
    '[{"p":["banks"],"v":{}}]');
  if n <> 0 then raise exception 'Stale/replayed CAS accepted'; end if;
  begin
    perform * from public.quizshell_apply_delta_v1(
      '00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000012',
      '[{"p":["banks","b","answers","q","selected"],"v":"C"},{"p":["banks","b","missing","q"],"v":1}]');
    raise exception 'Missing parent accepted';
  exception when invalid_parameter_value then null; end;
  if (select payload#>>'{banks,b,answers,q,selected}' from public.study_records) <> 'B' then raise exception 'Partial patch committed'; end if;
  begin
    perform * from public.quizshell_apply_delta_v1(
      '00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000012',
      '[{"p":["__proto__"],"v":1}]');
    raise exception 'Unsafe path accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform * from public.quizshell_apply_delta_v1(
      '00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000012',
      '[{"p":["banks"],"v":{}} , {"p":["extra"],"d":false}]');
    raise exception 'Invalid deletion accepted';
  exception when invalid_parameter_value then null; end;
end $$;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
do $$ declare n integer; begin
  if exists(select 1 from public.study_records) then raise exception 'RLS read leaked'; end if;
  select count(*) into n from public.quizshell_apply_delta_v1(
    '00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000012',
    '[{"p":["banks"],"v":{}}]');
  if n <> 0 then raise exception 'Cross-user patch accepted'; end if;
end $$;
reset role;
do $$ begin
  if (select payload#>>'{banks,b,answers,q,selected}' from public.study_records
      where user_id='00000000-0000-4000-8000-000000000001') <> 'B' then raise exception 'Cross-user mutation'; end if;
  if has_function_privilege('anon','public.quizshell_apply_delta_v1(uuid,uuid,jsonb)','execute') then raise exception 'Anonymous RPC grant'; end if;
end $$;
rollback;
