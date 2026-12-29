-- Capacity-oriented 8/1 alternative to quizshell_parts.sql. Use only ONE.
-- Rollback with quizshell_parts_rollback.sql before switching layouts.
-- Offline proposal, PG17. Requires exactly quizshell_web.sql, without optional v1 RPC.
-- One atomic cutover during drained maintenance. Never apply automatically.
begin;
set local lock_timeout='5s';
lock table public.study_records in access exclusive mode;
create schema qs_parts;
revoke all on schema qs_parts from public,anon,authenticated;
grant usage on schema qs_parts to authenticated;
alter table public.study_records set schema qs_parts;
alter table qs_parts.study_records rename to heads;
revoke insert,update(payload,revision) on qs_parts.heads from authenticated;
alter table qs_parts.heads add column logical_bytes integer not null default 0
  check(logical_bytes between 0 and 16777216);

create table qs_parts.parts (
  owner_id uuid references qs_parts.heads(user_id) on delete cascade,
  route text[], slot smallint, body jsonb not null,
  primary key(owner_id,route,slot)
) with (fillfactor=95,toast_tuple_target=1024);
alter table qs_parts.parts enable row level security;
create policy own_parts on qs_parts.parts for select to authenticated
  using(owner_id=(select auth.uid()));
revoke all on qs_parts.parts from public,anon,authenticated;
grant select on qs_parts.parts to authenticated;

-- Stable partition function. JSON keys are retained, hash collisions share a bucket.
create function qs_parts.bucket(p text[], k text) returns smallint
language sql immutable set search_path='' as $$
  select (get_byte(decode(md5(k),'hex'),0) %
    case when p[4]='history' then 8
         when p[1]='banks' and cardinality(p)>=3 then 1
         when p[1] in ('vocabByBank','bankRefs') then 256
         when cardinality(p)=0 and k not in ('exportedAt','transfer','settings','banks','dailyStats','examConfig','examPlanConfig') then 256
         when cardinality(p)=2 and k in ('examHistory','examChapters','playlists') then 256
         else 1 end)::smallint
$$;
create function qs_parts.branch(p text[]) returns boolean
language sql immutable set search_path='' as $$
  select octet_length(p::text)<1000 and (
    p in (array['banks'],array['vocabByBank'],array['bankRefs'],array['dailyStats']) or (p[1]='banks' and
      (cardinality(p) in (2,3) or (cardinality(p)=4 and p[3] in ('learning','syncMeta')))))
$$;

-- Every child object split out is represented by {} in its parent.
-- Slot -1 preserves empty maps. Populated maps need no extra marker.
-- A formerly empty map can retain its one harmless marker until the next full write.
create function qs_parts.split(p text[], doc jsonb)
returns table(route text[],slot smallint,body jsonb)
language plpgsql set search_path='' as $$
declare item record;
begin
  if doc='{}'::jsonb then
    return query select p,(-1)::smallint,'{}'::jsonb;
  end if;
  if cardinality(p)<4 then
    for item in select key,value from jsonb_each(doc) where jsonb_typeof(value)='object'
        and qs_parts.branch(p||key) loop
      return query select * from qs_parts.split(p||item.key,item.value);
    end loop;
  end if;
  return query select p,qs_parts.bucket(p,key),
    jsonb_object_agg(key,case when jsonb_typeof(value)='object' and cardinality(p)<4
      and qs_parts.branch(p||key) then '{}'::jsonb else value end)
    from jsonb_each(doc) group by 2;
end $$;

create function qs_parts.assemble(u uuid,p text[]) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_object_agg(key,case when value='{}'::jsonb and cardinality(p)<4
    and qs_parts.branch(p||key) then qs_parts.assemble(u,p||key) else value end),'{}'::jsonb)
    from qs_parts.parts cross join lateral jsonb_each(body) where owner_id=u and route=p
$$;

create function qs_parts.replace_doc(u uuid,doc jsonb) returns void
language plpgsql set search_path='' as $$
declare n int:=octet_length(doc::text);
begin
  if jsonb_typeof(doc->'banks') is distinct from 'object' or n>16777216 then
    raise check_violation using message='Invalid snapshot'; end if;
  with incoming as materialized (select * from qs_parts.split('{}',doc)),
  removed as (
    delete from qs_parts.parts t where owner_id=u and not exists (
      select from incoming s where s.route=t.route and s.slot=t.slot)
  )
  insert into qs_parts.parts as t
    select u,route,slot,body from incoming
    on conflict(owner_id,route,slot) do update set body=excluded.body
      where t.body is distinct from excluded.body;
  update qs_parts.heads set logical_bytes=n,payload='{"banks":{}}' where user_id=u;
end $$;

do $$ declare r record; begin
  for r in select * from qs_parts.heads loop
    perform qs_parts.replace_doc(r.user_id,r.payload);
    if qs_parts.assemble(r.user_id,'{}') is distinct from r.payload then
      raise exception 'Round trip mismatch'; end if;
  end loop;
end $$;

-- Security invoker view uses owner RLS for BOTH heads and parts.
create view public.study_records with (security_invoker=true) as
  select user_id,revision,qs_parts.assemble(user_id,'{}') payload from qs_parts.heads;
