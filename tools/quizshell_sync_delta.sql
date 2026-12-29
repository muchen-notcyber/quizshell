-- OPTIONAL, NOT APPLIED. Additive legacy-compatible delta RPC for study_records.
-- Run only after separate production approval and isolated PostgreSQL/RLS tests.
-- Stores the SAME full v1/v2 payload; existing clients, exports and policies remain valid.
-- Rollback: tools/quizshell_sync_delta_rollback.sql (no user rows touched).
begin;
create function public.quizshell_apply_delta_v1(p_revision uuid, p_next uuid, p_ops jsonb)
returns table(revision uuid)
language plpgsql security invoker set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  doc jsonb;
  current_revision uuid;
  op jsonb;
  path text[];
  parent jsonb;
begin
  if uid is null then raise insufficient_privilege using message = 'Authentication required'; end if;
  if p_revision is null or p_next is null or p_next = p_revision or p_ops is null or
     jsonb_typeof(p_ops) <> 'array' then
    raise invalid_parameter_value using message = 'Invalid delta';
  end if;
  if jsonb_array_length(p_ops) < 1 or jsonb_array_length(p_ops) > 256 or
     octet_length(p_ops::text) > 131072 then
    raise invalid_parameter_value using message = 'Delta exceeds bounds';
  end if;
  -- Ownership is derived exclusively from the JWT. RLS remains in force. The
  -- row lock makes the base check and every operation one atomic transaction.
  select s.payload,s.revision into doc,current_revision
    from public.study_records s where s.user_id = uid for update;
  if not found or current_revision <> p_revision then return; end if;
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
    parent := doc #> path[1:cardinality(path)-1];
    if jsonb_typeof(parent) is distinct from 'object' then
      raise invalid_parameter_value using message = 'Delta parent is not an object';
    end if;
    if op ? 'd' then
      if not parent ? path[cardinality(path)] then
        raise invalid_parameter_value using message = 'Missing delta key';
      end if;
      doc := doc #- path;
    else
      doc := jsonb_set(doc,path,op->'v',true);
    end if;
  end loop;
  if jsonb_typeof(doc) <> 'object' or jsonb_typeof(doc->'banks') is distinct from 'object' or
     octet_length(doc::text) > 16777216 then
    raise check_violation using message = 'Invalid or oversized study payload';
  end if;
  update public.study_records s set payload = doc, revision = p_next
    where s.user_id = uid and s.revision = p_revision;
  return query select p_next;
end;
$$;
revoke all on function public.quizshell_apply_delta_v1(uuid,uuid,jsonb) from public,anon;
grant execute on function public.quizshell_apply_delta_v1(uuid,uuid,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
