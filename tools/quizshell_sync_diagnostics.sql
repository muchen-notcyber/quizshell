-- NOT EXECUTED. Optional aggregate-only diagnostic proposal for an explicitly
-- approved read-only operator. No payload, user_id, email, URL or token output.
-- A full-table size scan may cost CPU/I/O: use an appropriate maintenance window.
begin read only;
set local statement_timeout = '15s';
select count(*) as users,
       coalesce(sum(octet_length(payload::text)),0) as logical_payload_text_bytes,
       coalesce(max(octet_length(payload::text)),0) as largest_payload_text_bytes,
       coalesce(sum(pg_column_size(payload)),0) as stored_values_bytes
from public.study_records;
select pg_relation_size(c.oid) as heap_bytes,
       pg_indexes_size(c.oid) as indexes_bytes,
       case when c.reltoastrelid <> 0 then pg_total_relation_size(c.reltoastrelid) else 0 end as toast_with_index_bytes,
       pg_total_relation_size(c.oid) as total_relation_bytes
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname='study_records';
select n_live_tup,n_dead_tup,last_autovacuum,last_vacuum
from pg_stat_user_tables where schemaname='public' and relname='study_records';
rollback;
