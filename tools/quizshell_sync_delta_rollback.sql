-- OPTIONAL rollback; NOT APPLIED. Leaves all records and legacy APIs intact.
begin;
drop function if exists public.quizshell_apply_delta_v1(uuid,uuid,jsonb);
notify pgrst, 'reload schema';
commit;