alter view public.study_records alter column revision set default gen_random_uuid();
revoke all on public.study_records from public,anon,authenticated;
grant select,insert,update(payload,revision) on public.study_records to authenticated;
create function qs_parts.legacy_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid();
begin
  if u is null or new.user_id is distinct from u then raise insufficient_privilege; end if;
  if tg_op='INSERT' then
    insert into qs_parts.heads(user_id,revision,payload) values(u,new.revision,'{"banks":{}}');
  else
    if old.user_id<>u or new.revision=old.revision then raise invalid_parameter_value; end if;
    update qs_parts.heads set revision=new.revision where user_id=u and revision=old.revision;
    if not found then return null; end if;
  end if;
  perform qs_parts.replace_doc(u,new.payload);
  return new;
end $$;
create trigger write_snapshot instead of insert or update on public.study_records
  for each row execute function qs_parts.legacy_write();

-- Same RPC wire contract as the optional whole-document v1. Lock one owner.
create function qs_parts.apply_delta(p_revision uuid,p_next uuid,p_ops jsonb)
returns table(revision uuid) language plpgsql security definer set search_path='' as $$
declare
  uid uuid:=auth.uid();
  op jsonb; path text[]; parent jsonb;
  base text[]; tail text[]; b smallint; prior jsonb; doc jsonb;
  n int; structural boolean; other boolean;
begin
  if uid is null then raise insufficient_privilege; end if;
  if p_revision is null or p_next is null or p_next=p_revision or
     jsonb_typeof(p_ops) is distinct from 'array' or
     jsonb_array_length(p_ops) not between 1 and 256 or octet_length(p_ops::text)>131072
     then raise invalid_parameter_value; end if;
  select logical_bytes into n from qs_parts.heads h
    where user_id=uid and h.revision=p_revision for update;
  if not found then return; end if;
  for op in select value from jsonb_array_elements(p_ops) loop
    if jsonb_typeof(op) is distinct from 'object' or jsonb_typeof(op->'p') is distinct from 'array' or
       (op - 'p' - 'v' - 'd') <> '{}'::jsonb or
       ((op ? 'v') = (op ? 'd')) or
       ((op ? 'd') and (op->'d') is distinct from 'true'::jsonb) then
      raise invalid_parameter_value using message = 'Invalid delta operation';
    end if;
    if jsonb_array_length(op->'p') < 1 or jsonb_array_length(op->'p') > 24 or
       exists(select 1 from jsonb_array_elements(op->'p') k(value)
         where jsonb_typeof(k.value) <> 'string' or k.value #>> '{}' in ('','__proto__','prototype','constructor')) then
      raise invalid_parameter_value using message = 'Invalid delta path';
    end if;
    select array_agg(value order by ordinality) into path
      from jsonb_array_elements_text(op->'p') with ordinality;
    -- Longest stored parent; subtree replacements use the bounded full path.
    base:=path[1:least(4,cardinality(path)-1)];
    while cardinality(base)>0 and not exists(select 1 from qs_parts.parts
      where owner_id=uid and route=base) loop
      base:=base[1:cardinality(base)-1];
    end loop;
    structural:=qs_parts.branch(path) and (jsonb_typeof(op->'v') is not distinct from 'object'
      or exists(select 1 from qs_parts.parts where owner_id=uid and route=path));
    if structural then
      doc:=qs_parts.assemble(uid,'{}'); tail:=path;
    else
      tail:=path[cardinality(base)+1:cardinality(path)];
      b:=qs_parts.bucket(base,tail[1]);
      select body into prior from qs_parts.parts where owner_id=uid and route=base and slot=b;
      doc:=coalesce(prior,'{}');
    end if;
    parent:=doc #> tail[1:cardinality(tail)-1];
    if jsonb_typeof(parent) is distinct from 'object' then raise invalid_parameter_value; end if;
    if op ? 'd' then
      if not parent ? tail[cardinality(tail)] then raise invalid_parameter_value; end if;
      doc:=doc #- tail;
    else
      doc:=jsonb_set(doc,tail,op->'v',true);
    end if;
    if structural then
      perform qs_parts.replace_doc(uid,doc);
      n:=octet_length(doc::text);
    elsif doc is distinct from prior then
      -- A nonempty JSONB object contributes its text length (braces offset
      -- the ", " separator), less two bytes once per nonempty map.
      n:=n+case when doc='{}' then 0 else octet_length(doc::text) end
          -coalesce(octet_length(prior::text),0);
      if prior is null or doc='{}' then
        select exists(select 1 from qs_parts.parts where owner_id=uid and route=base
          and slot>=0 and slot<>b) into other;
        if not other then n:=n+case when prior is null then -2 else 2 end; end if;
      end if;
      if doc='{}' then
        delete from qs_parts.parts where owner_id=uid and route=base and slot=b;
        if not other then
          insert into qs_parts.parts values(uid,base,-1,'{}') on conflict do nothing;
        end if;
      else
        insert into qs_parts.parts values(uid,base,b,doc)
          on conflict(owner_id,route,slot) do update set body=excluded.body;
      end if;
    end if;
  end loop;
  update qs_parts.heads set revision=p_next,logical_bytes=n where user_id=uid;
  return query select p_next;
end $$;

revoke all on all functions in schema qs_parts from public,anon,authenticated;
grant execute on function qs_parts.assemble(uuid,text[]),qs_parts.branch(text[]),
  qs_parts.apply_delta(uuid,uuid,jsonb) to authenticated;
create function public.quizshell_apply_delta_v1(p_revision uuid,p_next uuid,p_ops jsonb)
returns table(revision uuid) language sql security invoker set search_path='' as $$
  select * from qs_parts.apply_delta(p_revision,p_next,p_ops)
$$;
revoke all on function public.quizshell_apply_delta_v1(uuid,uuid,jsonb) from public,anon;
grant execute on function public.quizshell_apply_delta_v1(uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
