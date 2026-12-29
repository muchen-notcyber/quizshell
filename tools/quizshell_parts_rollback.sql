-- Drain requests first. Rebuild the CURRENT snapshot, including post-cutover writes.
begin;
set local lock_timeout='5s';
lock table public.study_records,qs_parts.heads,qs_parts.parts in access exclusive mode;
update qs_parts.heads set payload=qs_parts.assemble(user_id,'{}');
do $$ begin
  if exists(select from qs_parts.heads where octet_length(payload::text)<>logical_bytes
    or payload is distinct from qs_parts.assemble(user_id,'{}')) then
    raise exception 'Restore verification failed'; end if;
end $$;
drop function public.quizshell_apply_delta_v1(uuid,uuid,jsonb);
drop view public.study_records;
drop function qs_parts.legacy_write(),qs_parts.apply_delta(uuid,uuid,jsonb),
  qs_parts.replace_doc(uuid,jsonb),qs_parts.assemble(uuid,text[]),
  qs_parts.split(text[],jsonb),qs_parts.branch(text[]),qs_parts.bucket(text[],text);
drop table qs_parts.parts;
alter table qs_parts.heads drop column logical_bytes;
alter table qs_parts.heads rename to study_records;
alter table qs_parts.study_records set schema public;
grant insert,update(payload,revision) on public.study_records to authenticated;
drop schema qs_parts;
notify pgrst,'reload schema';
commit;

